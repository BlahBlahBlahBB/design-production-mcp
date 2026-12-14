import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import {
  coordinateCall, readPending, type Outcome,
} from "../src/executor/execution-coordinator.js";
import {
  businessOutcome, drainNativeExecutions, executeNative, parseEnvelope, publishJsx, RESULT_GRACE_MS,
  type Dispatch,
} from "../src/executor/native-execution.js";
import { recoverExecution } from "../src/executor/recover-execution.js";
import { waitForPendingExecutions } from "../src/illustrator/core/ie3jp/executor/jsx-runner.js";

const created = { uuid: "object-from-Illustrator", verified: {
  type: "text", contents: "synthetic", bounds: { x: 0, y: 0, width: 20, height: 4 },
} };
const batch = {
  success: false, success_count: 1, fail_count: 1,
  results: [
    { uuid: "a", success: true, errors: [], verified: { type: "PathItem" } },
    { uuid: "b", success: false, errors: ["synthetic failure"] },
  ],
  failed_objects: [{ uuid: "b" }],
};
const input = { operations: [{ uuid: "a" }, { uuid: "b" }] };
const returned = { content: [{ type: "text" as const, text: JSON.stringify(created) }] };
const d: Dispatch = { callId: randomUUID(), dispatchId: randomUUID(), directory: "/fixture" };
function data(dispatch = d, payload: unknown = created, type = "returned") {
  return { version: 1, final: true, callId: dispatch.callId, dispatchId: dispatch.dispatchId, type, payload };
}
function classified(tool: string, payload: unknown, args?: unknown, type = "returned", business = true): Outcome | undefined {
  const proof = parseEnvelope(JSON.stringify(data(d, payload, type)), d);
  assert.ok(proof);
  return businessOutcome({ tool, input: args }, proof, business);
}
async function fixture(t: TestContext) {
  const old = process.env.DPM_EXECUTION_STATE_DIR;
  const root = await mkdtemp(join(tmpdir(), "dpm-runtime-test-"));
  process.env.DPM_EXECUTION_STATE_DIR = root;
  t.after(async () => {
    await drainNativeExecutions();
    if (old === undefined) delete process.env.DPM_EXECUTION_STATE_DIR;
    else process.env.DPM_EXECUTION_STATE_DIR = old;
    await rm(root, { recursive: true, force: true });
  });
  return root;
}
function initiate(tool: string, invoke: Parameters<typeof coordinateCall>[3], args?: unknown, signal = new AbortController().signal, reportLate?: (id: string, outcome: Outcome) => void) {
  return coordinateCall(tool, args, signal, invoke, reportLate);
}
function meta(out: Awaited<ReturnType<typeof initiate>>) {
  return out._meta?.["dpm.execution"] as { outcome?: Outcome; executionId?: string; blocked?: boolean; state?: string } | undefined;
}
async function publish(dispatch: Dispatch, payload: unknown = created, type = "returned") {
  const staging = join(dispatch.directory, "manual-test-staging");
  await writeFile(staging, JSON.stringify(data(dispatch, payload, type)), { mode: 0o600 });
  await rename(staging, join(dispatch.directory, "result.final"));
}
function child(code = "") { return { command: process.execPath, args: ["-e", code] }; }
function launched() {
  let ready!: (dispatch: Dispatch) => void;
  const dispatchReady = new Promise<Dispatch>(resolve => { ready = resolve; });
  let launches = 0;
  function run(timeoutMs = 240, code = "setInterval(() => {}, 1000)", business = true) {
    return executeNative(async dispatch => {
      launches++;
      ready(dispatch);
      return child(code);
    }, timeoutMs, business);
  }
  return { run, dispatchReady, count: () => launches };
}

test("accepts the final native proof and preserves the legacy creation payload", () => {
  assert.deepEqual(parseEnvelope(JSON.stringify(data()), d)?.payload, created);
  assert.equal(classified("create_text_frame", created), "SUCCESS");
});
for (const [name, raw] of [
  ["partial JSON", '{"version":1'],
  ["invalid JSON", 'not-json'],
  ["old unwrapped result", JSON.stringify(created)],
  ["wrong call identity", JSON.stringify({ ...data(), callId: randomUUID() })],
  ["wrong dispatch identity", JSON.stringify({ ...data(), dispatchId: randomUUID() })],
  ["uncommitted result", JSON.stringify({ ...data(), final: false })],
  ["wrong protocol version", JSON.stringify({ ...data(), version: 2 })],
  ["missing payload", JSON.stringify({ ...data(), payload: undefined })],
  ["scalar payload", JSON.stringify({ ...data(), payload: 5 })],
  ["unrecognized completion origin", JSON.stringify({ ...data(), type: "foreign" })],
]) test(`rejects ${name}`, () => assert.equal(parseEnvelope(raw, d), undefined));

