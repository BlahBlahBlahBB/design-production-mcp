import { randomUUID } from 'node:crypto';
import { CoreWriteJournal, type JournalLock } from '../production/core-write/journal.js';
import { trackNativeRequest, receiptsProveSynchronousReturn, type NativeReceipt } from '../executor/native-receipts.js';
import { qaReadContract } from './qa-read-contract.js';
import { QA_DOMAIN, trustedQaReadTerminal } from './qa-recovery.js';
import type { ProductReadEvidence } from './product-history.js';
import { recordAdmission } from './ingress-diagnostics.js';
import type { ProductOperatorScope } from './product-operator-scope.js';

/** Optional stricter checks for the product runtime, repeated under the same
 * global lock used by the existing admission path. No product state is seeded. */
export interface ProductHistoryPolicy {
  check(heldId?: string): Promise<string | undefined>;
  prepareFirstRun?(): Promise<string | undefined>;
  seedIfFirstRun?(heldId:string):Promise<void>;
  trustedInitialRecord?(record:{executionId:string;toolName:string;state:string}):boolean;
  appendExecution?(executionId:string,toolName:string,state:'dispatch_pending'|'confirmed_success'|'unknown_execution_result'|'admission_blocked', evidence?: ProductReadEvidence):Promise<string>;
}

/** Private host policy. MCP requests can supply tool arguments, never this callback. */
export interface ProductScopePolicy {
  hasActiveGrant?(): boolean;
  authorize(tool: string, input: unknown): boolean;
  isReservationCurrent?(): boolean;
  revalidate?(tool: string, input: unknown): boolean;
  finish?(): void;
  /** Releases the synchronous grant/revoke reservation after a terminal or UNKNOWN result. */
  release?(): void;
  readRecoveryBinding?(): string | undefined;
  scopeForReservation?(): ProductOperatorScope | undefined;
}

/** Candidate only: caller must supply an audited synchronous-effect contract.
 * No production tool contract is asserted by this module. */
