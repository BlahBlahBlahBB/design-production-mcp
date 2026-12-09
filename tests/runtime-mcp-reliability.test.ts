import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createDesignProductionMcpServer } from "../src/mcp/server.js";
import { SerializedJsxTransport } from "../src/executor/local-transport.js";
import { drainNativeExecutions } from "../src/executor/native-execution.js";
import { readPending } from "../src/executor/execution-coordinator.js";
import { executeToolJsx } from "../src/illustrator/core/ie3jp/tools/tool-executor.js";
import type { ManagedSessionRegistry } from "../src/production/session/managed-sessions.js";

async function connect(t: TestContext, production?: ManagedSessionRegistry) {
  const server = createDesignProductionMcpServer(production);
  const client = new Client({ name: "r3-a2-isolated", version: "1" });
  const [wire, serverWire] = InMemoryTransport.createLinkedPair();
  await server.connect(serverWire);
  await client.connect(wire);
  t.after(async () => { await client.close(); await server.close(); });
  return { client, wire };
}
async function fixture(t: TestContext, fakeRunner = false) {
  const old = { dir: process.env.DPM_EXECUTION_STATE_DIR, path: process.env.PATH, transport: process.env.ILLUSTRATOR_MCP_TRANSPORT };
  const root = await mkdtemp(join(tmpdir(), "dpm-sdk-test-"));
  process.env.DPM_EXECUTION_STATE_DIR = root;
  if (fakeRunner) {
    const shim = join(root, "fake-osascript.mjs");
    await writeFile(shim, `
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
const runner = fs.readFileSync(process.argv[2], "utf8");
const script = JSON.parse(runner.match(/do javascript of file (".*")/i)[1]);
const code = fs.readFileSync(script, "utf8");
class File {
  constructor(p) { this.p = p; }
  open(m) { this.fd = fs.openSync(this.p, m, 0o600); return true; }
  write(v) { fs.writeFileSync(this.fd, v); return true; }
  close() { fs.closeSync(this.fd); return true; }
  rename(name) { fs.renameSync(this.p, path.join(path.dirname(this.p), name)); return true; }
}
vm.runInNewContext(code, { File });
`);
    await writeFile(join(root, "osascript"), `#!/bin/sh\nexec "${process.execPath}" "${shim}" "$1"\n`, { mode: 0o700 });
    process.env.PATH = root + delimiter + old.path;
    process.env.ILLUSTRATOR_MCP_TRANSPORT = "osascript";
  }
  t.after(async () => {
    await drainNativeExecutions();
    for (const [key, v] of [["DPM_EXECUTION_STATE_DIR", old.dir], ["PATH", old.path], ["ILLUSTRATOR_MCP_TRANSPORT", old.transport]] as const) {
      if (v === undefined) delete process.env[key];
      else process.env[key] = v;
    }
    await rm(root, { force: true, recursive: true });
  });
  return root;
}
const sdkOutput = { ok: true, value: 1 };
function quote(t: string) { return { content: [{ type: "text" as const, text: t }] }; }

test("registers 95 unique public tools without invoking the native bridge", async t => {
  const { client } = await connect(t);
  const list = (await client.listTools()).tools;
  assert.equal(list.length, 95);
  assert.equal(new Set(list.map(x => x.name)).size, 95);
});

test("same SDK session and request ID cannot dispatch the same tool twice", async t => {
  await fixture(t);
  let calls = 0;
  const production = { createWorkCopy: async () => { calls++; return sdkOutput; } } as unknown as ManagedSessionRegistry;
  const { client, wire } = await connect(t, production);
  const send = wire.send.bind(wire);
  let replay: Parameters<typeof send>[0] | undefined;
  wire.send = async (message, options) => {
    if ("method" in message && message.method === "tools/call") replay = message;
    await send(message, options);
  };
  await client.callTool({ name: "create_work_copy", arguments: { masterPath: "/synthetic-master.ai", workPath: "/synthetic-work.ai" } });
  assert.ok(replay);
  await send(replay);
  await delay(30);
  assert.equal(calls, 1);
});

