import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const app = resolve(process.argv[2]);
const resources = join(app, "Contents/Resources");
const runtime = join(resources, "DPMRuntime");
const node = join(runtime, "node/bin/node");
const sdk = join(runtime, "app/node_modules/@modelcontextprotocol/sdk/dist/esm");
const launcher = join(resources, "DPMRuntimeHost_DPMRuntimeHostCore.bundle/ProductAdapter/product-http-launcher.mjs");
const manifest = JSON.parse(await readFile(join(runtime, "runtime-manifest.json")));
const { Client } = await import(pathToFileURL(join(sdk, "client/index.js")));
const { StdioClientTransport } = await import(pathToFileURL(join(sdk, "client/stdio.js")));
const { StreamableHTTPServerTransport } = await import(pathToFileURL(join(sdk, "server/streamableHttp.js")));
const { McpServer } = await import(pathToFileURL(join(sdk, "server/mcp.js")));
const { startOriginalHttp } = await import(pathToFileURL(launcher));
const temporary = await mkdtemp(join(tmpdir(), "dpm-plan-b-tests-"));
const env = { HOME: temporary, TMPDIR: temporary, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
const token = randomBytes(48).toString("base64url");
const protocol = "2025-06-18";
const clientInfo = { name: "plan-b-integration", version: "1.0.0" };

function timeout(promise, label, ms = 5000) {
  const controller = new AbortController();
  return Promise.race([
    promise,
    setTimeout(ms, undefined, { ref: false, signal: controller.signal }).then(() => { throw new Error(label); }),
  ]).finally(() => controller.abort());
}

async function availablePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function connection(port, credential = token) {
  const url = `http://127.0.0.1:${port}/mcp`;
  return async (method, { body, sid, bearer = credential, signal, raw = false } = {}) => {
    const headers = { accept: "application/json, text/event-stream", "mcp-protocol-version": protocol };
    if (body) headers["content-type"] = "application/json";
    if (bearer) headers.authorization = "Bearer " + bearer;
    if (sid) headers["mcp-session-id"] = sid;
    const response = await fetch(url, { method, headers, body: body && JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(8000) });
    if (raw) return response;
    const data = await response.text();
    const event = data.split(/\r?\n/).find(line => line.startsWith("data: "));
    return {
      status: response.status,
      sessionId: response.headers.get("mcp-session-id"),
      challenge: response.headers.get("www-authenticate"),
      json: event ? JSON.parse(event.slice(6)) : data.startsWith("{") ? JSON.parse(data) : undefined,
    };
  };
}

const rpc = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params });
const initialize = rpc(1, "initialize", { protocolVersion: protocol, capabilities: {}, clientInfo });

async function connect(request) {
  const { status, sessionId, json } = await request("POST", { body: initialize });
  assert.equal(status, 200);
  assert.equal(json.result.protocolVersion, protocol);
  assert.ok(sessionId);
  const notify = await request("POST", { sid: sessionId, body: { jsonrpc: "2.0", method: "notifications/initialized" } });
  assert.equal(notify.status, 202);
  return sessionId;
}

