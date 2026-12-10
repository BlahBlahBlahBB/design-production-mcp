import { constants, lstatSync, realpathSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { receiptsProveSynchronousReturn, type NativeReceipt } from '../executor/native-receipts.js';
import { CoreWriteJournal } from '../production/core-write/journal.js';
import { QA_DOMAIN } from './qa-recovery.js';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const ledgerGenesis = createHash('sha256').update('DPM_PRODUCT_EXECUTIONS_GENESIS_V1').digest('hex');
const digest = /^[0-9a-f]{64}$/;
type Result = 'confirmed_success' | 'confirmed_not_written';
export interface ProductReadEvidence {
  readonly binding: string;
  readonly receipts?: readonly NativeReceipt[];
}
interface LedgerTip {
  id: string;
  tool: string;
  state: string;
  hash: string;
  previousHash: string;
  evidence?: ProductReadEvidence;
}
export interface ProductRecoveryCandidate {
  executionId: string;
  head: string;
  result: Result;
}
function validateReadEvidence(tool: string, state: string, id: string, evidence: ProductReadEvidence): boolean {
  if (tool !== 'get_document_info' || !evidence || typeof evidence.binding !== 'string' || !digest.test(evidence.binding)) return false;
  if (state === 'confirmed_success') {
    const receipts = evidence.receipts;
    return Array.isArray(receipts) && receipts.every(r => r && uuid.test(r.dispatchId))
      && receiptsProveSynchronousReturn(id, receipts, 1);
  }
  return (state === 'dispatch_pending' || state === 'admission_blocked') && evidence.receipts === undefined;
}

const completedTools = new Set(['get_document_info', 'create_work_copy', 'modify_object', 'dpm_save_work_copy', 'export', 'export_pdf']);

async function privateDirectory(path: string): Promise<boolean> {
  const status = await lstat(path);
  return status.isDirectory() && status.uid === process.getuid?.() && (status.mode & 0o077) === 0
    && await realpath(path) === path;
}

async function privateRecord(path: string): Promise<Record<string, unknown>> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const status = await file.stat();
    if (!status.isFile() || status.uid !== process.getuid?.() || (status.mode & 0o077) || status.size > 65536)
      throw new Error('UNVERIFIED_HISTORY');
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}

function trustedProductTerminal(record: Record<string, unknown>, domain: string): boolean {
  const receipts = record.nativeReceipts as NativeReceipt[] | undefined;
  return record.version === 1 && record.documentToken === domain && record.productContractVersion === 1
    && typeof record.productHistoryHead === 'string' && /^[a-f0-9]{64}$/.test(record.productHistoryHead)
    && typeof record.executionId === 'string' && uuid.test(record.executionId)
    && typeof record.toolName === 'string' && completedTools.has(record.toolName)
    && record.state === 'confirmed_success' && typeof record.updatedAt === 'string' && Number.isFinite(Date.parse(record.updatedAt))
    && Array.isArray(receipts) && receipts.every(r => r && uuid.test(r.dispatchId))
    && receiptsProveSynchronousReturn(record.executionId, receipts, receipts.length);
}

/** Explicit isolated roots must live under an existing canonical private parent.
 * A fresh root may be absent so first-run semantics remain identical. */
function isolatedStateRoot(root: string): string {
  if (!isAbsolute(root) || normalize(root) !== root || dirname(root) === root)
    throw new Error('PRODUCT_INVALID_STATE_ROOT');
  const parent = dirname(root);
  const assertPrivate = (path: string) => {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0 || realpathSync(path) !== path)
      throw new Error('PRODUCT_INVALID_STATE_ROOT');
  };
  assertPrivate(parent);
  try { assertPrivate(root); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return root;
}

/** Default product state uses the OS account database. Only trusted
 * composition code can provide an explicit isolated root. */
export class ProductHistory {
  private readonly root: string;
  readonly journal: CoreWriteJournal;
  private readonly domain: string;
  private freshlyCreatedRoot = false;
  private readonly seedExecutionId = 'dpm-product-first-run-initial';
  private readonly seedTool = 'dpm-product-no-dispatch-genesis';
  private get seedName() { return 'genesis-' + this.domain + '.json'; }
  private get executionDirectory() { return join(this.journal.directory, 'product-executions'); }
  constructor(private readonly firstRunApproved: boolean | (() => boolean) = false, stateRoot?: string) {
    this.root = stateRoot === undefined
      ? join(userInfo().homedir, 'Library/Application Support/com.dpm.desktop.delivery02')
      : isolatedStateRoot(stateRoot);
    this.journal = new CoreWriteJournal(join(this.root, 'global-admission'));
    this.domain = this.journal.tokenFor(QA_DOMAIN);
  }