test("records a trustworthy preflight failure", () => {
  assert.equal(classified("create_text_frame", { error: true }, null, "preflight"), "FAILED");
});
test("ordinary post-dispatch business errors are unknown", () => {
  assert.equal(classified("create_text_frame", { error: true }), "UNKNOWN");
});
test("trapped Production JSX errors are unknown", () => {
  assert.equal(classified("dpm_save_work_copy", { ok: false }, null, "threw"), "UNKNOWN");
});
test("no business proof, no new SUCCESS for a legacy tool", () => {
  assert.equal(classified("create_rectangle", { success: true }), undefined);
});
test("no implicit creation proof from an unrelated coordinate phase", () => {
  assert.equal(classified("create_text_frame", { colorMode: "RGB" }, null, "returned", false), undefined);
});
test("a truthy but incomplete create result is not proof", () => {
  assert.equal(classified("create_text_frame", { uuid: "object", success: true }), "UNKNOWN");
});
test("an incomplete verification snapshot cannot establish success", () => {
  assert.equal(classified("create_text_frame", { ...created, verified: { ...created.verified, bounds: {} } }), "UNKNOWN");
});
test("partial results preserve the verified successful and failed members", () => {
  assert.equal(classified("modify_objects", batch, input), "PARTIAL");
});
test("batch response must correspond to requested targets", () => {
  assert.equal(classified("modify_objects", batch, { operations: [{ uuid: "wrong" }, { uuid: "b" }] }), "UNKNOWN");
});
test("batch response cannot claim results not accounted for by counters", () => {
  assert.equal(classified("modify_objects", { ...batch, success_count: 2 }, input), "UNKNOWN");
});
test("malformed failed member is not a terminal business success", () => {
  assert.equal(classified("modify_objects", { ...batch, failed_objects: [null] }, input), "UNKNOWN");
});
test("a successful batch member requires its existing verification or completion receipt", () => {
  const suspect = { ...batch, results: [{ uuid: "a", success: true, errors: [] }, batch.results[1]] };
  assert.equal(classified("modify_objects", suspect, input), "UNKNOWN");
});

test("shared publisher writes and closes the stage before promoting it", () => {
  const order: string[] = [];
  let encoded = "";
  class File {
    open() { order.push("open"); return true; }
    write(v: string) { order.push("write"); encoded = v; return true; }
    close() { order.push("close"); return true; }
    rename(name: string) { order.push(name); return true; }
  }
  runInNewContext(publishJsx(d) + `\n__dpmPublish("returned", ${JSON.stringify(JSON.stringify(created))});`, { File });
  assert.deepEqual(order, ["open", "write", "close", "result.final"]);
  assert.deepEqual(parseEnvelope(encoded, d)?.payload, created);
});

test("failed JSX file close cannot publish a final result", () => {
  class File {
    open() { return true; }
    write() { return true; }
    close() { return false; }
    rename() { assert.fail("publishing a file that failed to close"); }
  }
  assert.throws(() => runInNewContext(publishJsx(d) + '\n__dpmPublish("returned", "{}");', { File }), /DPM_RESULT_PUBLISH_FAILED/);
});

test("authoritative on-time response carries legacy text unchanged", async t => {
  await fixture(t);
  const a = launched();
  const result = initiate("create_text_frame", async () => {
    assert.ok((await a.run(500)).envelope);
    return returned;
  });
  await publish(await a.dispatchReady);
  const output = await result;
  assert.equal(meta(output)?.outcome, "SUCCESS");
  assert.deepEqual(output.content, returned.content);
  assert.equal(readPending(), null);
});

test("normal spawn failure is proven not started", async t => {
  const root = await fixture(t);
  const result = await initiate("create_text_frame", async () => {
    const evidence = await executeNative(async () => ({ command: join(root, "missing-executable"), args: [] }), 200, true);
    assert.ok(!evidence.envelope);
    assert.equal(evidence.reason, "not_started");
    throw Error("runner could not start");
  });
  assert.equal(meta(result)?.outcome, "FAILED");
  assert.equal(readPending(), null);
});

test("terminal preflight preserves the legacy failure wording", async t => {
  await fixture(t);
  const a = launched();
  const result = initiate("create_text_frame", async () => {
    await a.run(500);
    throw Error("No document is open.");
  });
  await publish(await a.dispatchReady, { error: true, message: "No document is open." }, "preflight");
  const output = await result;
  assert.equal(meta(output)?.outcome, "FAILED");
  assert.deepEqual(output.content, [{ type: "text", text: "No document is open." }]);
  assert.equal(readPending(), null);
});

