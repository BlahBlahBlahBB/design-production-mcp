import { beginNativeDispatch, isNativeTrackingActive } from './native-receipts.js';
import { execFile, type ExecFileException } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  confirmLate, currentCall, isRecord, markHeld, startDispatch,
  type CallState, type Outcome, type RecordValue,
} from "./execution-coordinator.js";

export const RESULT_GRACE_MS = 350;
const READ_SLICE_MS = 20;
export interface Dispatch {
  callId: string;
  dispatchId: string;
  directory: string;
}
interface Envelope {
  type: "returned" | "preflight" | "threw";
  payload: RecordValue | unknown[];
}
export type NativeResult =
  | { envelope: Envelope; beforeExit: boolean }
  | { envelope?: undefined; reason: "not_started" | "missing"; error?: ExecFileException };

export function publishJsx(d: Dispatch): string {
  const prefix = JSON.stringify({ version: 1, callId: d.callId, dispatchId: d.dispatchId }).slice(0, -1);
  return `
function __dpmPublish(type, encoded) {
  var temp = new File(${JSON.stringify(join(d.directory, "result.staging"))});
  temp.encoding = "UTF-8";
  if (!temp.open("w")) throw new Error("DPM_RESULT_OPEN_FAILED");
  var written = false;
  try { written = temp.write(${JSON.stringify(prefix)} + ',"type":"' + type + '","payload":' + encoded + ',"final":true}'); }
  finally { if (!temp.close()) written = false; }
  if (!written || !temp.rename("result.final")) throw new Error("DPM_RESULT_PUBLISH_FAILED");
}`;
}

export function parseEnvelope(contents: string, d: Dispatch): Envelope | undefined {
  try {
    const v: unknown = JSON.parse(contents.replace(/^\uFEFF/, ""));
    if (isRecord(v) && v.version === 1 && v.final === true && v.callId === d.callId && v.dispatchId === d.dispatchId
      && (v.type === "returned" || v.type === "preflight" || v.type === "threw")
      && (isRecord(v.payload) || Array.isArray(v.payload))) return { type: v.type, payload: v.payload };
  } catch { /* no complete evidence */ }
}