  private isFirstRunApproved(): boolean {
    return typeof this.firstRunApproved === 'function' ? this.firstRunApproved() : this.firstRunApproved;
  }

  /** Create a private location only for an explicitly attested first install.
   * A pre-existing empty directory is NEVER treated as a clean installation. */
  async prepareFirstRun(): Promise<string | undefined> {
    if (!this.isFirstRunApproved() || this.freshlyCreatedRoot) return;
    try {
      await lstat(this.root);
      return; // Existing history is checked by check(), not bootstrapped.
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return 'PRODUCT_HISTORY_UNVERIFIED';
    }
    try {
      await mkdir(this.root, {mode:0o700});
      this.freshlyCreatedRoot = true;
      await mkdir(this.journal.directory, {mode:0o700});
      if (!await privateDirectory(this.root) || !await privateDirectory(this.journal.directory))
        return 'PRODUCT_HISTORY_UNVERIFIED';
    } catch { return 'PRODUCT_HISTORY_UNVERIFIED'; }
  }

  private isSeed(record: Record<string, unknown>): boolean {
    return record.version === 1 && record.documentToken === this.domain &&
      record.executionId === this.seedExecutionId && record.toolName === this.seedTool &&
      record.state === 'not_dispatched' && record.productContractVersion === 1 &&
      record.nativeReceipts === undefined && typeof record.updatedAt === 'string' &&
      Number.isFinite(Date.parse(record.updatedAt));
  }

  trustedInitialRecord(record: {executionId:string;toolName:string;state:string}): boolean {
    return record.executionId === this.seedExecutionId && record.toolName === this.seedTool &&
      record.state === 'not_dispatched';
  }

  /** Append two immutable phases for each product dispatch. The single domain
   * Journal lock is held by TrackedAdmission for both writes and native work. */
  async appendExecution(executionId:string, toolName:string, state:'dispatch_pending'|'confirmed_success'|'unknown_execution_result'|'admission_blocked', evidence?: ProductReadEvidence):Promise<string> {
    if (!uuid.test(executionId) || !completedTools.has(toolName)) throw new Error('PRODUCT_EXECUTION_RECORD_INVALID');
    const {sequence,head,phases,tip}=await this.readExecutionLedger();
    const prior=phases.get(executionId)??new Set<string>();
    if ((state==='dispatch_pending' && prior.size!==0) ||
        (state!=='dispatch_pending' && (!prior.has('dispatch_pending') || prior.size!==1)))
      throw new Error('PRODUCT_EXECUTION_PHASE_INVALID');
    if (evidence && (!validateReadEvidence(toolName, state, executionId, evidence) ||
        (state !== 'dispatch_pending' && (tip?.id !== executionId || tip.state !== 'dispatch_pending' ||
          tip.evidence?.binding !== evidence.binding))))
      throw new Error('PRODUCT_READ_RECOVERY_PROOF_INVALID');
    const event={version:1,kind:'PRODUCT_EXECUTION',sequence:sequence+1,previousHash:head,executionId,toolName,state,recordedAt:new Date().toISOString(), ...(evidence ? {readEvidence: evidence} : {})};
    const canonical=JSON.stringify(event), sha256=createHash('sha256').update(canonical).digest('hex');
    const envelope=JSON.stringify({event,sha256})+'\n';
    const filename=`${String(sequence+1).padStart(12,'0')}.${executionId}.${state}.json`;
    await this.journal.appendImmutable(this.executionDirectory, filename, envelope);
    return sha256;
  }