test("MCP partial payload stays intact and ambiguous objects keep protection", async t => {
  await fixture(t);
  const a = launched();
  const expected = [{ type: "text" as const, text: JSON.stringify(batch) }];
  const result = initiate("modify_objects", async () => { await a.run(500); return { content: expected }; }, input);
  await publish(await a.dispatchReady, batch);
  const output = await result;
  assert.deepEqual(output.content, expected);
  assert.equal(meta(output)?.outcome, "PARTIAL");
  assert.equal(readPending()?.state, "PARTIAL");
});

test("a successful native stage cannot certify a failed parent modify_objects response", async t => {
  await fixture(t);
  const a = launched();
  const result = initiate("modify_objects", async () => {
    await a.run(500);
    return { content: [{ type: "text", text: '{"success":false,"error":true}' }] };
  }, { operations: [{ uuid: "a" }] });
  await publish(await a.dispatchReady, { success: true, success_count: 1, fail_count: 0, results: [batch.results[0]], failed_objects: [] });
  assert.equal(meta(await result)?.outcome, "UNKNOWN");
  assert.equal(readPending()?.state, "UNKNOWN");
});

test("first verified child result before exit can settle while its launcher is still alive", async t => {
  await fixture(t);
  const a = launched();
  const result = a.run(1000);
  await publish(await a.dispatchReady);
  const proof = await result;
  assert.ok(proof.envelope && proof.beforeExit);
});

test("late after real SIGTERM, status can update while delivered UNKNOWN stays unchanged", async t => {
  await fixture(t);
  const a = launched();
  const late: Outcome[] = [];
  const call = initiate("create_text_frame", async () => {
    const proof = await a.run(220);
    assert.ok(!proof.envelope && proof.reason === "missing");
    assert.equal(proof.error?.signal, "SIGTERM");
    return returned;
  }, undefined, undefined, (_id, outcome) => late.push(outcome));
  const dispatch = await a.dispatchReady;
  const delivered = await call;
  assert.equal(meta(delivered)?.outcome, "UNKNOWN");
  assert.equal(readPending()?.callId, dispatch.callId);
  await publish(dispatch);
  await drainNativeExecutions();
  assert.deepEqual(late, ["SUCCESS"]);
  assert.equal(readPending(), null);
  assert.equal(meta(delivered)?.outcome, "UNKNOWN");
  assert.equal(a.count(), 1);
});

test("out-of-window proof cannot change diagnosis and scratch survives the drain", async t => {
  await fixture(t);
  const a = launched();
  const result = initiate("create_text_frame", async () => { await a.run(100, ""); return returned; });
  const dispatch = await a.dispatchReady;
  assert.equal(meta(await result)?.outcome, "UNKNOWN");
  await waitForPendingExecutions();
  await publish(dispatch);
  assert.equal(readPending()?.dispatchId, dispatch.dispatchId);
  assert.equal((await stat(dispatch.directory)).mode & 0o077, 0);
});

test("ordinary client cancellation before dispatch causes no spawn", async t => {
  await fixture(t);
  const aborted = AbortSignal.abort();
  const output = await initiate("create_text_frame", async () => assert.fail("dispatch after cancellation"), undefined, aborted);
  assert.equal(meta(output)?.outcome, "FAILED");
  assert.equal(readPending(), null);
});

test("cancel after dispatch does not shorten the native budget or release an ambiguous write", async t => {
  await fixture(t);
  const controller = new AbortController();
  const a = launched();
  const result = initiate("create_text_frame", async () => { await a.run(170); return returned; }, null, controller.signal);
  const request = await a.dispatchReady;
  await delay(60);
  controller.abort();
  assert.equal(readPending()?.callId, request.callId);
  assert.equal(meta(await result)?.outcome, "UNKNOWN");
  assert.equal(readPending()?.state, "UNKNOWN");
});

test("daemon-independent state blocks every cross-executor write while Core is held", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => { await a.run(140); return returned; });
  await a.dispatchReady;
  for (const tool of ["create_work_copy", "reconcile_work_copy", "dpm_save_work_copy", "find_objects", "open_document"]) {
    const blocked = await initiate(tool, async () => assert.fail("new write dispatched"));
    assert.equal(meta(blocked)?.outcome, "FAILED");
  }
  assert.equal(meta(await original)?.outcome, "UNKNOWN");
  assert.equal(a.count(), 1);
});

test("a bounded native hold does not prevent independent read-only observation", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => { await a.run(140); return returned; });
  await a.dispatchReady;
  assert.deepEqual(await initiate("observe_artwork", async () => returned), returned);
  assert.ok(readPending());
  await original;
  const diagnosis = await initiate("illustrator_status", async () => assert.fail("status should report from durable state"));
  assert.equal(meta(diagnosis)?.blocked, true);
  assert.equal(meta(diagnosis)?.state, "UNKNOWN");
});

