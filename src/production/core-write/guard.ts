import { randomUUID } from 'node:crypto';
import { type CoreToolEffect, effectForCoreTool } from './manifest.js';
import { CoreWriteJournal, CoreWriteJournalError, type CoreWriteJournalRecord, type CoreWriteState, type ManualRecoveryAuthorization } from './journal.js';
import { classifyTrustedWriteResult, type TrustedTerminalState } from './trusted-result-classifier.js';
import type { ManagedQaJsxIdentity } from './document-identity.js';
import type { IllustratorBridge } from '../../executor/bridge.js';

export class CoreWriteGuardError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CoreWriteGuardError'; }
}

export interface DocumentIdentityResolver {
  /** Returns an opaque, verified logical document identity; never a path. */
  resolve(toolName: string, input: unknown): Promise<string | null>;
}

/** Optional capability implemented only by the managed QA work-copy resolver. */
export interface ManagedWorkCopyIdentityRegistrar {
  registerManagedWorkCopy(workPath: string): string;
}

export interface ManagedQaSessionIdentityAuthority {
  managedQaJsxIdentity(sessionId: string): Promise<ManagedQaJsxIdentity | null>;
}

export interface ManagedQaSessionBinder {
  bindManagedQaSession(sessionId: string, workPath: string, bridge: IllustratorBridge): Promise<ManagedQaJsxIdentity | null>;
}

export interface CoreWriteGuardOptions {
  enabled?: boolean;
  journal: CoreWriteJournal;
  identityResolver: DocumentIdentityResolver;
  /**
   * Test seams may inject an explicit terminal state. Production defaults to
   * the strict structured-result classifier and must not infer a state from
   * an exception message or a handler merely resolving.
   */
  terminalStateForResult?: (toolName: string, input: unknown, result: unknown) => TrustedTerminalState;
  /** Test-only crash injection; do not use for recovery. */
  afterDispatchGate?: () => void | Promise<void>;
  /**
   * R2-B3 opt-in mode. It rejects unverified writers before dispatch and is
   * intentionally never constructed by the normal production server.
   */
  qaMode?: boolean;
  /** Product uses the same managed binding plus the global, receipt-backed admission. */
  managedProductMode?: boolean;
}

export interface GuardedOperation {
  toolName: string;
  input: unknown;
  invoke: () => Promise<unknown>;
}

const BLOCKED_BY_UNCERTAINTY = new Set<CoreToolEffect>(['write', 'ui', 'export', 'identity']);
const QA_VERIFIED_CORE_WRITES = new Set(['modify_object', 'modify_objects', 'set_typography', 'generate_template_variants']);
const QA_VERIFIED_DPM_WRITES = new Set(['create-work-copy', 'save-document']);

/**
 * An opt-in foundation. Normal production construction supplies no instance,
 * so R2-A cannot change the frozen Core behavior until R2-B supplies a
 * verified Illustrator document identity and a result verifier.
 */
export class CoreWriteGuard {
  private readonly enabled: boolean;
  private readonly qaMode: boolean;
  private readonly terminalState: NonNullable<CoreWriteGuardOptions['terminalStateForResult']>;
  constructor(private readonly options: CoreWriteGuardOptions) {
    this.enabled = options.enabled === true;
    this.qaMode = options.qaMode === true || options.managedProductMode === true;
    this.terminalState = options.terminalStateForResult ?? classifyTrustedWriteResult;
  }

  async run(operation: GuardedOperation): Promise<unknown> {
    if (!this.enabled) return operation.invoke();
    const effect = effectForCoreTool(operation.toolName, operation.input);
    if (effect === 'read' || effect === 'session') return operation.invoke();
    const managedExport = this.options.managedProductMode && (operation.toolName === 'export' || operation.toolName === 'export_pdf');
    if (this.qaMode && !QA_VERIFIED_CORE_WRITES.has(operation.toolName) && !managedExport) {
      throw new CoreWriteGuardError('CORE_WRITE_GUARD_TOOL_CONTRACT_UNVERIFIED');
    }
    const identity = await this.options.identityResolver.resolve(operation.toolName, operation.input);
    if (!identity) throw new CoreWriteGuardError('CORE_WRITE_GUARD_DOCUMENT_IDENTITY_UNVERIFIED');
    return this.runForDocument(identity, effect, operation.toolName, operation.invoke, () => this.options.identityResolver.resolve(operation.toolName, operation.input), operation.input);
  }

