import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { recordNative } from '../mcp/ingress-diagnostics.js';

/** Native return is evidence of synchronous transport return only; it is not a
 * tool success, a durable write, or proof that asynchronous effects ended. */
export interface NativeReceipt { requestId: string; dispatchId: string; outcome: 'unknown' | 'native_returned'; exitCode: number | null; signal: string | null; }
interface Scope { requestId: string; receipts: NativeReceipt[]; }
const current = new AsyncLocalStorage<Scope>();
export function isNativeTrackingActive(): boolean { return current.getStore() !== undefined; }
export async function trackNativeRequest<T>(requestId: string, operation: () => Promise<T>): Promise<{ value: T; receipts: readonly NativeReceipt[] }> {
  if (!requestId) throw new Error('NATIVE_REQUEST_ID_REQUIRED');
  const scope: Scope = { requestId, receipts: [] };
  return current.run(scope, async () => {
    const value = await operation();
    return { value, receipts: scope.receipts.map((entry) => ({ ...entry })) };
  });
}
/** A ticket starts UNKNOWN, is scoped to its request, and can only settle once. */
export function beginNativeDispatch(): { returned(): void; unknown(details?: { exitCode?: number | null; signal?: string | null }): void } | undefined {
  const scope = current.getStore();
  if (!scope) return undefined;
  // A handler may catch a timeout and attempt another native operation.  Once
  // any earlier dispatch in this request is unconfirmed, refuse before spawn.
  if (scope.receipts.some((entry) => entry.outcome !== 'native_returned')) {
    throw new Error('NATIVE_PRIOR_EXECUTION_UNKNOWN');
  }
  const receipt: NativeReceipt = { requestId: scope.requestId, dispatchId: randomUUID(), outcome: 'unknown', exitCode: null, signal: null };
  scope.receipts.push(receipt);
  recordNative(receipt.dispatchId, 'started');
  let settled = false;
  return {
    returned() { if (!settled) { settled = true; receipt.outcome = 'native_returned'; receipt.exitCode = 0; receipt.signal = null; recordNative(receipt.dispatchId, 'native_returned'); } },
    unknown(details) { if (!settled) { settled = true; receipt.exitCode = details?.exitCode ?? null; receipt.signal = details?.signal ?? null; recordNative(receipt.dispatchId, 'unknown'); } },
  };
}
/** Require explicit per-tool synchronous-effect contract in addition to every
 * matching native receipt. This helper is a candidate; no product tool is approved here. */
export function receiptsProveSynchronousReturn(requestId: string, receipts: readonly NativeReceipt[], expectedCount: number): boolean {
  return Number.isSafeInteger(expectedCount) && expectedCount > 0 && receipts.length === expectedCount
    && new Set(receipts.map((r) => r.dispatchId)).size === receipts.length
    && receipts.every((r) => r.requestId === requestId && r.outcome === 'native_returned' && r.exitCode === 0 && r.signal === null && !!r.dispatchId);
}

/** A file is publishable only after all native dispatches in this request returned. */
export function nativeDispatchesReturned():boolean {
  const scope=current.getStore();
  return !!scope && receiptsProveSynchronousReturn(scope.requestId,scope.receipts,scope.receipts.length);
}