export function businessOutcome(call: Pick<CallState, "tool" | "input"> & Partial<Pick<CallState, "businessStages">>, e: Envelope, business: boolean): Outcome | undefined {
  const p = e.payload;
  if (e.type === "preflight" && isRecord(p) && p.error === true) return "FAILED";
  if (e.type !== "returned" || (isRecord(p) && (p.error === true || p.ok === false))) return "UNKNOWN";
  if (business && call.tool === "auto_fit_text") {
    if (call.businessStages !== 1 || !isRecord(p) || !isRecord(call.input)
      || p.target_uuid !== call.input.target_uuid || p.min_font_size !== call.input.min_font_size
      || p.max_font_size !== call.input.max_font_size) return "UNKNOWN";
    if (p.success === false && p.state === "FAILED_NO_MUTATION"
      && p.mutation_started === false && p.original_writes === 0) {
      if (p.code === "ISOLATION_UNSUPPORTED" && p.temp_document_cleanup === "NOT_CREATED") return "FAILED";
      if (p.temp_document_cleanup === "VERIFIED" && p.original_state_verified === true) {
        if (p.code === "NO_FIT_IN_RANGE" && p.copy_layout_equivalent === true) return "FAILED";
        if (p.code === "COPY_LAYOUT_NOT_EQUIVALENT" || p.code === "ISOLATED_MEASUREMENT_FAILED") return "FAILED";
      }
    }
    const v = p.verification;
    if (p.success === true && p.original_writes === 1 && p.mutation_started === true
      && p.temp_document_cleanup === "VERIFIED" && p.copy_layout_equivalent === true
      && p.original_state_verified === true && isRecord(v) && v.passed === true
      && v.target_identity_revalidated === true && v.content_and_leading_unchanged === true
      && v.frame_geometry_unchanged === true && v.has_text_overflow_first_read === false
      && v.has_text_overflow_second_read === false && p.has_text_overflow === false
      && typeof p.fitted_font_size === "number" && Number.isFinite(p.fitted_font_size)
      && typeof p.min_font_size === "number" && typeof p.max_font_size === "number"
      && p.fitted_font_size >= p.min_font_size - 0.01 && p.fitted_font_size <= p.max_font_size + 0.01
      && [v.font_size_first_read, v.font_size_second_read].every(
        size => typeof size === "number" && Math.abs(size - (p.fitted_font_size as number)) <= 0.01)) return "SUCCESS";
    return "UNKNOWN";
  }
  if (isRecord(p) && p.success === false && call.tool !== "modify_objects") {
    return typeof p.success_count === "number" && p.success_count > 0 && typeof p.fail_count === "number"
      && p.fail_count > 0 && Array.isArray(p.failed_objects) ? "PARTIAL" : "UNKNOWN";
  }
  if (!business || !isRecord(p)) return;
  if (call.tool === "create_text_frame") {
    const v = p.verified;
    return typeof p.uuid === "string" && p.uuid.length > 0 && p.success !== false && isRecord(v) && v.type === "text"
      && typeof v.contents === "string" && isRecord(v.bounds)
      && [v.bounds.x, v.bounds.y, v.bounds.width, v.bounds.height].every(Number.isFinite) ? "SUCCESS" : "UNKNOWN";
  }
  if (call.tool === "modify_objects") {
    const ids = isRecord(call.input) && Array.isArray(call.input.operations)
      ? call.input.operations.map(x => isRecord(x) ? x.uuid : null) : [];
    const items = p.results;
    if (!Array.isArray(items) || !ids.length || items.length !== ids.length ||
      !items.every((x, i) => isRecord(x) && typeof ids[i] === "string" && x.uuid === ids[i]
        && (x.success === false || (x.success === true && Array.isArray(x.errors) && !x.errors.length
          && (isRecord(x.verified) || isRecord(x.completion)))))) return "UNKNOWN";
    const failed = items.filter(x => !x.success);
    const succeeded = items.length - failed.length;
    if (p.success_count !== succeeded || p.fail_count !== failed.length || p.success !== (failed.length === 0)
      || !Array.isArray(p.failed_objects) || p.failed_objects.length !== failed.length
      || !p.failed_objects.every((x, i) => isRecord(x) && x.uuid === failed[i].uuid)) return "UNKNOWN";
    return succeeded === items.length ? "SUCCESS" : succeeded ? "PARTIAL" : "UNKNOWN";
  }
}

async function probe(d: Dispatch, waitMs: number): Promise<Envelope | undefined> {
  if (waitMs <= 0) return;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const path = join(d.directory, "result.final");
  try {
    return await Promise.race([
      stat(path).then(info => {
        if (!info.isFile() || info.size > 32 * 1024 * 1024 || controller.signal.aborted) return;
        return readFile(path, { encoding: "utf8", signal: controller.signal }).then(raw => parseEnvelope(raw, d));
      }).catch(() => undefined),
      new Promise<undefined>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(undefined); }, waitMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function cleanSettledDirectory(directory: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      rm(directory, { recursive: true, force: true }).catch(() => undefined),
      new Promise<void>(resolve => { timer = setTimeout(resolve, 75); }),
    ]);
  } finally { clearTimeout(timer); }
}

const workers = new Set<Promise<void>>();
export async function drainNativeExecutions() {
  while (workers.size) await Promise.allSettled([...workers]);
}

type Prepare = (d: Dispatch) => Promise<{ command: string; args: string[] }>;
export async function executeNative(prepare: Prepare, timeoutMs: number, business = false): Promise<NativeResult> {
  const call = currentCall();
  const dispatchId = randomUUID();
  const persistent = startDispatch(dispatchId, business);
  const d = { dispatchId, callId: call?.callId ?? randomUUID(), directory: persistent ?? await mkdtemp(join(tmpdir(), "dpm-native-")) };
  let command: string, args: string[];
  try {
    await writeFile(join(d.directory, "result.staging"), "", { flag: "wx", mode: 0o600 });
    ({ command, args } = await prepare(d));
    if (call?.signal.aborted) throw new Error("DPM native dispatch cancelled before launch.");
  } catch (error) {
    await cleanSettledDirectory(d.directory);
    return { reason: "not_started", error: error as ExecFileException };
  }
  let deliver!: (result: NativeResult) => void;
  const response = new Promise<NativeResult>(resolve => { deliver = resolve; });
  const worker = executeAndProbe(command, args, d, timeoutMs, business, call, deliver).catch(() => {
    markHeld("UNKNOWN");
    deliver({ reason: "missing" });
  });
  workers.add(worker);
  void worker.finally(() => workers.delete(worker));
  return response;
}