async function start(port) {
  const instanceId = randomUUID();
  const generation = 1;
  const child = spawn(node, [launcher], { cwd: "/", stdio: ["pipe", "pipe", "pipe"], env: {
    ...env, DPM_MCP_ACCESS_TOKEN: token, DPM_MCP_HTTP_PORT: String(port),
    DPM_PRODUCT_INSTANCE_ID: instanceId, DPM_PRODUCT_GENERATION: String(generation),
    DPM_RUNTIME_STATE_DOMAIN: manifest.runtimeDomain, DPM_RUNTIME_BUILD_ID: manifest.buildId,
  } });
  const exited = once(child, "exit");
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function frame() {
    const { value, done } = await timeout(lines.next(), "runtime frame timeout");
    assert.ok(!done, errors);
    const result = JSON.parse(value);
    assert.equal(result.instanceId, instanceId);
    assert.equal(result.generation, generation);
    return result;
  }
  try {
    const hello = await frame();
    assert.equal(hello.type, "hello");
    assert.equal(hello.payload.pid, child.pid);
    child.stdin.write(JSON.stringify({ instanceId, generation, schemaVersion: 1,
      sequence: 1, type: "start", payload: {} }) + "\n");
    const ready = await frame();
    assert.equal(ready.type, "ready");
    assert.deepEqual(ready.payload, { pid: child.pid, port });
    return { child, exited };
  } catch (error) {
    child.stdin.end();
    await timeout(exited, "runtime did not exit after startup failure");
    throw error;
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

const sorted = tools => tools.toSorted((a, b) => a.name.localeCompare(b.name));
async function verifyPackagedRuntime() {
  const client = new Client(clientInfo);
  const stdio = new StdioClientTransport({ command: node, args: [join(runtime, "app/dist/src/mcp/stdio.js")],
    cwd: "/", env, stderr: "pipe" });
  let original;
  try {
    await client.connect(stdio, { timeout: 5000 });
    original = await client.listTools({}, { timeout: 5000 });
  } finally { await client.close(); }

  const port = await availablePort();
  const request = connection(port);
  const stops = [];
  let descriptorHash;
  for (let run = 0; run < 2; run++) {
    const { child, exited } = await start(port);
    try {
      const missing = await request("POST", { body: initialize, bearer: "" });
      const wrong = await request("POST", { body: initialize, bearer: randomBytes(48).toString("base64url") });
      for (const denied of [missing, wrong]) {
        assert.equal(denied.status, 401);
        assert.equal(denied.sessionId, null);
        assert.equal(denied.challenge, "Bearer");
      }
      const first = await connect(request);
      const second = await connect(request);
      assert.notEqual(first, second);
      const listed = await request("POST", { sid: first, body: rpc(2, "tools/list") });
      assert.equal(listed.status, 200);
      assert.equal(original.nextCursor, undefined);
      assert.equal(listed.json.result.nextCursor, undefined);
      const tools = sorted(listed.json.result.tools);
      assert.equal(tools.length, 97);
      assert.equal(new Set(tools.map(tool => tool.name)).size, 97);
      assert.deepEqual(tools, sorted(original.tools));
      descriptorHash = createHash("sha256").update(JSON.stringify(canonical(tools))).digest("hex");
      assert.equal(descriptorHash, "100f28e19d69c1a17af345f370f31c5a049b25f6c2dc362afd7e3d7391f145e9");

      const call = async (sid, id, name, args) => {
        const reply = await request("POST", { sid, body: rpc(id, "tools/call", { name, arguments: args }) });
        assert.equal(reply.status, 200);
        assert.equal(reply.json.id, id);
        return reply.json.result;
      };
      const initial = await call(second, 3, "set_workflow", {});
      assert.equal(JSON.parse(initial.content[0].text).currentWorkflow, null);
      const write = await call(first, 3, "set_workflow", { workflow: "print" });
      assert.equal(JSON.parse(write.content[0].text).coordinateSystem, "document");
      const shared = await call(second, 4, "set_workflow", {});
      assert.equal(JSON.parse(shared.content[0].text).currentWorkflow, "print");
      const invalid = await call(first, 4, "set_workflow", { workflow: "BOGUS" });
      assert.equal(invalid.isError, true);
      assert.match(invalid.content[0].text, /Invalid arguments for tool set_workflow/);
      const invalidArtboard = await call(second, 5, "get_artboards", { index: -1 });
      assert.equal(invalidArtboard.isError, true);
      assert.match(invalidArtboard.content[0].text, /Invalid arguments for tool get_artboards/);
      const originalProduction = await call(first, 5, "reconcile_work_copy", { attemptId: randomUUID() });
      assert.match(originalProduction.content[0].text, /WORK_COPY_PENDING_ATTEMPT_NOT_FOUND/);
      const stream = await request("GET", { sid: first, raw: true });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get("content-type"), /^text\/event-stream/);

      const before = performance.now();
      child.kill("SIGTERM");
      const body = stream.text();
      assert.deepEqual(await timeout(exited, "SSE stop exceeded existing Desktop window", 3000), [0, null]);
      await timeout(body, "SSE did not end cleanly");
      stops.push(Math.round(performance.now() - before));
      await assert.rejects(request("POST", { body: initialize }), error => error.cause?.code === "ECONNREFUSED");
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.stdin.end();
        await timeout(exited, "runtime did not gracefully exit in test cleanup");
      }
    }
  }
  return { tools: 97, descriptorHash, bearer: "401 for absent/wrong tokens", handshake: "200/202/200",
    validAndInvalidArguments: "PASS", productionRegistry: "PASS", workflowState: "shared across HTTP sessions, reset on process restart",
    loopbackPort: port, sseShutdownMs: stops, samePortRestarts: 1 };
}