test("foreign final file cannot clear the current operator fence", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => { await a.run(170); return returned; });
  const dispatch = await a.dispatchReady;
  await publish({ ...dispatch, dispatchId: randomUUID() });
  assert.equal(meta(await original)?.outcome, "UNKNOWN");
  await drainNativeExecutions();
  assert.equal(readPending()?.dispatchId, dispatch.dispatchId);
});

test("the original handler cannot dispatch an extra stage after an unresolved result", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => {
    await a.run(110);
    await assert.rejects(() => a.run(100), /refused before launch/);
    return returned;
  });
  assert.equal(meta(await original)?.outcome, "UNKNOWN");
  assert.equal(a.count(), 1);
});

test("success of an intermediate native stage does not release the parent reservation", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => {
    await a.run(450);
    const blocked = await initiate("dpm_save_work_copy", async () => assert.fail("overlapped parent"));
    assert.equal(meta(blocked)?.outcome, "FAILED");
    return returned;
  });
  await publish(await a.dispatchReady);
  assert.equal(meta(await original)?.outcome, "SUCCESS");
  assert.equal(readPending(), null);
});

test("recovery proves original owner and native activity stopped and requires the operator review", async t => {
  await fixture(t);
  const a = launched();
  const original = initiate("create_text_frame", async () => { await a.run(110, ""); return returned; });
  const dispatch = await a.dispatchReady;
  await original;
  await drainNativeExecutions();
  const current = { pid: process.pid, executable: process.execPath, command: "fixture local CLI" };
  assert.throws(() => recoverExecution(dispatch.callId, false), /explicit target/);
  assert.throws(() => recoverExecution(randomUUID(), true), /does not match/);
  assert.throws(() => recoverExecution(dispatch.callId, true, () => [current], () => true), /Stop the original/);
  assert.throws(() => recoverExecution(dispatch.callId, true, () => [current, { pid: 777, executable: "Adobe Illustrator", command: "" }], () => false), /Quit Illustrator/);
  assert.throws(() => recoverExecution(dispatch.callId, true, () => [current, { pid: 777, executable: "osascript", command: join(dispatch.directory, "run.scpt") }], () => false), /native runner/);
  recoverExecution(dispatch.callId, true, () => [current], () => false);
  assert.equal(readPending(), null);
  await assert.rejects(stat(dispatch.directory), { code: "ENOENT" });
  assert.deepEqual(await initiate("create_text_frame", async () => returned), returned);
});

test("persisted orphan denies a fresh Node client after restart", async t => {
  const root = await fixture(t);
  const marker = { callId: randomUUID(), dispatchId: randomUUID(), ownerPid: 9999999, state: "ACTIVE" };
  await writeFile(join(root, "pending.json"), JSON.stringify(marker), { mode: 0o600 });
  await mkdir(join(root, marker.dispatchId), { mode: 0o700 });
  const coordinator = new URL("../src/executor/execution-coordinator.js", import.meta.url).href;
  const script = `import {coordinateCall} from ${JSON.stringify(coordinator)};
const result = await coordinateCall('dpm_save_work_copy', {}, new AbortController().signal, async()=>{throw Error('unexpected');});
process.stdout.write(JSON.stringify(result._meta));`;
  const { execFileSync } = await import("node:child_process");
  const o = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 3000 }));
  assert.equal(o["dpm.execution"].executionId, marker.callId);
  assert.equal(readPending()?.dispatchId, marker.dispatchId);
});

test("malformed durable state blocks writes without deleting the record", async t => {
  const root = await fixture(t);
  await writeFile(join(root, "pending.json"), "{malformed", { mode: 0o600 });
  assert.equal(meta(await initiate("create_text_frame", async () => assert.fail("admission bypass")))?.outcome, "FAILED");
  assert.equal(await readFile(join(root, "pending.json"), "utf8"), "{malformed");
});

test("the reconciliation budget is fixed and cannot be extended by a late file", () => {
  assert.equal(RESULT_GRACE_MS, 350);
});

test("auto-fit ambiguous cleanup or commit holds the original execution and fences the next write", async t => {
  await fixture(t);
  const args = { target_uuid:"fixture", min_font_size:40, max_font_size:48 };
  const native = launched();
  const result = initiate("auto_fit_text", async () => {
    await native.run(400);
    return returned;
  }, args);
  const dispatch = await native.dispatchReady;
  await publish(dispatch, { ...args, success:false, code:"FINAL_VERIFICATION_FAILED", state:"ISOLATION_UNVERIFIED",
    mutation_started:true, original_writes:1, temp_document_cleanup:"VERIFIED", copy_layout_equivalent:true,
    original_state_verified:true });
  assert.equal(meta(await result)?.outcome, "UNKNOWN");
  assert.equal(readPending()?.callId, dispatch.callId);
  const blocked = await initiate("auto_fit_text", async () => assert.fail("repeat dispatched"), args);
  assert.equal(meta(blocked)?.outcome, "FAILED");
  assert.equal(native.count(), 1);
});