  private async readExecutionLedger():Promise<{sequence:number;head:string;phases:Map<string,Set<string>>; tip?: LedgerTip; pending?: LedgerTip}> {
    try { if(!await privateDirectory(this.executionDirectory)) throw new Error('UNVERIFIED_LEDGER_DIRECTORY'); }
    catch(e) { if((e as NodeJS.ErrnoException).code==='ENOENT') return {sequence:0,head:ledgerGenesis,phases:new Map()}; throw e; }
    const names=(await readdir(this.executionDirectory)).sort();
    let head=ledgerGenesis; const phases=new Map<string,Set<string>>();
    let tip: LedgerTip | undefined;
    let pending: LedgerTip | undefined;
    for(let index=0;index<names.length;index++) {
      const m=/^(\d{12})\.([0-9a-f-]{36})\.(dispatch_pending|confirmed_success|unknown_execution_result|admission_blocked)\.json$/.exec(names[index]);
      if(!m || !uuid.test(m[2]) || Number(m[1])!==index+1) throw new Error('PRODUCT_LEDGER_CHAIN_INVALID');
      const envelope=await privateRecord(join(this.executionDirectory,names[index]));
      const event=envelope.event as Record<string,unknown>;
      if(!event || envelope.sha256!==createHash('sha256').update(JSON.stringify(event)).digest('hex') ||
        event.version!==1||event.kind!=='PRODUCT_EXECUTION'||event.sequence!==index+1||event.previousHash!==head||
        event.executionId!==m[2]||event.state!==m[3]||!completedTools.has(String(event.toolName))||
        typeof event.recordedAt!=='string'||!Number.isFinite(Date.parse(event.recordedAt))) throw new Error('PRODUCT_LEDGER_CHAIN_INVALID');
      const prior=phases.get(m[2])??new Set<string>();
      if((m[3]==='dispatch_pending'&&prior.size!==0)||(m[3]!=='dispatch_pending'&&(!prior.has('dispatch_pending')||prior.size!==1)))
        throw new Error('PRODUCT_LEDGER_PHASE_INVALID');
      const evidence = event.readEvidence as ProductReadEvidence | undefined;
      if ((m[3] === 'admission_blocked' && !evidence) || (evidence && (!validateReadEvidence(String(event.toolName), m[3], m[2], evidence) ||
          (m[3] !== 'dispatch_pending' && (tip?.state !== 'dispatch_pending' || tip.id !== m[2] ||
            tip.evidence?.binding !== evidence.binding))))) throw new Error('PRODUCT_READ_RECOVERY_PROOF_INVALID');
      pending = tip?.state === 'dispatch_pending' ? tip : undefined;
      tip = {id: m[2], tool: String(event.toolName), state: m[3], hash: envelope.sha256 as string,
        previousHash: head, evidence};
      prior.add(m[3]); phases.set(m[2],prior); head=tip.hash;
    }
    return {sequence:names.length,head,phases,tip,pending};
  }

  /** Controlled handoff is a separate audit type. This API only validates and
   * records a proposed approval; activation additionally requires a verifier
   * supplied by the native host. No verifier or live approval is issued here. */
  async appendHandoff(record: {oldExecutionId:string; targetDocumentToken:string; evidenceId:string; evidenceKind:string; operatorApprovalId:string; approvedRisk:string; oneUseReadOnly:true}, verifyEvidence: (value:typeof record)=>Promise<boolean>): Promise<void> {
    if (!uuid.test(record.oldExecutionId) || !/^[a-f0-9]{64}$/.test(record.targetDocumentToken) ||
        !uuid.test(record.evidenceId) || !uuid.test(record.operatorApprovalId) ||
        record.evidenceKind !== 'trusted_terminal_quiescence' || record.approvedRisk.length < 16 ||
        record.oneUseReadOnly !== true || !(await verifyEvidence(record))) throw new Error('PRODUCT_HANDOFF_NOT_VERIFIED');
    const audit={version:1,kind:'PRODUCT_INCIDENT_HANDOFF',...record,recordedAt:new Date().toISOString()};
    await this.journal.appendImmutable(join(this.journal.directory,'incident-handoffs'), `${record.oldExecutionId}.${record.operatorApprovalId}.json`, JSON.stringify(audit)+'\n');
  }