async function verifyInFlightDrain() {
  let enterConnected, enterDisconnected, releaseConnected, releaseDisconnected, handlerCount = 0;
  const connected = new Promise(resolve => { enterConnected = resolve; });
  const disconnected = new Promise(resolve => { enterDisconnected = resolve; });
  const connectedFinish = new Promise(resolve => { releaseConnected = resolve; });
  const disconnectedFinish = new Promise(resolve => { releaseDisconnected = resolve; });
  let sdkDrainObserved = false;
  const createMcpServer = () => {
    const server = new McpServer({ name: "lifecycle-test", version: "1.0.0" });
    server.registerTool("hold", {}, async () => {
      if (++handlerCount === 1) {
        enterConnected();
        await connectedFinish;
      } else {
        enterDisconnected();
        await disconnectedFinish;
      }
      return { content: [{ type: "text", text: "completed" }] };
    });
    return server;
  };
  const server = await startOriginalHttp({ port: 0, token, createMcpServer, StreamableHTTPServerTransport,
    drainRuntime: async () => { sdkDrainObserved = true; } });
  const request = connection(server.port);
  const abort = new AbortController();
  try {
    const sid = await connect(request);
    const second = await connect(request);
    const send = rpc(3, "tools/call", { name: "hold", arguments: {} });
    const stream = await request("GET", { sid, raw: true });
    assert.equal(stream.status, 200);
    const kept = request("POST", { sid, body: send });
    await timeout(connected, "connected test call was not dispatched");
    const cancelled = request("POST", { sid: second, body: send, signal: abort.signal }).catch(error => error);
    await timeout(disconnected, "disconnected test call was not dispatched");
    abort.abort();
    assert.equal((await cancelled).name, "AbortError");

    const closing = server.close();
    await timeout(stream.text(), "standalone SSE did not close promptly");
    const early = await Promise.race([closing.then(() => true), setTimeout(75, false)]);
    assert.equal(early, false);
    assert.equal(sdkDrainObserved, false);
    const rejected = await request("POST", { body: initialize }).catch(error => error);
    assert.ok(rejected instanceof Error || rejected.status === 503);
    releaseConnected();
    const reply = await timeout(kept, "active HTTP response was lost during shutdown");
    assert.equal(reply.json.result.content[0].text, "completed");
    assert.equal(await Promise.race([closing.then(() => true), setTimeout(75, false)]), false);
    assert.equal(sdkDrainObserved, false);
    releaseDisconnected();
    await timeout(closing, "in-flight shutdown did not complete");
    assert.equal(sdkDrainObserved, true);
    return { connectedCallComplete: true, disconnectedCallAwaited: true, newCallsRejected: true, sseEnded: true };
  } finally {
    abort.abort();
    releaseConnected();
    releaseDisconnected();
    await server.close();
  }
}

try {
  const packaging = await verifyPackagedRuntime();
  const inFlightDrain = await verifyInFlightDrain();
  console.log(JSON.stringify({ buildId: manifest.buildId, originalSourceCommit: manifest.originalSourceCommit,
    packaging, inFlightDrain, illustratorCalls: 0 }, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
