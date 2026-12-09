import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type Outcome = "SUCCESS" | "FAILED" | "PARTIAL" | "UNKNOWN";
export type RecordValue = Record<string, unknown>;
export const isRecord = (v: unknown): v is RecordValue => !!v && typeof v === "object" && !Array.isArray(v);
export const isId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const SAFE = new Set([
  "illustrator_status", "observe_artwork", "get_artboards", "get_document_info", "list_documents",
  "get_document_structure", "get_visual_appearance",
  "get_typography_metrics", "get_text_frame_detail", "list_text_frames",
  "check_contrast", "get_colors", "get_effects", "get_groups", "get_images",
  "get_layers", "get_overprint_info", "get_path_items", "get_selection", "get_symbols",
]);
function isVerifiedRead(tool: string, input: unknown): boolean {
  return SAFE.has(tool) || (tool === "find_objects" && isRecord(input) && input.set_properties === undefined);
}
const RECOVERY = "Do not retry the previous write. Inspect the original document or outputs without editing. After the original Runtime, native runner and Illustrator have stopped, run node dist/src/executor/recover-execution.js --execution-id <id> --document-reviewed with the original Runtime state directory.";

interface Pending {
  callId: string;
  ownerPid: number;
  dispatchId: string | null;
  state: "ACTIVE" | "UNKNOWN" | "PARTIAL";
}
export interface CallState {
  callId: string;
  tool: string;
  input: unknown;
  signal: AbortSignal;
  mutating: boolean;
  pending?: Pending;
  unknown: boolean;
  poisoned: boolean;
  handlerFinished: boolean;
  businessStages: number;
  dispatchedStages: number;
  reportLate: (callId: string, outcome: Outcome) => void;
  outcome?: Outcome;
  lateProven: boolean;
}
const current = new AsyncLocalStorage<CallState>();
export const currentCall = () => current.getStore();