export class TrackedAdmission {
  private busy = false;
  readonly journal: CoreWriteJournal;
  readonly domain: string;
  private readonly productScopePolicy?: ProductScopePolicy;
  constructor(directory: string, private readonly historicalUnknowns: readonly string[],
    private readonly synchronousContract: (tool: string, result: unknown, receipts: readonly NativeReceipt[]) => boolean = () => false,
    private readonly historicalRecovery: (heldId:string) => Promise<boolean> = async () => false,
    private readonly productHistory?: ProductHistoryPolicy,
    productScope?: ProductScopePolicy) {
    this.journal = new CoreWriteJournal(directory);
    this.domain = this.journal.tokenFor(QA_DOMAIN);
    this.productScopePolicy = productScope;
  }
  run<T>(tool: string, invoke: () => Promise<T>, input?: unknown): Promise<{code: string; result?: T}> {
    return this.runWithContract(tool, invoke, this.synchronousContract, input);
  }
  async runWithContract<T>(tool: string, invoke: () => Promise<T>, contract: typeof this.synchronousContract,
      requestInput?: unknown, scopedPolicy?: ProductScopePolicy): Promise<{code: string; result?: T}> {
    const scopePolicy = scopedPolicy ?? this.productScopePolicy;
    recordAdmission('entered');
    if (this.busy) return { code: 'MCP_BUSY' };
    this.busy = true;
    let dispatchGateDurable = false;
    let recoveryProofDurable = false;
    let authorizationReserved = false;
    let lock: JournalLock | undefined;
    try {
      const requestId=randomUUID();
      // Reject missing/forged/out-of-scope work before creating a Journal lock
      // or first-run state. The reservation is revalidated under the lock.
      if (this.productHistory) {
        if (!scopePolicy || !scopePolicy.hasActiveGrant?.()) return {code:'PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED'};
        let authorized = false;
        try { authorized = scopePolicy.authorize(tool, requestInput); } catch { authorized = false; }
        if (!authorized) return {code:'PRODUCT_SCOPE_DENIED'};
        authorizationReserved = true;
      }
      if (this.productHistory) {
        const firstRunBlocked = tool === 'get_document_info' ? await this.productHistory.prepareFirstRun?.() : undefined;
        if (firstRunBlocked) return {code:firstRunBlocked};
        const blocked = await this.productHistory.check();
        if (blocked) return {code: blocked};
      }
      lock = await this.journal.acquire(this.domain, requestId);
      if (this.productHistory) {
        // Only an explicitly approved initial document read may bootstrap history.
        // Other tools cannot create a first-run record.
        if (tool === 'get_document_info') await this.productHistory.seedIfFirstRun?.(requestId);
        const blocked = await this.productHistory.check(requestId);
        if (blocked) {
          await lock.release();
          lock = undefined;
          return {code: blocked};
        }
      }
      if (this.historicalUnknowns.length > 0 &&
          (tool !== 'get_document_info' || !(await this.historicalRecovery(requestId)))) {
        await lock.release(); lock=undefined;
        return {code:'HISTORICAL_UNKNOWN_BLOCKED'};
      }
      recordAdmission('entered', requestId);
      const prior=await this.journal.read(this.domain);
      // The QA contract needs a receipt-backed terminal or its known no-dispatch seed,
      // even on a clean domain without a historical exception. Other contracts retain
      // their own existing Journal semantics.
      if (!prior || (this.synchronousContract===qaReadContract
          ? !trustedQaReadTerminal(prior)
          : !(this.productHistory?.trustedInitialRecord?.(prior) ||
              ['confirmed_success','confirmed_not_written'].includes(prior.state)))) {
        await lock.release(); lock=undefined;
        return {code:'UNKNOWN_EXECUTION_BLOCKED'};
      }
      if (authorizationReserved && (!scopePolicy?.isReservationCurrent?.() || !scopePolicy.revalidate?.(tool, requestInput))) {
        await lock.release(); lock=undefined;
        return {code:'PRODUCT_SCOPE_DENIED'};
      }
      // An explicit coordinate system prevents auxiliary native coordinate probes.
      const explicitDocumentRead = tool === 'get_document_info' && requestInput !== null &&
        typeof requestInput === 'object' && (requestInput as {coordinate_system?: unknown}).coordinate_system === 'document';
      const readBinding = explicitDocumentRead ? scopePolicy?.readRecoveryBinding?.() : undefined;
      const pendingHead = await this.productHistory?.appendExecution?.(requestId,tool,'dispatch_pending',
        readBinding ? {binding: readBinding} : undefined);
      await this.journal.persist({documentToken:this.domain,executionId:requestId,toolName:tool,state:'unknown_execution_result',
        ...(readBinding && pendingHead ? {productHistoryHead: pendingHead} : {})},'dispatch-gate');
      dispatchGateDurable=true;
      // The disk write above can yield to revoke, shutdown or a file replacement.
      // There must be no asynchronous wait between this check and invocation.
      if (authorizationReserved && (!scopePolicy?.isReservationCurrent?.() || !scopePolicy.revalidate?.(tool, requestInput))) {
        if (readBinding && pendingHead) {
          // This branch has not entered invoke or any native/file operation.
          await this.productHistory?.appendExecution?.(requestId,tool,'admission_blocked',{binding: readBinding});
          await lock.release(); lock=undefined;
        } else {
          await this.productHistory?.appendExecution?.(requestId,tool,'unknown_execution_result');
        }
        return {code:'UNKNOWN_EXECUTION_BLOCKED'};
      }
      const execution=await trackNativeRequest(requestId,invoke);
      if (!receiptsProveSynchronousReturn(requestId,execution.receipts,execution.receipts.length)
        || !contract(tool,execution.value,execution.receipts)) {
        await this.productHistory?.appendExecution?.(requestId,tool,'unknown_execution_result');
        return {code:'UNKNOWN_EXECUTION_BLOCKED',result:execution.value};
      }
      // Append the immutable terminal phase first; its hash is pinned into the
      // current journal terminal so later tail deletion is detectable.
      const evidence = readBinding && pendingHead && execution.receipts.length === 1
        ? {binding: readBinding, receipts: execution.receipts} : undefined;
      const productHistoryHead=await this.productHistory?.appendExecution?.(requestId,tool,'confirmed_success', evidence);
      recoveryProofDurable = !!evidence && !!productHistoryHead;
      const terminal = { documentToken:this.domain, executionId:requestId, toolName:tool,
        state:'confirmed_success' as const, nativeReceipts:execution.receipts,
        ...(this.productHistory ? {productContractVersion: 1,productHistoryHead} : {}) };
      await this.journal.persist(terminal,'terminal');
      await lock.release();lock=undefined;
      return {code:'COMPLETED',result:execution.value};
    } catch {
      // A verified readonly result already has durable proof. If committing
      // its journal terminal failed, an explicit repair can re-check the
      // files. A leftover lock or temporary file still blocks recovery.
      if (recoveryProofDurable && lock) await lock.release().catch(() => {});
      if (dispatchGateDurable) {
        // A missing terminal append is conservatively represented by the
        // durable dispatch_pending entry and remains blocking on next start.
        // If the outcome is observable here, append an UNKNOWN classification.
        // This can never relabel an earlier history entry.
      }
      return {code:dispatchGateDurable?'UNKNOWN_EXECUTION_BLOCKED':'ADMISSION_BLOCKED'};
    } finally {
      if (authorizationReserved) {
        try { scopePolicy?.release?.(); } catch { /* The durable journal remains authoritative. */ }
      }
      this.busy=false;
    }
  }
}
