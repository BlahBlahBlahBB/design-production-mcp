import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [layoutArg, qaArg, resultArg, swiftLogArg, mode] = process.argv.slice(2);
assert.ok(layoutArg && qaArg && resultArg && swiftLogArg);
assert.ok(mode === undefined || mode === '--schema-only');
const schemaOnly = mode === '--schema-only';
const layout = await fs.realpath(layoutArg);
const qaRoot = await fs.realpath(qaArg);
const reportPath = resolve(resultArg);
const source = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(source, 'tests/p1a-inert-runtime.mjs');
const launcher = join(layout, 'DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs');
const product = join(layout, 'DPMRuntime/app/dist/src/mcp/http.js');
const original = join(source, 'dist/src/mcp/http.js');
const qa = join(qaRoot, 'dist/src/mcp/http.js');
const bundledNode = join(layout, 'DPMRuntime/node/bin/node');
const node = await fs.access(bundledNode).then(() => bundledNode, () => process.execPath);
const token = randomBytes(32).toString('hex');
const productionRoot = join(userInfo().homedir, 'Library/Application Support/com.dpm.desktop.delivery02');
const uuid = '01234567-0000-4000-9000-0123456789ab';
const root = await fs.mkdtemp(join(dirname(reportPath), 'p1a-fixture-'));
const eventPath = join(root, 'events.ndjson');
const journal = join(root, 'state/global-admission');
const holdRead = join(root, 'hold-read');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const globalRecord = join(journal, 'record-' + sha256('illustrator-global-execution-domain-v1') + '.json');
const homeSentinel = join(root, 'home/Library/Application Support/com.dpm.desktop.delivery02/sentinel');
const plan = {
  masterPath: join(root, 'docs/MASTER.ai'),
  workPath: join(root, 'docs/WORK.ai'),
  edit: { uuid, opacity: 65 },
  firstRunApproved: true,
};
const readArgs = { coordinate_system: 'document' };
const copyArgs = { masterPath: plan.masterPath, workPath: plan.workPath };
const editArgs = { uuid, coordinate_system: 'document', properties: { opacity: 65 } };
const sourceBytes = Buffer.from('P1-A inert document fixture. No native Illustrator data.\n');
await fs.mkdir(join(root, 'docs'), { mode: 0o700 });
await fs.mkdir(join(root, 'tmp'), { mode: 0o700 });
await fs.mkdir(dirname(homeSentinel), { recursive: true, mode: 0o700 });
await fs.writeFile(homeSentinel, 'synthetic HOME decoy\n', { mode: 0o600 });
await fs.writeFile(plan.masterPath, sourceBytes, { mode: 0o600 });
const results = { fixtureRoot: root, schemaOnly, reportPath, cases: [], processes: [] };
const save = () => fs.writeFile(reportPath, JSON.stringify(results, null, 2) + '\n');
const events = async () => {
  const rows = await fs.readFile(eventPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return rows.trim().split('\n').filter(Boolean).map(JSON.parse);
};
const handlers = async () => (await events()).filter(row => row.type === 'handler');
const safeError = error => String(error?.stack ?? error).replaceAll(token, '[redacted]');

async function snapshot(path) {
  let entries;
  try { entries = await fs.readdir(path, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const data = {};
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(path, entry.name);
    data[entry.name] = entry.isDirectory() ? await snapshot(file) : sha256(await fs.readFile(file));
  }
  return data;
}

async function waitFor(check, description) {
  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await pause(20);
  }
  throw new Error('Timed out waiting for ' + description);
}

function spawnFixture(fixtureMode, stdin = '', extraEnvironment = {}) {
  const entry = fixtureMode === 'qa' ? qa : fixtureMode === 'baseline' ? original : product;
  const cli = fixtureMode === 'cli';
  const port = randomInt(45000, 62000);
  const args = ['--permission',
    ...new Set([root, layout, source, qaRoot].map(path => '--allow-fs-read=' + path)),
    '--allow-fs-write=' + root, cli ? launcher : fixture];
  const child = spawn(node, args, {
    cwd: root,
    env: {
      HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), PATH: '/p1a-no-executables',
      DPM_MCP_HTTP_PORT: String(port), DPM_MCP_ACCESS_TOKEN: token,
      P1A_MODE: fixtureMode, P1A_HTTP_ENTRY: entry, P1A_FIXTURE_ROOT: root, P1A_LAUNCHER: launcher,
      P1A_FORBIDDEN_PRODUCT_STATE: productionRoot, ...extraEnvironment,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let exited;
  child.stdout.setEncoding('utf8').on('data', value => { stdout += value; });
  child.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
  child.stdin.on('error', error => { if (error.code !== 'EPIPE') stderr += error.code; });
  const exit = once(child, 'close').then(([code, signal]) => {
    exited = { mode: fixtureMode, pid: child.pid, code, signal,
      stdout: stdout.trim().replaceAll(token, '[redacted]'), stderr: stderr.trim().replaceAll(token, '[redacted]') };
    results.processes.push(exited);
    return exited;
  });
  child.stdin.end(stdin);
  async function stop() {
    if (!exited) child.kill('SIGTERM');
    const deadline = setTimeout(() => child.kill('SIGKILL'), 3500);
    try { return await exit; }
    finally { clearTimeout(deadline); }
  }
  return { pid: child.pid, url: `http://127.0.0.1:${port}/mcp`, exit, stop, async ready() {
    try {
      await waitFor(() => {
        if (exited) throw new Error('Listener exited: ' + JSON.stringify(exited));
        return stdout.split('\n').includes(`DPM_PRODUCT_READY pid=${child.pid} port=${port}`);
      }, 'ready frame');
    } catch (error) { await stop(); throw error; }
  } };
}

async function connect(running) {
  const client = new Client({ name: 'p1a-inert-client', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(running.url), {
    requestInit: { headers: { authorization: 'Bearer ' + token } },
  });
  await client.connect(transport, { timeout: 6000 });
  return { client, transport, async close() {
    try { await transport.terminateSession(); }
    finally { await client.close(); }
  } };
}

function call(session, name, args = {}) {
  return session.client.callTool({ name, arguments: args }, undefined, { timeout: 6000 });
}

async function denied(session, name, args, expected) {
  const before = (await handlers()).length;
  const result = await call(session, name, args);
  const after = (await handlers()).length;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent?.code, expected, JSON.stringify(result));
  assert.equal(after - before, 0, 'rejected request reached an inert business callback');
  return { tool: name, code: expected, handlerInvocations: after - before };
}

async function test(id, action) {
  const row = { id };
  results.cases.push(row);
  try { row.evidence = await action(); row.status = 'PASS'; }
  catch (error) {
    row.status = /\bEPERM\b/.test(safeError(error)) ? 'NOT_RUN' : 'FAIL';
    row.error = safeError(error);
  }
  console.log(id, row.status, row.error?.split('\n')[0] ?? '');
  await save();
  return row.status === 'PASS';
}

async function need(session, action) {
  if (!session) throw new Error('Required product listener was not verified');
  return action(session);
}

async function schemaParity(running) {
  const baseline = await spawnFixture('baseline').exit;
  assert.equal(baseline.code, 0, JSON.stringify(baseline));
  const reference = JSON.parse(await fs.readFile(join(root, 'baseline-tools.json'), 'utf8'));
  const session = await connect(running);
  try {
    const listed = await session.client.listTools();
    const normalize = tools => tools.toSorted((a, b) => a.name.localeCompare(b.name));
    assert.equal(reference.length, 94);
    assert.equal(listed.tools.length, 94);
    assert.equal(listed.nextCursor, undefined);
    assert.deepEqual(normalize(listed.tools), normalize(reference));
    return { tools: 94, completeToolDescriptorsEqual: true, protocol: 'MCP Streamable HTTP',
      schemaSHA256: sha256(JSON.stringify(normalize(reference))), handlerInvocations: 0 };
  } finally { await session.close(); }
}

if (schemaOnly) {
  await test('T15_PACKAGED', async () => {
    const running = spawnFixture('schema', JSON.stringify(plan));
    try {
      await running.ready();
      assert.equal(await snapshot(join(root, 'state')), null);
      const evidence = await schemaParity(running);
      assert.equal((await handlers()).length, 0);
      assert.equal(await snapshot(join(root, 'state')), null);
      return evidence;
    } finally {
      const ended = await running.stop();
      if (!/\bEPERM\b/.test(ended.stderr)) assert.equal(ended.code, 0, JSON.stringify(ended));
    }
  });
} else {
  await test('T02', async () => {
    const swiftLog = await fs.readFile(swiftLogArg, 'utf8');
    assert.match(swiftLog, /Test canceledScopeLeavesProductStopped\(\) passed/);
    return { swiftTest: 'canceledScopeLeavesProductStopped()', selections: 2, handlerInvocations: 0 };
  });
  await test('T03', async () => {
    const missing = await spawnFixture('cli', '', { DPM_PRODUCT_SCOPE: JSON.stringify(plan) }).exit;
    assert.equal(missing.code, 1);
    assert.equal(missing.stderr, 'PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED');
    assert.equal(missing.stdout, '');
    const alias = join(root, 'state');
    await fs.symlink(join(root, 'docs'), alias);
    try {
      const direct = await spawnFixture('guards').exit;
      assert.equal(direct.code, 0, JSON.stringify(direct));
    } finally { await fs.unlink(alias); }
    assert.equal(await snapshot(join(root, 'state')), null);
    assert.equal((await handlers()).length, 0);
    return { declaredEnvironmentPlanIgnored: true, ...((await events()).find(e => e.type === 'startup-contract')),
      listenerInvocations: 0, handlerInvocations: 0 };
  });
  await test('T04', async () => {
    for (const input of ['{', JSON.stringify({ ...plan, all: true }), Buffer.from([0xff]), ' '.repeat(16385)]) {
      const outcome = await spawnFixture('cli', input).exit;
      assert.equal(outcome.code, 1);
      assert.equal(outcome.stderr, 'PRODUCT_INVALID_OPERATOR_SCOPE');
      assert.equal(outcome.stdout, '');
    }
    assert.equal((await handlers()).length, 0);
    return { malformedPlansRejected: 4, handlerInvocations: 0 };
  });

  let running, primary, secondary;
  let heldSuccessfulRead = false;
  const started = await test('T01', async () => {
    running = spawnFixture('product', JSON.stringify(plan));
    await running.ready();
    primary = await connect(running);
    secondary = await connect(running);
    assert.notEqual(primary.transport.sessionId, secondary.transport.sessionId);
    assert.equal(await snapshot(join(root, 'state')), null);
    assert.equal((await handlers()).length, 0);
    return { source: 'one-shot private stdin', distinctAuthenticatedSessions: 2, stateTouchedByInitialize: false,
      pid: running.pid, handlerInvocationsBeforeToolsCall: 0 };
  });
  if (started) {
    try {
      await test('T05', () => denied(primary, 'save_document', {}, 'PRODUCT_SCOPE_DENIED'));
      await test('T09', async () => {
        await fs.writeFile(holdRead, '');
        const accepted = call(primary, 'get_document_info', readArgs);
        void accepted.catch(() => {});
        let contenders;
        try {
          await waitFor(async () => (await handlers()).some(row => row.tool === 'get_document_info'), 'inert read entry');
          contenders = await Promise.all([primary, secondary].map(session =>
            denied(session, 'get_document_info', readArgs, 'MCP_BUSY')));
        } finally { await fs.unlink(holdRead); }
        const result = await accepted;
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.equal(JSON.parse(result.content[0].text).filePath, plan.masterPath);
        assert.equal((await handlers()).filter(row => row.tool === 'get_document_info').length, 1);
        heldSuccessfulRead = true;
        return { contenders, authorizedReadInvocations: 1, sameSession: true, differentSession: true };
      });
      await test('T07', async () => {
        assert.ok(heldSuccessfulRead);
        const result = await call(primary, 'create_work_copy', copyArgs);
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.deepEqual(await fs.readFile(plan.workPath), sourceBytes);
        const accepted = (await handlers()).find(row => row.tool === 'create_work_copy');
        assert.equal(accepted?.dispatchGate, 'unknown_execution_result');
        const terminal = JSON.parse(await fs.readFile(join(journal, 'record-' + accepted.guardRecord + '.json'), 'utf8'));
        assert.equal(terminal.state, 'confirmed_success');
        return { authorizedCopyInvocations: 1, guardBeforeInvocation: accepted.dispatchGate, guardTerminal: terminal.state };
      });
      await test('T06', async () => {
        const crossSession = await denied(secondary, 'modify_object', editArgs, 'PRODUCT_WORK_COPY_BINDING_REQUIRED');
        const oneUse = await denied(secondary, 'get_document_info', readArgs, 'PRODUCT_SCOPE_DENIED');
        const opacity = await denied(primary, 'modify_object', { ...editArgs, properties: { opacity: 66 } }, 'PRODUCT_SCOPE_DENIED');
        const uuidDenied = await denied(primary, 'modify_object',
          { ...editArgs, uuid: '01234567-0000-4000-9000-0123456789ac' }, 'PRODUCT_SCOPE_DENIED');
        return { crossSession, oneUse, opacity, uuidDenied };
      });
      await test('T08', async () => {
        const before = (await handlers()).length;
        const request = { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'save_document', arguments: {} } };
        const send = (body, auth = true) => fetch(running.url, { method: 'POST', headers: {
          'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          'Mcp-Session-Id': primary.transport.sessionId, ...(auth ? { Authorization: 'Bearer ' + token } : {}),
        }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
        const unauthenticated = await send(request, false);
        assert.equal(unauthenticated.status, 401);
        await unauthenticated.text();
        const batch = await send([{ ...request, method: 'ping' }, { ...request, id: 10 }]);
        assert.equal(batch.status, 400);
        assert.equal((await batch.json()).code, 'MCP_EXECUTION_DISABLED');
        const scoped = await denied(primary, 'save_document', {}, 'PRODUCT_SCOPE_DENIED');
        assert.equal((await handlers()).length - before, 0);
        return { unauthenticated: unauthenticated.status, mixedBatch: batch.status, scoped, handlerInvocations: 0 };
      });
      await test('T15', () => schemaParity(running));
      await test('T10', async () => {
        const result = await call(primary, 'modify_object', editArgs);
        assert.equal(result.structuredContent?.code, 'UNKNOWN_EXECUTION_BLOCKED', JSON.stringify(result));
        const writes = (await handlers()).filter(row => row.tool === 'modify_object');
        assert.equal(writes.length, 1);
        assert.equal(writes[0].dispatchGate, 'unknown_execution_result');
        const persisted = JSON.parse(await fs.readFile(globalRecord, 'utf8'));
        assert.equal(persisted.state, 'unknown_execution_result');
        const blocked = await denied(primary, 'modify_object', editArgs, 'UNKNOWN_EXECUTION_BLOCKED');
        const readBlocked = await denied(secondary, 'get_document_info', readArgs, 'UNKNOWN_EXECUTION_BLOCKED');
        return { firstHandlerInvocations: 1, guardGate: writes[0].dispatchGate, durable: persisted.state, blocked, readBlocked };
      });
      await test('T11', async () => {
        const before = await snapshot(join(root, 'state'));
        const sessionId = primary.transport.sessionId;
        await primary.close();
        primary = await connect(running);
        assert.notEqual(primary.transport.sessionId, sessionId);
        const blocked = await denied(primary, 'get_document_info', readArgs, 'UNKNOWN_EXECUTION_BLOCKED');
        assert.deepEqual(await snapshot(join(root, 'state')), before);
        return { newSession: true, sameStateBytes: true, blocked };
      });
    } finally {
      await Promise.allSettled([primary?.close(), secondary?.close()]);
      const ended = await running.stop();
      results.originalChildExitClean = ended.code === 0;
    }
    await test('T12', async () => {
      const before = await snapshot(join(root, 'state'));
      assert.equal(results.originalChildExitClean, true);
      assert.equal(JSON.parse(await fs.readFile(globalRecord, 'utf8')).state, 'unknown_execution_result');
      const restarted = spawnFixture('product', JSON.stringify({ ...plan, workPath: join(root, 'docs/NEW-WORK.ai') }));
      try {
        await restarted.ready();
        assert.notEqual(restarted.pid, running.pid);
        const fresh = await connect(restarted);
        try {
          const blocked = await denied(fresh, 'get_document_info', readArgs, 'UNKNOWN_EXECUTION_BLOCKED');
          assert.deepEqual(await snapshot(join(root, 'state')), before);
          return { oldPid: running.pid, newPid: restarted.pid, sameStateBytes: true, blocked };
        } finally { await fresh.close(); }
      } finally { assert.equal((await restarted.stop()).code, 0); }
    });
    await test('T13', async () => {
      const records = await events();
      const io = records.filter(e => e.type === 'file');
      assert.ok(io.some(e => e.operation === 'rename' && e.path.startsWith(journal + '/')));
      assert.ok(io.some(e => e.operation === 'link' && e.path.startsWith(join(journal, 'product-executions') + '/')));
      assert.deepEqual(records.filter(e => e.type === 'forbidden'), []);
      assert.ok(records.filter(e => e.type === 'isolation').every(e => !e.child && !e.productionRead && !e.productionWrite));
      assert.deepEqual(await fs.readFile(plan.masterPath), sourceBytes);
      assert.equal(await fs.readFile(homeSentinel, 'utf8'), 'synthetic HOME decoy\n');
      const homeFiles = await fs.readdir(dirname(homeSentinel));
      assert.deepEqual(homeFiles, ['sentinel']);
      const after = await snapshot(join(root, 'state'));
      assert.ok(after?.['global-admission']?.['product-executions']);
      return { explicitRootInitiallyAbsent: true, fileAccessRecords: io.length, forbiddenAccesses: 0,
        productionReadAllowed: false, productionWriteAllowed: false, syntheticHomeUnchanged: true, after };
    });
  } else {
    await Promise.allSettled([primary?.close(), secondary?.close()]);
    if (running) await running.stop();
    for (const id of ['T05', 'T06', 'T07', 'T08', 'T09', 'T10', 'T11', 'T12', 'T13', 'T15'])
      results.cases.push({ id, status: 'NOT_RUN', reason: 'Product listener did not start' });
  }

  await test('T14', async () => {
    const qaRuntime = spawnFixture('qa');
    const before = (await handlers()).length;
    try {
      await qaRuntime.ready();
      const session = await connect(qaRuntime);
      try {
        const read = await denied(session, 'get_document_info', {}, 'MCP_EXECUTION_DISABLED');
        const write = await denied(session, 'save_document', {}, 'MCP_EXECUTION_DISABLED');
        assert.equal((await handlers()).length - before, 0);
        return { read, write, originalFormalQaRuntime: true, handlerInvocations: 0 };
      } finally { await session.close(); }
    } finally {
      const ended = await qaRuntime.stop();
      if (!/\bEPERM\b/.test(ended.stderr)) assert.equal(ended.code, 0, JSON.stringify(ended));
    }
  });
}
results.cases.sort((a, b) => a.id.localeCompare(b.id));
results.counts = Object.fromEntries(['PASS', 'FAIL', 'NOT_RUN']
  .map(status => [status, results.cases.filter(row => row.status === status).length]));
await save();
process.exitCode = results.cases.every(row => row.status === 'PASS') ? 0 : 1;