export function executionRoot(): string {
  const path = process.env.DPM_EXECUTION_STATE_DIR ?? join(homedir(), ".dpm-execution-v1");
  if (!isAbsolute(path)) throw new Error("DPM execution state directory must be absolute.");
  return path;
}
function stateDirectory(): string {
  const root = executionRoot();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
    throw new Error("DPM execution state directory is not private.");
  }
  return root;
}
function syncRoot(root: string) {
  if (process.platform === "win32") return;
  const fd = openSync(root, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function putPending(record: Pending, reserve: boolean) {
  const root = stateDirectory();
  const staging = join(root, randomUUID() + ".pending");
  const file = join(root, "pending.json");
  const fd = openSync(staging, "wx", 0o600);
  try {
    try { writeFileSync(fd, JSON.stringify(record)); fsyncSync(fd); }
    finally { closeSync(fd); }
    if (reserve) linkSync(staging, file);
    else renameSync(staging, file);
    syncRoot(root);
  } finally {
    rmSync(staging, { force: true });
  }
}
export function readPending(): Pending | null {
  const root = stateDirectory();
  try {
    const entry: unknown = JSON.parse(readFileSync(join(root, "pending.json"), "utf8"));
    if (!isRecord(entry) || !isId(entry.callId) || typeof entry.ownerPid !== "number"
      || !Number.isSafeInteger(entry.ownerPid) || entry.ownerPid < 1
      || !(entry.state === "ACTIVE" || entry.state === "UNKNOWN" || entry.state === "PARTIAL")
      || !(entry.dispatchId === null || isId(entry.dispatchId))) throw new Error("Unreadable DPM execution record");
    return { callId: entry.callId, ownerPid: entry.ownerPid, dispatchId: entry.dispatchId, state: entry.state };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
function clearPending(expected: Pending) {
  const root = stateDirectory();
  const pending = readPending();
  if (!pending || pending.callId !== expected.callId || pending.ownerPid !== expected.ownerPid
    || pending.dispatchId !== expected.dispatchId) throw new Error("DPM execution owner changed.");
  rmSync(join(root, "pending.json"));
  syncRoot(root);
}
export function finishRecovery(pending: Pending) {
  const root = stateDirectory();
  const observed = readPending();
  if (!observed || observed.callId !== pending.callId || observed.dispatchId !== pending.dispatchId || observed.ownerPid !== pending.ownerPid) {
    throw new Error("DPM execution owner changed.");
  }
  if (pending.dispatchId) rmSync(join(root, pending.dispatchId), { recursive: true, force: true });
  clearPending(pending);
}
export function startDispatch(dispatchId: string, business: boolean): string | undefined {
  const call = currentCall();
  if (call?.signal.aborted || call?.unknown || call?.poisoned) throw new Error("DPM native dispatch refused before launch.");
  if (!call) return;
  if (business) call.businessStages++;
  if (!call.pending) return;
  call.pending = { ...call.pending, dispatchId };
  putPending(call.pending, false);
  const dir = join(stateDirectory(), dispatchId);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}
export function markHeld(state: "UNKNOWN" | "PARTIAL", call = currentCall()) {
  if (!call?.pending) return;
  if (state === "UNKNOWN") call.unknown = true;
  else call.poisoned = true;
  if (call.pending.state === state) return;
  call.pending = { ...call.pending, state };
  try { putPending(call.pending, false); } catch { /* prior durable entry still excludes writes */ }
}
function executionError(code: string, callId?: string): CallToolResult {
  const text = code === "DPM_EXECUTION_UNKNOWN"
    ? "The write may already have executed."
    : "This request was not dispatched. An execution might still be active or require recovery.";
  return {
    isError: true,
    content: [{ type: "text", text: `${code}: ${text} ${RECOVERY}` }],
    _meta: { "dpm.execution": { outcome: code === "DPM_EXECUTION_UNKNOWN" ? "UNKNOWN" : "FAILED", executionId: callId, retrySafe: false } },
  };
}
function release(call: CallState) {
  if (!call.pending) return;
  clearPending(call.pending);
}

export function confirmLate(call: CallState, outcome: Outcome | undefined, business: boolean) {
  if (!business || call.businessStages !== 1 || call.tool !== "create_text_frame"
    || (outcome !== "SUCCESS" && outcome !== "FAILED") || call.poisoned) return;
  if (call.handlerFinished) release(call);
  call.outcome = outcome;
  call.lateProven = true;
  call.reportLate(call.callId, outcome);
}

export async function coordinateCall(
  tool: string, input: unknown, signal: AbortSignal, invoke: () => Promise<CallToolResult>,
  reportLate: CallState["reportLate"] = () => undefined,
): Promise<CallToolResult> {
  if (signal.aborted) return executionError("DPM_EXECUTION_CANCELLED");
  if (isVerifiedRead(tool, input)) {
    if (tool !== "illustrator_status") return invoke();
    let pending: Pending | null = null;
    let available = true;
    try { pending = readPending(); } catch { available = false; }
    if (!pending && available) return invoke();
    const state = !pending ? "UNAVAILABLE" : pending.state === "ACTIVE" && pending.ownerPid !== process.pid ? "UNKNOWN" : pending.state;
    const status = `DPM_WRITES_BLOCKED: ${state}${pending ? " execution " + pending.callId + "." : "."} ${RECOVERY}`;
    return {
      content: [{ type: "text", text: status }],
      _meta: { "dpm.execution": { blocked: true, state, executionId: pending?.callId, recovery: RECOVERY } },
    };
  }
  const call: CallState = {
    callId: randomUUID(), tool, input, signal, mutating: true, unknown: false, poisoned: false,
    handlerFinished: false, businessStages: 0, dispatchedStages: 0, lateProven: false, reportLate,
  };
  try {
    const pending: Pending = { callId: call.callId, ownerPid: process.pid, dispatchId: null, state: "ACTIVE" };
    putPending(pending, true);
    call.pending = pending;
  } catch {
    let pending: Pending | null = null;
    try { pending = readPending(); } catch { /* unreadable state remains closed */ }
    return executionError("DPM_WRITES_BLOCKED", pending?.callId);
  }
  try {
    const result = await current.run(call, invoke);
    if (call.tool === "modify_objects" && call.outcome === "SUCCESS") {
      const text = result.content.find(item => item.type === "text")?.text;
      let parent: unknown;
      try { parent = text && JSON.parse(text); } catch { /* no completion evidence */ }
      if (result.isError || !isRecord(parent) || parent.success !== true) markHeld("UNKNOWN", call);
    }
    if (call.unknown) return executionError("DPM_EXECUTION_UNKNOWN", call.callId);
    if (call.outcome) {
      return { ...result, _meta: { ...result._meta, "dpm.execution": { executionId: call.callId, outcome: call.outcome } } };
    }
    return result;
  } catch (error) {
    if (call.dispatchedStages > 0 && call.outcome !== "FAILED") markHeld("UNKNOWN", call);
    if (call.unknown) return executionError("DPM_EXECUTION_UNKNOWN", call.callId);
    if (call.outcome === "FAILED" || call.dispatchedStages === 0) {
      return {
        isError: true,
        content: [{ type: "text", text: error instanceof Error ? error.message : "DPM request failed before dispatch." }],
        _meta: { "dpm.execution": { executionId: call.callId, outcome: "FAILED" } },
      };
    }
    throw error;
  } finally {
    call.handlerFinished = true;
    if ((!call.unknown && !call.poisoned) || call.lateProven) {
      try { release(call); } catch { /* hold remains for recovery */ }
    }
  }
}