  async runForDocument(documentIdentity: string, effect: CoreToolEffect, toolName: string, invoke: () => Promise<unknown>, revalidateIdentity?: () => Promise<string | null>, input?: unknown): Promise<unknown> {
    if (!this.enabled) return invoke();
    const token = this.options.journal.tokenFor(documentIdentity);
    const existing = await this.options.journal.read(token);
    if (await this.isBlockedByUncertainty(existing, effect, token)) throw new CoreWriteGuardError('CORE_WRITE_GUARD_UNKNOWN_EXECUTION_BLOCKED');
    // Saving, opening, closing, and creating documents change the identity
    // boundary itself, so they must serialize with ordinary document writes.
    if (effect !== 'write' && effect !== 'identity') return invoke();

    const executionId = randomUUID();
    let lock;
    let simulatedCrash = false;
    let dispatchGateDurable = false;
    let terminalAttempted = false;
    let terminalDurable = false;
    try {
      lock = await this.options.journal.acquire(token, executionId);
      const afterLock = await this.options.journal.read(token);
      if (await this.isBlockedByUncertainty(afterLock, effect, token)) throw new CoreWriteGuardError('CORE_WRITE_GUARD_UNKNOWN_EXECUTION_BLOCKED');
      if (revalidateIdentity && await revalidateIdentity() !== documentIdentity) throw new CoreWriteGuardError('CORE_WRITE_GUARD_DOCUMENT_IDENTITY_CHANGED_AFTER_LOCK');
      await this.options.journal.persist({ documentToken: token, executionId, toolName, state: 'not_dispatched' }, 'intent');
      await this.options.journal.persist({ documentToken: token, executionId, toolName, state: 'unknown_execution_result' }, 'dispatch-gate');
      dispatchGateDurable = true;
      try {
        await this.options.afterDispatchGate?.();
      } catch (error) {
        simulatedCrash = true;
        throw error;
      }
      let result: unknown;
      try { result = await invoke(); }
      catch (error) { throw error; } // dispatch gate remains durable unknown
      const terminalState = this.trustedTerminalState(toolName, input, result);
      if (terminalState === 'unknown_execution_result') throw new CoreWriteGuardError('CORE_WRITE_GUARD_RESULT_UNVERIFIED');
      terminalAttempted = true;
      await this.options.journal.persist({ documentToken: token, executionId, toolName, state: terminalState }, 'terminal');
      terminalDurable = true;
      try { if (!this.options.managedProductMode) await this.options.journal.pruneConfirmedTerminals(); } catch { /* capacity housekeeping must not undo a durable terminal state */ }
      return result;
    } catch (error) {
      if (error instanceof CoreWriteJournalError) throw new CoreWriteGuardError(error.code);
      throw error;
    } finally {
      // A test-injected crash models a process which did not execute cleanup.
      // Existing lock files are never assumed to disappear after a real crash.
      // If a terminal record was renamed but its directory fsync failed, a
      // later process must not trust the visible terminal JSON. Leave the
      // lock in place; R2-B will provide an explicit recovery workflow.
      if (lock && !simulatedCrash && dispatchGateDurable && (!terminalAttempted || terminalDurable)) await lock.release();
    }
  }

  /** Used by DPM's internal session registry so non-MCP callers share the same lock/journal. */
  async runDpmWrite(workPath: string, operation: string, invoke: () => Promise<unknown>): Promise<unknown> {
    if (!this.enabled) return invoke();
    if (this.qaMode && !QA_VERIFIED_DPM_WRITES.has(operation)) throw new CoreWriteGuardError('CORE_WRITE_GUARD_TOOL_CONTRACT_UNVERIFIED');
    const identity = await this.options.identityResolver.resolve('dpm_internal_write', { workPath, operation });
    if (!identity) throw new CoreWriteGuardError('CORE_WRITE_GUARD_DOCUMENT_IDENTITY_UNVERIFIED');
    const input = { workPath, operation };
    return this.runForDocument(identity, 'write', `dpm:${operation}`, invoke, async () => this.options.identityResolver.resolve('dpm_internal_write', input), input);
  }