  /** Called ONLY with the same domain lock that protects the native dispatch.
   * A crash mid-bootstrap leaves a partial artifact and remains fail-closed. */
  async seedIfFirstRun(heldId:string):Promise<void> {
    if (!this.freshlyCreatedRoot) return;
    if (!this.isFirstRunApproved()) throw new Error('FIRST_RUN_APPROVAL_REQUIRED');
    if (!await privateDirectory(this.root) || !await privateDirectory(this.journal.directory))
      throw new Error('FIRST_RUN_PRIVATE_DIRECTORY_REQUIRED');
    const rootNames = await readdir(this.root);
    if (rootNames.length !== 1 || rootNames[0] !== 'global-admission')
      throw new Error('FIRST_RUN_HISTORICAL_ARTIFACT');
    const names = await readdir(this.journal.directory);
    const lockName='lock-'+this.domain+'.json';
    if (names.length !== 1 || names[0] !== lockName)
      throw new Error('FIRST_RUN_JOURNAL_NOT_EMPTY');
    const lock=await privateRecord(join(this.journal.directory,lockName));
    if (lock.version!==1 || lock.documentToken!==this.domain ||
        lock.executionId!==heldId || lock.pid!==process.pid)
      throw new Error('FIRST_RUN_LOCK_NOT_OWNED');
    // Exact first-run intent: no execution was dispatched. This is not success.
    const path=join(this.journal.directory,this.seedName);
    const file=await open(path, constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
    try {
      await file.writeFile(JSON.stringify({version:1,documentToken:this.domain,
        kind:'PRODUCT_FIRST_RUN_NO_DISPATCH',operatorAcknowledged:true,firstExecutionId:heldId}), 'utf8');
      await file.sync();
    } finally { await file.close(); }
    const dir=await open(this.journal.directory,'r');
    try { await dir.sync(); } finally { await dir.close(); }
    const initialRecord = {documentToken:this.domain,executionId:this.seedExecutionId,
      toolName:this.seedTool,state:'not_dispatched' as const,productContractVersion:1};
    await this.journal.persist(initialRecord,'intent');
    this.freshlyCreatedRoot = false;
  }


  private recoverableRead(record: Record<string, unknown>, ledger: Awaited<ReturnType<ProductHistory['readExecutionLedger']>>): ProductRecoveryCandidate | undefined {
    const {tip, pending} = ledger;
    if (record.version !== 1 || record.documentToken !== this.domain || record.toolName !== 'get_document_info' ||
        !tip?.evidence || !pending?.evidence || tip.id !== record.executionId || pending.id !== tip.id ||
        tip.tool !== record.toolName || pending.tool !== tip.tool || pending.hash !== tip.previousHash ||
        pending.evidence.binding !== tip.evidence.binding) return;
    const result = tip.state === 'confirmed_success' ? 'confirmed_success'
      : tip.state === 'admission_blocked' ? 'confirmed_not_written' : undefined;
    if (!result) return;
    if (record.state === 'unknown_execution_result' && record.productHistoryHead === pending.hash) {
      return {executionId: tip.id, head: tip.hash, result};
    }
    if (record.state === 'confirmed_not_written' && result === record.state &&
        record.productContractVersion === 1 && record.productHistoryHead === tip.hash && record.nativeReceipts === undefined) {
      return {executionId: tip.id, head: tip.hash, result};
    }
  }

  async inspectReadRecovery(): Promise<ProductRecoveryCandidate | null> {
    try {
      const {candidate, blocked} = await this.validateForRecovery();
      return blocked ? null : candidate;
    } catch { return null; }
  }

  private async validateForRecovery(heldId?: string) {
    const record = await privateRecord(join(this.journal.directory, 'record-' + this.domain + '.json'));
    if (record.version !== 1 || record.state !== 'unknown_execution_result')
      throw new Error('PRODUCT_RECOVERY_EVIDENCE_UNAVAILABLE');
    const ledger = await this.readExecutionLedger();
    const candidate = this.recoverableRead(record, ledger);
    if (!candidate) throw new Error('PRODUCT_RECOVERY_EVIDENCE_UNAVAILABLE');
    return {candidate, receipt: ledger.tip?.evidence?.receipts,
      blocked: await this.checkHistory(heldId, candidate)};
  }

  async recoverRead(executionId: string, head: string): Promise<ProductRecoveryCandidate> {
    if (!uuid.test(executionId) || !digest.test(head))
      throw new Error('PRODUCT_RECOVERY_REFERENCE_INVALID');
    const preview = await this.inspectReadRecovery();
    if (!preview || preview.executionId !== executionId || preview.head !== head)
      throw new Error('PRODUCT_RECOVERY_REFERENCE_MISMATCH');
    const id = randomUUID();
    const lock = await this.journal.acquire(this.domain, id);
    let publishing = false;
    try {
      const {candidate, receipt, blocked} = await this.validateForRecovery(id);
      if (blocked || candidate.executionId !== executionId || candidate.head !== head)
        throw new Error('PRODUCT_RECOVERY_REFERENCE_MISMATCH');
      const terminal = {
        documentToken: this.domain, executionId, toolName: 'get_document_info', state: candidate.result,
        productContractVersion: 1, productHistoryHead: head, ...(receipt ? {nativeReceipts: receipt} : {}),
      };
      publishing = true;
      await this.journal.persist(terminal, 'terminal');
      publishing = false;
      return candidate;
    } finally {
      if (!publishing) await lock.release();
    }
  }

  async check(heldId?: string): Promise<string | undefined> {
    return this.checkHistory(heldId);
  }

  private async checkHistory(heldId?: string, repair?: ProductRecoveryCandidate): Promise<string | undefined> {
    try {
      if (!await privateDirectory(this.root)) return 'PRODUCT_HISTORY_UNVERIFIED';
      const rootEntries = await readdir(this.root);
      if (rootEntries.some(name => name.startsWith('qa-read-unknown') || name.startsWith('qa-operator-recovery')))
        return 'HISTORICAL_UNKNOWN_BLOCKED';
      if (!await privateDirectory(this.journal.directory)) return 'PRODUCT_HISTORY_UNVERIFIED';
      const names = await readdir(this.journal.directory);
      const recordName = 'record-' + this.domain + '.json';
      const lockName = 'lock-' + this.domain + '.json';
      if (!names.includes(recordName)) {
        if (!this.freshlyCreatedRoot || names.some(n => n !== lockName) ||
            (heldId && !names.includes(lockName))) return 'PRODUCT_HISTORY_UNVERIFIED';
        // A private root created by this exact server start, prior to dispatch.
        // The lock is verified below and the seed is written under it.
      }
      if (heldId && !names.includes(lockName)) return 'PRODUCT_HISTORY_UNVERIFIED';
      const genesis = names.includes(this.seedName)
        ? await privateRecord(join(this.journal.directory,this.seedName)) : undefined;
      const validGenesis = genesis?.version === 1 && genesis?.documentToken === this.domain &&
        genesis?.kind === 'PRODUCT_FIRST_RUN_NO_DISPATCH' && genesis?.operatorAcknowledged === true &&
        typeof genesis?.firstExecutionId === 'string' && uuid.test(genesis.firstExecutionId);
      let currentProductRecord:Record<string,unknown>|undefined;
      const ledger = await this.readExecutionLedger();
      for (const name of names) {
        if (name === lockName) {
          const lock = await privateRecord(join(this.journal.directory, name));
          if (!heldId || lock.version !== 1 || lock.documentToken !== this.domain ||
              lock.pid !== process.pid || lock.executionId !== heldId) return 'UNKNOWN_EXECUTION_BLOCKED';
        } else if (name === recordName) {
          const record = await privateRecord(join(this.journal.directory, name));
          const candidate = this.recoverableRead(record, ledger);
          const repairMatches = repair && record.state === 'unknown_execution_result' && candidate &&
            repair.executionId === candidate.executionId && repair.head === candidate.head && repair.result === candidate.result;
          const provenNonexecution = record.state === 'confirmed_not_written' && candidate?.result === record.state;
          if (!trustedProductTerminal(record, this.domain) && !(this.isSeed(record) && validGenesis)
              && !repairMatches && !provenNonexecution) return 'UNKNOWN_EXECUTION_BLOCKED';
          if (!repairMatches && record.productContractVersion === 1 && !this.isSeed(record)) currentProductRecord = record;
        } else if (name === this.seedName) {
          if (!validGenesis) return 'UNKNOWN_EXECUTION_BLOCKED';
        } else if (name === 'product-executions') {
          for (const phases of ledger.phases.values()) {
            if (phases.has('unknown_execution_result') ||
                (!phases.has('confirmed_success') && !phases.has('admission_blocked'))) return 'UNKNOWN_EXECUTION_BLOCKED';
          }
        } else {
          // Unfinished writes, stale locks, recovery grants and partial records
          // cannot be ignored just because a different document is now active.
          const token = /^record-([0-9a-f]{64})\.json$/.exec(name)?.[1];
          if (!token) return 'UNKNOWN_EXECUTION_BLOCKED';
          const record = await privateRecord(join(this.journal.directory, name));
          if (record.documentToken !== token ||
              !['confirmed_success', 'confirmed_not_written'].includes(String(record.state)) ||
              !(await this.journal.read(token))) return 'UNKNOWN_EXECUTION_BLOCKED';
        }
      }
      if(currentProductRecord) {
        if(currentProductRecord.productHistoryHead!==ledger.head) return 'UNKNOWN_EXECUTION_BLOCKED';
        const tip=[...ledger.phases.entries()].at(-1);
        if(!tip || tip[0]!==currentProductRecord.executionId || !tip[1].has(currentProductRecord.state === 'confirmed_not_written' ? 'admission_blocked' : 'confirmed_success')) return 'UNKNOWN_EXECUTION_BLOCKED';
      }
      return undefined;
    } catch { return 'PRODUCT_HISTORY_UNVERIFIED'; }
  }
}
