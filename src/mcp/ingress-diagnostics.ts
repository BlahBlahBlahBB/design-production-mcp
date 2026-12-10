import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { CORE_TOOL_MANIFEST } from '../production/core-write/manifest.js';

type Context = { ingressId: string; tool: string };
const scope = new AsyncLocalStorage<Context>();
const LIMIT = 128 * 1024;
// Fixed, allowlisted fields only. No headers, arguments, response text, errors,
// client-supplied IDs, document names or native stderr are serialized.
function emit(event: string, context: Context, extra: Record<string, string> = {}): void {
  const target = process.env.DPM_QA_INGRESS_DIAGNOSTICS;
  if (!target) return;
  try {
    const id = process.env.DPM_DIAGNOSTIC_INSTANCE_ID;
    const instanceId = id && /^[0-9a-f-]{36}$/i.test(id) ? id : 'NOT_OBSERVED';
    const rawPort = Number(process.env.DPM_MCP_HTTP_PORT);
    const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? String(rawPort) : 'NOT_OBSERVED';
    const line = JSON.stringify({ time: new Date().toISOString(), runtime: 'dpm-lifecycle02-qa', instanceId, port,
      pid: process.pid, event, ingressId: context.ingressId, tool: context.tool, ...extra }) + '\n';
    const size = (() => { try { return statSync(target).size; } catch { return 0; } })();
    if (size + Buffer.byteLength(line) > LIMIT) writeFileSync(target, '', { mode: 0o600 });
    appendFileSync(target, line, { mode: 0o600 });
  } catch { /* diagnostics must not alter execution or admission */ }
}
export function runIngress<T>(body: unknown, action: () => Promise<T>): Promise<T> {
  const value = body as { method?: unknown; params?: { name?: unknown } } | null;
  if (!value || Array.isArray(value) || value.method !== 'tools/call') return action();
  const name = value.params?.name;
  const tool = typeof name === 'string' && Object.hasOwn(CORE_TOOL_MANIFEST, name) ? name : '[unknown]';
  const context = { ingressId: randomUUID(), tool };
  return scope.run(context, async () => {
    emit('http_ingress', context);
    try { return await action(); }
    finally { emit('http_complete', context); }
  });
}
export function recordAdmission(event: 'entered' | 'result', requestId?: string, result?: string): void {
  const context = scope.getStore();
  if (!context) return;
  // requestId is generated internally, and result is an internal enum supplied
  // by the admission wrapper, never copied from a handler response.
  emit(`admission_${event}`, context, { ...(requestId ? { requestId } : {}), ...(result ? { result } : {}) });
}
export function recordHttpResult(result: 'policy_denied' | 'unknown_session' | 'dispatched' | 'transport_error'): void {
  const context = scope.getStore();
  if (context) emit('http_result', context, { result });
}
export function recordNative(dispatchId: string, result: 'started' | 'native_returned' | 'unknown'): void {
  const context = scope.getStore();
  if (context) emit('native_dispatch', context, { dispatchId, result });
}