  /**
   * Deliberate, auditable escape hatch for a stale uncertain operation. It
   * never changes that operation into "not written" or "successful".
   */
  async authorizeStaleUnknownRecovery(documentIdentity: string, authorization: ManualRecoveryAuthorization) {
    return this.options.journal.authorizeStaleUnknownRecovery(this.options.journal.tokenFor(documentIdentity), authorization);
  }

  /** Called only after DPM has independently authorized a fresh work-copy session. */
  registerManagedWorkCopy(workPath: string): string | null {
    const resolver = this.options.identityResolver as DocumentIdentityResolver & Partial<ManagedWorkCopyIdentityRegistrar>;
    return typeof resolver.registerManagedWorkCopy === 'function' ? resolver.registerManagedWorkCopy(workPath) : null;
  }

  /**
   * Returns an opaque, engine-verified nonce for the one controlled QA Core
   * writer. This never manufactures a missing authorization.
   */
  async managedQaTemplateIdentity(input: unknown): Promise<ManagedQaJsxIdentity | null> {
    if (!this.qaMode || !isRecord(input) || typeof input.managed_qa_session_id !== 'string') return null;
    const resolver = this.options.identityResolver as DocumentIdentityResolver & Partial<ManagedQaSessionIdentityAuthority>;
    return typeof resolver.managedQaJsxIdentity === 'function'
      ? resolver.managedQaJsxIdentity(input.managed_qa_session_id)
      : null;
  }

  async bindManagedQaSession(sessionId: string, workPath: string, bridge: IllustratorBridge): Promise<boolean> {
    if (!this.qaMode) return true;
    const resolver = this.options.identityResolver as DocumentIdentityResolver & Partial<ManagedQaSessionBinder>;
    return typeof resolver.bindManagedQaSession === 'function'
      ? (await resolver.bindManagedQaSession(sessionId, workPath, bridge)) !== null
      : false;
  }

  private async isBlockedByUncertainty(record: CoreWriteJournalRecord | null, effect: CoreToolEffect, token: string): Promise<boolean> {
    if (!record || !isUncertain(record) || !BLOCKED_BY_UNCERTAINTY.has(effect)) return false;
    // A manual recovery grant is tied to exactly the abandoned execution ID.
    // A newer unknown record cannot inherit that authorization.
    return (await this.options.journal.manualRecoveryFor(token, record.executionId)) === null;
  }

  private trustedTerminalState(toolName: string, input: unknown, result: unknown): TrustedTerminalState {
    const state = this.terminalState(toolName, input, result);
    if (!this.qaMode || state !== 'confirmed_success' || !toolName.startsWith('dpm:')) return state;
    if (toolName === 'dpm:save-document') {
      return isVerifiedDpmSave(result) ? state : 'unknown_execution_result';
    }
    if (toolName === 'dpm:create-work-copy') {
      return isVerifiedDpmWorkCopy(result) ? state : 'unknown_execution_result';
    }
    return 'unknown_execution_result';
  }
}

function isUncertain(record: CoreWriteJournalRecord | null): boolean {
  return record?.state === 'unknown_execution_result' || record?.state === 'known_partial_write';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVerifiedDpmSave(result: unknown): boolean {
  return isRecord(result) && result.ok === true && result.contextState === 'READY'
    && isRecord(result.value) && typeof result.value.path === 'string' && result.value.path.length > 0
    && result.value.saved === true;
}

function isVerifiedDpmWorkCopy(result: unknown): boolean {
  return isRecord(result) && result.ok === true && result.contextState === 'READY'
    && isRecord(result.value) && typeof result.value.sessionId === 'string' && result.value.sessionId.length > 0
    && typeof result.value.workPath === 'string' && result.value.workPath.length > 0
    && isRecord(result.value.verification);
}
