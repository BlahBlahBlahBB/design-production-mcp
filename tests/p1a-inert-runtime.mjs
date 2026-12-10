import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const p2b = process.env.P1A_MODE === 'p2b-r1';
const root = fs.realpathSync(process.env.P1A_FIXTURE_ROOT);
const stateRoot = join(root, 'state');
const journalRoot = join(stateRoot, 'global-admission');
const productionRoot = process.env.P1A_FORBIDDEN_PRODUCT_STATE;
const entrypoint = pathToFileURL(fs.realpathSync(process.env.P1A_HTTP_ENTRY));
const eventPath = join(root, 'events.ndjson');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const emit = event => fs.appendFileSync(eventPath, JSON.stringify(event) + '\n');
const existsSync = fs.existsSync;
fs.existsSync = path => typeof path === 'string' && path.startsWith('/Applications/Adobe Illustrator')
  ? false : existsSync(path);
const child = process.permission.has('child');
const productionRead = process.permission.has('fs.read', productionRoot);
const productionWrite = process.permission.has('fs.write', productionRoot);
assert.equal(child, false);
assert.equal(process.permission.has('addons'), false);
assert.equal(process.permission.has('worker'), false);
assert.equal(productionRead, false);
assert.equal(productionWrite, false);
emit({ type: 'isolation', pid: process.pid, child, productionRead, productionWrite,
  explicitStateRoot: stateRoot, fixtureHome: process.env.HOME });
os.userInfo = () => {
  emit({ type: 'forbidden', operation: 'os.userInfo' });
  throw new Error('P1A_OS_ACCOUNT_LOOKUP_FORBIDDEN');
};
net.Socket.prototype.connect = () => { throw new Error('P1A_CHILD_OUTBOUND_SOCKET_FORBIDDEN'); };
const realListen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, host, ...args) {
  assert.equal(port, Number(process.env.DPM_MCP_HTTP_PORT));
  assert.equal(host, '127.0.0.1');
  emit({ type: 'listen', pid: process.pid, host, port });
  return realListen.call(this, port, host, ...args);
};
for (const [api, names] of [
  [fs, ['lstatSync', 'realpathSync']],
  [fsp, ['lstat', 'mkdir', 'open', 'readdir', 'realpath', 'readFile', 'link', 'rename', 'unlink']],
]) {
  for (const name of names) {
    const original = api[name];
    api[name] = function (...args) {
      const paths = args.slice(0, name === 'link' || name === 'rename' ? 2 : 1)
        .filter(path => typeof path === 'string');
      if (paths.some(path => path.startsWith(productionRoot))) {
        emit({ type: 'forbidden', operation: name });
        throw new Error('P1A_PRODUCTION_STATE_FORBIDDEN');
      }
      for (const path of paths.filter(path => path === stateRoot || path.startsWith(stateRoot + '/')))
        emit({ type: 'file', operation: name, path });
      return original.apply(this, args);
    };
  }
}
syncBuiltinESMExports();

const asset = path => new URL(path, entrypoint).href;
const serverUrl = asset('./server.js');
const holdRead = join(root, 'hold-read');
const invocation = (tool, extra = {}) => emit({ type: 'handler', tool, pid: process.pid, ...extra });
const reply = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const globalToken = sha256('illustrator-global-execution-domain-v1');
const globalRecord = join(journalRoot, 'record-' + globalToken + '.json');
const journalRecord = async path => JSON.parse(await fsp.readFile(path, 'utf8'));
const { beginNativeDispatch } = process.env.P1A_MODE === 'qa'
  ? {} : await import(asset('../executor/native-receipts.js'));

function trackedResult(result, returned = true) {
  const ticket = beginNativeDispatch();
  assert.ok(ticket, 'inert callback must run within tracked admission');
  if (returned) ticket.returned();
  return result;
}

const inertCallbacks = {
  async get_document_info() {
    assert.equal((await journalRecord(globalRecord)).state, 'unknown_execution_result');
    invocation('get_document_info', { dispatchGate: 'unknown_execution_result' });
    while (fs.existsSync(holdRead)) await pause(10);
    const filePath = join(root, 'docs', 'MASTER.ai');
    if (p2b && fs.existsSync(join(root, 'timeout-read'))) {
      const ticket = beginNativeDispatch();
      assert.ok(ticket);
      await pause(35);
      ticket.unknown();
      return reply({ error: 'INERT_NATIVE_TIMEOUT' });
    }
    return trackedResult(reply({ filePath, fileName: basename(filePath), artboardCount: 1, artboards: [{}] }));
  },
  async modify_object() {
    const records = (await fsp.readdir(journalRoot)).filter(name => /^record-/.test(name));
    const perDocument = await Promise.all(records.filter(name => name !== basename(globalRecord))
      .map(name => journalRecord(join(journalRoot, name))));
    const guardGate = perDocument.find(record => record.toolName === 'modify_object');
    assert.equal(guardGate?.state, 'unknown_execution_result');
    invocation('modify_object', { dispatchGate: guardGate.state, guardRecord: guardGate.documentToken });
    return trackedResult(reply({ error: 'INERT_RESULT_MISSING' }), false);
  },
};