test("separate MCP servers share an admission fence while a Production executor is active", async t => {
  if (process.platform !== "darwin") return t.skip("macOS fake osascript shim");
  await fixture(t, true);
  const transport = new SerializedJsxTransport();
  let entered!: () => void;
  const starting = new Promise<void>(r => { entered = r; });
  const production = {
    createWorkCopy: async () => { entered(); return transport.execute("return { synthetic:true };", { timeoutMs: 1000 }); },
    saveDocument: async () => assert.fail("second server overrode shared fence"),
  } as unknown as ManagedSessionRegistry;
  const a = await connect(t, production);
  const b = await connect(t, production);
  const ongoing = a.client.callTool({ name: "create_work_copy", arguments: { masterPath: "/fixture-A.ai", workPath: "/fixture-B.ai" } });
  await starting;
  const refused = await b.client.callTool({
    name: "create_text_frame",
    arguments: { x: 0, y: 0, contents: "fixture", fill: { type: "none" }, coordinate_system: "document" },
  });
  assert.equal(refused.isError, true);
  assert.match(JSON.stringify(refused.content), /DPM_WRITES_BLOCKED/);
  assert.deepEqual((await ongoing).structuredContent, { ok: true, value: { synthetic: true } });
  assert.equal(readPending(), null);
});

test("actual Core and Production wrappers use one final-result protocol", async t => {
  if (process.platform !== "darwin") return t.skip("macOS fake osascript shim");
  await fixture(t, true);
  const core = await executeToolJsx('writeResultFile(RESULT_PATH, { value: "core" });', {});
  assert.equal(JSON.parse(core.content[0].text).value, "core");
  const local = await new SerializedJsxTransport().execute('return { value: "production" };', { timeoutMs: 1000 });
  assert.deepEqual(local, { ok: true, value: { value: "production" } });
});

test("Core never publishes an intermediate result before a later error or second write", async t => {
  if (process.platform !== "darwin") return t.skip("macOS fake osascript shim");
  await fixture(t, true);
  for (const script of [
    'writeResultFile(RESULT_PATH, { value: "early" }); throw new Error("synthetic");',
    'writeResultFile(RESULT_PATH, { value: "one" }); writeResultFile(RESULT_PATH, { value: "two" });',
  ]) {
    await assert.rejects(executeToolJsx(script, {}, { timeoutMs: 600 }));
  }
});

test("SDK cancellation and disconnect cannot clear a live Production request", async t => {
  if (process.platform !== "darwin") return t.skip("macOS fake osascript shim");
  await fixture(t, true);
  const local = new SerializedJsxTransport();
  let entered!: () => void;
  let finish!: () => void;
  const starting = new Promise<void>(r => { entered = r; });
  const ended = new Promise<void>(r => { finish = r; });
  const production = {
    createWorkCopy: async () => {
      entered();
      try { return await local.execute("for (;;) {}", { timeoutMs: 200 }); }
      finally { finish(); }
    },
  } as unknown as ManagedSessionRegistry;
  const a = await connect(t, production);
  const b = await connect(t, production);
  const c = new AbortController();
  const ongoing = a.client.callTool({ name: "create_work_copy", arguments: { masterPath: "/fixture-A.ai", workPath: "/fixture-B.ai" } },
    undefined, { signal: c.signal });
  await starting;
  await delay(25);
  c.abort();
  await assert.rejects(ongoing);
  await a.wire.close();
  const status = await b.client.callTool({ name: "illustrator_status" });
  assert.match(JSON.stringify(status.content), /DPM_WRITES_BLOCKED/);
  await ended;
  await drainNativeExecutions();
  assert.equal(readPending()?.state, "UNKNOWN");
});

test("held Production result preserves existing verified MASTER refusal when resolved independently", async t => {
  await fixture(t);
  const { client } = await connect(t);
  const result = await client.callTool({ name: "dpm_save_work_copy", arguments: { sessionId: "00000000-0000-4000-8000-000000000000" } });
  assert.equal(result.isError, true);
  assert.equal((result.structuredContent as { ok?: boolean } | undefined)?.ok, false);
  assert.equal(readPending(), null);
});