async function executeAndProbe(
  command: string, args: string[], d: Dispatch, timeoutMs: number, business: boolean, call: CallState | undefined,
  deliver: (result: NativeResult) => void,
) {
  const ticket = beginNativeDispatch();
  const nativeEnd = performance.now() + timeoutMs;
  let exitAt: number | undefined;
  let exitError: ExecFileException | undefined;
  let wake!: () => void;
  const childExited = new Promise<void>(resolve => { wake = resolve; });
  const child = execFile(command, args, { timeout: timeoutMs }, error => {
    if (error) ticket?.unknown({ exitCode: typeof error.code === 'number' ? error.code : null, signal: error.signal ?? null });
    else ticket?.returned();
    exitError = error ?? undefined;
    exitAt = performance.now();
    wake();
  });
  let dispatched = !!child.pid;
  if (dispatched && call) call.dispatchedStages++;
  child.once("spawn", () => {
    if (!dispatched && call) call.dispatchedStages++;
    dispatched = true;
  });
  let deliveredUnknown = false;
  while (true) {
    const before = performance.now();
    const cutoff = Math.min(exitAt ?? Infinity, nativeEnd) + RESULT_GRACE_MS;
    const envelope = await probe(d, Math.min(READ_SLICE_MS, cutoff - before));
    const now = performance.now();
    const limit = Math.min(exitAt ?? Infinity, nativeEnd) + RESULT_GRACE_MS;
    if (exitAt !== undefined && !dispatched && exitError) {
      deliver({ reason: "not_started", error: exitError });
      await cleanSettledDirectory(d.directory);
      return;
    }
    if (envelope && now <= limit) {
      if (exitAt === undefined && isNativeTrackingActive()) {
        // Product proof requires OS transport return as well as the Core envelope.
        // Do not extend the Core deadline or promote a receipt from envelope data.
        let timer: ReturnType<typeof setTimeout> | undefined;
        try { await Promise.race([childExited, new Promise<void>(resolve => {
          timer = setTimeout(resolve, Math.max(0, Math.min(RESULT_GRACE_MS, limit - performance.now())));
        })]); } finally { clearTimeout(timer); }
      }
      if (exitAt === undefined) { ticket?.unknown(); child.kill("SIGTERM"); }
      const outcome = call && businessOutcome(call, envelope, business);
      if (deliveredUnknown) {
        if (call) confirmLate(call, outcome, business);
      } else {
        if (call && (outcome === "UNKNOWN" || (outcome === "FAILED" && call.outcome && call.outcome !== "FAILED"))) {
          markHeld("UNKNOWN", call);
        } else if (call && outcome) {
          call.outcome = outcome;
          if (outcome === "PARTIAL") markHeld("PARTIAL", call);
        }
        deliver({ envelope, beforeExit: exitAt === undefined });
      }
      await cleanSettledDirectory(d.directory);
      return;
    }
    if (!deliveredUnknown && (exitAt !== undefined || now >= nativeEnd)) {
      ticket?.unknown();
      markHeld("UNKNOWN");
      deliver({ reason: "missing", error: exitError });
      deliveredUnknown = true;
    }
    if (now >= limit) return;
    const until = deliveredUnknown ? limit : nativeEnd;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = new Promise<void>(resolve => { timer = setTimeout(resolve, Math.max(0, Math.min(50, until - now))); });
    try { await (exitAt === undefined ? Promise.race([tick, childExited]) : tick); }
    finally { clearTimeout(timer); }
  }
}