function inertRegistrationFacade(server) {
  return {
    registerTool(name, config, registeredCallback) {
      // Preserve the original schemas and all production registration wrappers.
      // The create_work_copy adapter delegates to the registry with its guard
      // intact. Its implementation beneath the guard is replaced below.
      const handler = name === 'create_work_copy'
        ? registeredCallback
        : Object.hasOwn(inertCallbacks, name) ? inertCallbacks[name] : () => {
          invocation(name);
          throw new Error('P1A_UNEXPECTED_INERT_DISPATCH');
        };
      server.registerTool(name, config, handler);
    },
  };
}

if (process.env.P1A_MODE === 'qa') {
  const { startHttpMcpServer } = await import(entrypoint.href);
  const running = await startHttpMcpServer({
    createMcpServer() {
      const sdk = new McpServer({ name: 'inert-qa', version: '1' });
      for (const name of ['get_document_info', 'save_document']) {
        sdk.registerTool(name, {}, () => {
          invocation(name);
          return reply({ ok: true });
        });
      }
      return sdk;
    },
  });
  process.on('SIGTERM', () => void running.close().finally(() => process.exit(0)));
  console.log(`DPM_PRODUCT_READY pid=${process.pid} port=${running.port}`);
} else {
  // Test-only loader substitutes callbacks immediately before registration,
  // beneath both production wrappers. Assert exact anchors and fail if drifted.
  globalThis[Symbol.for('p1a.inertRegistration')] = inertRegistrationFacade;
  if (p2b || process.env.P1A_MODE === 'product') registerHooks({
    load(url, context, next) {
      const loaded = next(url, context);
      if (url !== serverUrl) return loaded;
      let source = Buffer.from(loaded.source).toString('utf8');
      const registrars = [
        'registerIe3jpCoreTools', 'registerAlexanderTools', 'registerCreoldTools', 'registerDpmProductionTools',
      ];
      for (const register of registrars) {
        const anchor = register + '(server';
        assert.equal(source.split(anchor).length, 2);
        source = source.replace(anchor, register + '(inertRegistrationFacade(server)');
      }
      return { ...loaded, source: `const inertRegistrationFacade = globalThis[Symbol.for("p1a.inertRegistration")];\n${source}` };
    },
  });

  if (p2b) {
    const { ProductAuthorizationRegistry } = await import(asset('./product-authorization.js'));
    const close = ProductAuthorizationRegistry.prototype.close;
    ProductAuthorizationRegistry.prototype.close = function () {
      const drained = close.call(this);
      emit({ type: 'authority_closed', pid: process.pid });
      return drained;
    };
    const { ProductHistory } = await import(asset('./product-history.js'));
    const append = ProductHistory.prototype.appendExecution;
    ProductHistory.prototype.appendExecution = function (id, tool, phase, evidence) {
      if (phase === 'confirmed_success' && evidence) {
        if (fs.existsSync(join(root, 'wrong-read-binding')))
          evidence = { ...evidence, binding: '0'.repeat(64) };
        if (fs.existsSync(join(root, 'wrong-read-receipt')))
          evidence = { ...evidence, receipts: evidence.receipts.map(receipt => ({ ...receipt, requestId: randomUUID() })) };
      }
      return append.call(this, id, tool, phase, evidence);
    };
    const { CoreWriteJournal } = await import(asset('../production/core-write/journal.js'));
    const persist = CoreWriteJournal.prototype.persist;
    CoreWriteJournal.prototype.persist = async function (record, phase) {
      if (phase === 'terminal' && record.documentToken === globalToken && record.toolName === 'get_document_info') {
        const fail = join(root, 'fail-read-terminal');
        if (fs.existsSync(fail)) {
          await fsp.unlink(fail);
          emit({ type: 'terminal_not_published', pid: process.pid });
          throw new Error('INERT_TERMINAL_NOT_PUBLISHED');
        }
        const hold = join(root, 'hold-recovery-terminal');
        if (fs.existsSync(hold)) {
          emit({ type: 'held_recovery_terminal', pid: process.pid });
          while (fs.existsSync(hold)) await pause(10);
        }
      }
      const result = await persist.call(this, record, phase);
      const hold = join(root, 'hold-gate');
      if (phase === 'dispatch-gate' && record.documentToken === globalToken && fs.existsSync(hold)) {
        emit({ type: 'held_durable_gate', pid: process.pid });
        while (fs.existsSync(hold)) await pause(10);
      }
      return result;
    };
  }

  const { ManagedSessionRegistry } = await import(asset('../production/session/managed-sessions.js'));
  ManagedSessionRegistry.prototype.createWorkCopyUnlocked = async function (masterPath, workPath) {
    const entries = await fsp.readdir(journalRoot);
    const records = await Promise.all(entries.filter(name => /^record-/.test(name))
      .map(name => journalRecord(join(journalRoot, name))));
    const guardGate = records.find(record => record.toolName === 'dpm:create-work-copy');
    assert.equal(guardGate?.state, 'unknown_execution_result');
    invocation('create_work_copy', { dispatchGate: guardGate.state, guardRecord: guardGate.documentToken });
    assert.ok(this.coreWriteGuard);
    const bytes = await fsp.readFile(masterPath);
    await fsp.writeFile(workPath, bytes, { flag: 'wx', mode: 0o600 });
    const sessionId = randomUUID();
    const bridge = { async execute(script) {
      const [, nonce] = script.match(/return \{ ok:true, nonce:"([\da-f-]+)" \}/);
      return trackedResult({ ok: true, value: { ok: true, nonce } });
    } };
    assert.equal(await this.coreWriteGuard.bindManagedQaSession(sessionId, workPath, bridge), true);
    const hash = sha256(bytes);
    return { ok: true, contextState: 'READY', value: { masterPath, workPath, sessionId,
      verification: { masterPath, workPath, masterSha256Before: hash, masterSha256After: hash, workCopySha256: hash } } };
  };

  if (process.env.P1A_MODE === 'baseline') {
    const { createDesignProductionMcpServer } = await import(serverUrl);
    const sdk = createDesignProductionMcpServer();
    const client = new Client({ name: 'p1a-reference', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await sdk.connect(serverTransport);
    await client.connect(clientTransport);
    try { await fsp.writeFile(join(root, 'baseline-tools.json'), JSON.stringify((await client.listTools()).tools)); }
    finally { await client.close(); await sdk.close(); }
  } else if (process.env.P1A_MODE === 'guards') {
    const { ProductHistory } = await import(asset('./product-history.js'));
    const { startProductHttpMcpServer, productOperatorScope } = await import(entrypoint.href);
    const { claimProductOperatorScope } = await import(asset('./product-operator-scope.js'));
    const options = { stateRoot, accessToken: process.env.DPM_MCP_ACCESS_TOKEN };
    await assert.rejects(startProductHttpMcpServer(options), /PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED/);
    await assert.rejects(startProductHttpMcpServer(options, { authorize: () => true }), /PRODUCT_INVALID_OR_EXPIRED_OPERATOR_SCOPE/);
    const plan = { masterPath: join(root, 'docs/MASTER.ai'), workPath: join(root, 'docs/WORK.ai') };
    const scope = productOperatorScope(plan);
    claimProductOperatorScope(scope);
    await assert.rejects(startProductHttpMcpServer(options, scope), /PRODUCT_INVALID_OR_EXPIRED_OPERATOR_SCOPE/);
    assert.throws(() => productOperatorScope({ ...plan, pngPath: '' }), /PRODUCT_INVALID_OPERATOR_PATH/);
    assert.throws(() => new ProductHistory(true, stateRoot), /PRODUCT_INVALID_STATE_ROOT/);
    emit({ type: 'startup-contract', missingDenied: true, forgedDenied: true, usedDenied: true, aliasedRootDenied: true });
  } else {
    const { launchProductHTTP } = await import(pathToFileURL(process.env.P1A_LAUNCHER).href);
    if (p2b) launchProductHTTP({ stateRoot });
    else await launchProductHTTP({ stateRoot }).catch(error => {
      const safe = error?.code ?? error?.message;
      console.error(typeof safe === 'string' && /^[A-Z][A-Z0-9_]+$/.test(safe) ? safe : 'P1A_RUNTIME_START_FAILED');
      process.exitCode = 1;
    });
  }
}
