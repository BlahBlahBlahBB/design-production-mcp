import { randomUUID } from 'crypto';

/**
 * Deliberately small, non-content-bearing execution record.  This is returned
 * for failures only; it must remain safe to send to an MCP client or log.
 */
export type ExecutionStage = 'schema_validation' | 'preflight' | 'jsx' | 'verification' | 'transport' | 'result' | 'unknown';
export type ErrorCategory =
  | 'schema_validation'
  | 'preflight_failure'
  | 'jsx_dom_failure'
  | 'verification_failure'
  | 'transport_timeout'
  | 'appleevent_error'
  | 'result_missing'
  | 'unknown_execution_result';
export type ExecutionOutcome =
  | 'not_dispatched'
  | 'confirmed_success'
  | 'confirmed_not_written'
  | 'known_partial_write'
  | 'unknown_execution_result';

export interface StructuredDiagnostic {
  toolName: string;
  executionId: string;
  executionStage: ExecutionStage;
  elapsedMs: number;
  timeoutMs: number | null;
  errorCategory: ErrorCategory;
  nativeErrorNumber: number | null;
  nativeErrorLine: number | null;
  resultFilePresent: boolean | null;
  executionOutcome: ExecutionOutcome;
  /** Fixed-vocabulary text only; never pass through an Illustrator exception. */
  errorSummary: string;
}

export const MAX_DIAGNOSTIC_SUMMARY_LENGTH = 160;
export const MAX_DIAGNOSTIC_TOOL_NAME_LENGTH = 96;

export function newExecutionId(): string {
  return randomUUID();
}

/**
 * Do not redact-and-forward arbitrary exception text: a JSX exception can
 * contain text-frame contents, object names, paths, or the original request.
 * These summaries are fixed vocabulary and therefore have a hard upper bound.
 */
export function diagnosticSummary(category: ErrorCategory, nativeErrorNumber: number | null): string {
  const suffix = nativeErrorNumber == null ? '' : ` (native error ${nativeErrorNumber})`;
  return `${category}${suffix}`.slice(0, MAX_DIAGNOSTIC_SUMMARY_LENGTH);
}

export function createDiagnostic(input: Omit<StructuredDiagnostic, 'executionId' | 'errorSummary'> & {
  executionId?: string;
}): StructuredDiagnostic {
  const nativeErrorNumber = input.nativeErrorNumber ?? null;
  return {
    ...input,
    toolName: input.toolName.slice(0, MAX_DIAGNOSTIC_TOOL_NAME_LENGTH),
    executionId: input.executionId ?? newExecutionId(),
    elapsedMs: Math.max(0, Math.floor(input.elapsedMs)),
    nativeErrorNumber,
    nativeErrorLine: input.nativeErrorLine ?? null,
    errorSummary: diagnosticSummary(input.errorCategory, nativeErrorNumber),
  };
}

export class JsxExecutionError extends Error {
  readonly diagnostic: StructuredDiagnostic;

  constructor(diagnostic: StructuredDiagnostic) {
    // Never use the native exception as Error.message: callers outside the
    // diagnostic dispatcher may otherwise expose sensitive Illustrator data.
    super(diagnostic.errorSummary);
    this.name = 'JsxExecutionError';
    this.diagnostic = diagnostic;
  }
}

export function isJsxExecutionError(error: unknown): error is JsxExecutionError {
  return error instanceof JsxExecutionError;
}

/** Only accept a number delivered in a dedicated, structured native field. */
export function trustedNativeErrorNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

/**
 * AppleScript emits AppleEvent failures in this explicit form. Do not infer a
 * native number from paths, years, UUIDs, object names, or arbitrary stderr.
 */
export function appleEventErrorNumberFromStderr(stderr: unknown): number | null {
  if (typeof stderr !== 'string') return null;
  const appleScript = stderr.match(/execution error:\s[^\r\n]*\((-?\d+)\)/i);
  const appleEvent = stderr.match(/AppleEvent(?:\s+error|\s+timed out)\.?\s*\((-?\d+)\)/i);
  const number = appleScript?.[1] ?? appleEvent?.[1];
  return number == null ? null : trustedNativeErrorNumber(Number(number));
}
