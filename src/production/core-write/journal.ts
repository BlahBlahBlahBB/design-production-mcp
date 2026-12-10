import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, unlink, link } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type CoreWriteState = 'not_dispatched' | 'confirmed_success' | 'confirmed_not_written' | 'known_partial_write' | 'unknown_execution_result';

export interface CoreWriteJournalRecord {
  version: 1;
  documentToken: string;
  executionId: string;
  toolName: string;
  state: CoreWriteState;
  updatedAt: string;
  /** Product ledger tip pinned by the current mutable admission record. */
  productHistoryHead?: string;
}

export class CoreWriteJournalError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CoreWriteJournalError'; }
}

export type JournalFaultPhase =
  | 'lock-file-sync' | 'lock-directory-sync'
  | 'intent-file-sync' | 'intent-directory-sync'
  | 'dispatch-gate-file-sync' | 'dispatch-gate-directory-sync'
  | 'terminal-file-sync' | 'terminal-directory-sync'
  | 'recovery-file-sync' | 'recovery-directory-sync'
  | 'recovery-lock-file-sync' | 'recovery-lock-directory-sync'
  | 'unlock-directory-sync' | 'append-file-sync' | 'append-link' | 'append-directory-sync' | 'append-parent-directory-sync';

export interface CoreWriteJournalOptions {
  /** Test-only fault injector. Production callers never receive raw data. */
  fault?: (phase: JournalFaultPhase) => void | Promise<void>;
  /** Test seam; production uses a non-destructive local PID liveness probe. */
  ownerIsAlive?: (pid: number) => boolean | null;
}

export type JournalLockStatus = 'absent' | 'held' | 'stale' | 'unverifiable';

export interface ManualRecoveryAuthorization {
  /** Opaque operator approval reference; never a path or document content. */
  approvalId: string;
  /** The operator has externally stopped/replaced the old Illustrator environment. */
  oldIllustratorExecutionConfirmedStopped: true;
}

export interface ManualRecoveryAudit {
  version: 1;
  documentToken: string;
  releasedExecutionId: string;
  approvalHash: string;
  releasedAt: string;
}

interface JournalLockRecord {
  version: 1;
  documentToken: string;
  executionId: string;
  ownerId: string;
  pid: number;
}

export class JournalLock {
  private released = false;
  constructor(private readonly path: string, private readonly syncDirectory: () => Promise<void>) {}
  async release(): Promise<void> {
    if (this.released) return;
    await unlink(this.path);
    await this.syncDirectory();
    this.released = true;
  }
}

/**
 * File records are intentionally metadata-only. The token is a one-way hash
 * of an opaque caller identity; paths, document text, parameters and JSX are
 * never written into the journal.
 */
export class CoreWriteJournal {
  constructor(readonly directory: string, private readonly options: CoreWriteJournalOptions = {}) {}

  tokenFor(documentIdentity: string): string {
    return createHash('sha256').update(documentIdentity).digest('hex');
  }

  async acquire(documentToken: string, executionId: string): Promise<JournalLock> {
    await mkdir(this.directory, { recursive: true });
    const path = this.lockPath(documentToken);
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, documentToken, executionId, ownerId: randomUUID(), pid: process.pid } satisfies JournalLockRecord));
        await handle.sync();
        await this.phase('lock-file-sync');
      } finally { await handle.close(); }
      await this.syncDirectory('lock-directory-sync');
      return new JournalLock(path, () => this.syncDirectory('unlock-directory-sync'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        const status = await this.lockStatus(documentToken);
        if (status === 'held') throw new CoreWriteJournalError('CORE_WRITE_GUARD_LOCK_HELD');
        if (status === 'stale') throw new CoreWriteJournalError('CORE_WRITE_GUARD_STALE_LOCK');
        throw new CoreWriteJournalError('CORE_WRITE_GUARD_LOCK_UNVERIFIABLE');
      }
      throw new CoreWriteJournalError('CORE_WRITE_GUARD_LOCK_UNAVAILABLE');
    }
  }

  /**
   * This never removes a lock. It distinguishes a dead owner from a live or
   * unverifiable owner so a later manual recovery can make an informed choice.
   */
  async lockStatus(documentToken: string): Promise<JournalLockStatus> {
    try {
      const raw = await readFile(this.lockPath(documentToken), 'utf8');
      const value = JSON.parse(raw) as Partial<JournalLockRecord>;
      if (value.version !== 1 || value.documentToken !== documentToken || typeof value.executionId !== 'string' || typeof value.ownerId !== 'string' || !Number.isInteger(value.pid) || value.pid! <= 0) return 'unverifiable';
      const alive = this.options.ownerIsAlive ? this.options.ownerIsAlive(value.pid!) : processIsAlive(value.pid!);
      return alive === true ? 'held' : alive === false ? 'stale' : 'unverifiable';
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unverifiable';
    }
  }

  async read(documentToken: string): Promise<CoreWriteJournalRecord | null> {
    try {
      const raw = await readFile(this.recordPath(documentToken), 'utf8');
      const value = JSON.parse(raw) as Partial<CoreWriteJournalRecord>;
      if (value.version !== 1 || value.documentToken !== documentToken || typeof value.executionId !== 'string' || typeof value.toolName !== 'string' || !isState(value.state) || typeof value.updatedAt !== 'string' ||
        (value.productHistoryHead !== undefined && (typeof value.productHistoryHead !== 'string' || !/^[a-f0-9]{64}$/.test(value.productHistoryHead)))) {
        throw new CoreWriteJournalError('CORE_WRITE_GUARD_JOURNAL_INVALID');
      }
      return value as CoreWriteJournalRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      if (error instanceof CoreWriteJournalError) throw error;
      throw new CoreWriteJournalError('CORE_WRITE_GUARD_JOURNAL_UNREADABLE');
    }
  }

  async persist(record: Omit<CoreWriteJournalRecord, 'version' | 'updatedAt'>, phase: 'intent' | 'dispatch-gate' | 'terminal'): Promise<CoreWriteJournalRecord> {
    const complete: CoreWriteJournalRecord = { ...record, version: 1, updatedAt: new Date().toISOString() };
    await this.atomicWrite(this.recordPath(record.documentToken), JSON.stringify(complete), phase);
    return complete;
  }

  /** Publish a bounded immutable record under the caller's domain lock.
   * O_EXCL on the final hard link prevents replacement; file and directory
   * fsync make the append durable. A leftover .pending is intentionally
   * evidence of an interrupted append and must be treated as unresolved. */
  async appendImmutable(directory: string, name: string, contents: string): Promise<void> {
    if (!/^[a-zA-Z0-9._-]{1,180}$/.test(name) || name.endsWith('.pending') || Buffer.byteLength(contents, 'utf8') > 65536)
      throw new CoreWriteJournalError('CORE_WRITE_JOURNAL_APPEND_INVALID');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // Persist the directory entry when this is the first product-ledger append.
    const parent = await open(dirname(directory), 'r');
    try { await parent.sync(); await this.phase('append-parent-directory-sync'); } finally { await parent.close(); }
    const target = join(directory, name);
    const pending = join(directory, `${name}.${randomUUID()}.pending`);
    const file = await open(pending, 'wx', 0o600);
    try { await file.writeFile(contents, 'utf8'); await file.sync(); await this.phase('append-file-sync'); } finally { await file.close(); }
    try {
      // link is an atomic no-replace publish on the same filesystem.
      await link(pending, target);
      await this.phase('append-link');
      await unlink(pending);
      const dir = await open(directory, 'r'); try { await dir.sync(); await this.phase('append-directory-sync'); } finally { await dir.close(); }
    } catch (error) {
      // Keep an unresolved pending artifact if publication or durability is
      // ambiguous. It is deliberately never cleaned up automatically.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        // EEXIST proves this call did not publish; its private temp can be
        // removed without touching the already-published immutable record.
        await unlink(pending).catch(() => undefined);
        throw new CoreWriteJournalError('CORE_WRITE_JOURNAL_APPEND_EXISTS');
      }
      throw new CoreWriteJournalError('CORE_WRITE_JOURNAL_APPEND_UNCERTAIN');
    }
  }

  /**
   * Explicitly releases only a stale lock for an uncertain execution. The
   * persisted state remains unknown; the separate audit permits a subsequent
   * guarded write only after an operator has confirmed that the old
   * Illustrator execution environment is no longer able to continue.
   */
  async authorizeStaleUnknownRecovery(documentToken: string, authorization: ManualRecoveryAuthorization): Promise<ManualRecoveryAudit> {
    if (!validAuthorization(authorization)) throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_AUTHORIZATION_INVALID');
    const recoveryLock = await this.acquireRecoveryLock(documentToken);
    try {
      if (await this.lockStatus(documentToken) !== 'stale') throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_LOCK_NOT_STALE');
      const record = await this.read(documentToken);
      if (!record || !isUncertain(record.state)) throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_STATE_NOT_UNCERTAIN');
      const audit: ManualRecoveryAudit = {
        version: 1,
        documentToken,
        releasedExecutionId: record.executionId,
        approvalHash: createHash('sha256').update(authorization.approvalId).digest('hex'),
        releasedAt: new Date().toISOString(),
      };
      await this.atomicWrite(this.recoveryPath(documentToken), JSON.stringify(audit), 'recovery');
      // This is intentionally after the durable audit and only after stale
      // ownership was rechecked while holding the independent recovery lock.
      await unlink(this.lockPath(documentToken));
      await this.syncDirectory('recovery-directory-sync');
      return audit;
    } finally {
      await recoveryLock.release();
    }
  }

  async manualRecoveryFor(documentToken: string, executionId: string): Promise<ManualRecoveryAudit | null> {
    try {
      const raw = await readFile(this.recoveryPath(documentToken), 'utf8');
      const value = JSON.parse(raw) as Partial<ManualRecoveryAudit>;
      if (value.version !== 1 || value.documentToken !== documentToken
        || typeof value.approvalHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.approvalHash)
        || typeof value.releasedAt !== 'string') throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_AUDIT_INVALID');
      if (value.releasedExecutionId !== executionId) return null;
      return value as ManualRecoveryAudit;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      if (error instanceof CoreWriteJournalError) throw error;
      throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_AUDIT_UNREADABLE');
    }
  }

  /**
   * Bound storage without ever deleting unknown or partial evidence. This is
   * best-effort housekeeping after a terminal state is already durable; a
   * cleanup failure cannot change the caller's mutation outcome.
   */
  async pruneConfirmedTerminals(maximum = 128): Promise<void> {
    if (!Number.isInteger(maximum) || maximum < 1 || maximum > 1024) throw new CoreWriteJournalError('CORE_WRITE_GUARD_JOURNAL_PRUNE_LIMIT_INVALID');
    let names: string[];
    try { names = await readdir(this.directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new CoreWriteJournalError('CORE_WRITE_GUARD_JOURNAL_UNREADABLE');
    }
    const confirmed: Array<{ token: string; updatedAt: string }> = [];
    for (const name of names) {
      const matched = /^record-([a-f0-9]{64})\.json$/.exec(name);
      if (!matched) continue;
      try {
        const value = JSON.parse(await readFile(join(this.directory, name), 'utf8')) as Partial<CoreWriteJournalRecord>;
        if (value.version === 1 && value.documentToken === matched[1] && typeof value.updatedAt === 'string'
          && (value.state === 'confirmed_success' || value.state === 'confirmed_not_written')) {
          confirmed.push({ token: matched[1], updatedAt: value.updatedAt });
        }
      } catch {
        // A damaged record is safety evidence, not cleanup material.
      }
    }
    confirmed.sort((first, second) => first.updatedAt.localeCompare(second.updatedAt));
    const excess = confirmed.slice(0, Math.max(0, confirmed.length - maximum));
    if (excess.length === 0) return;
    for (const record of excess) {
      await rm(this.recordPath(record.token), { force: true });
      await rm(this.recoveryPath(record.token), { force: true });
    }
    await this.syncDirectory();
  }

  // Test cleanup only; no production recovery path calls this.
  async removeForTest(documentToken: string): Promise<void> {
    await rm(this.recordPath(documentToken), { force: true });
    await rm(this.lockPath(documentToken), { force: true });
    await rm(this.recoveryPath(documentToken), { force: true });
    await rm(this.recoveryLockPath(documentToken), { force: true });
  }

  private recordPath(token: string): string { return join(this.directory, `record-${token}.json`); }
  private lockPath(token: string): string { return join(this.directory, `lock-${token}.json`); }
  private recoveryPath(token: string): string { return join(this.directory, `recovery-${token}.json`); }
  private recoveryLockPath(token: string): string { return join(this.directory, `recovery-lock-${token}.json`); }

  private async acquireRecoveryLock(documentToken: string): Promise<JournalLock> {
    await mkdir(this.directory, { recursive: true });
    const path = this.recoveryLockPath(documentToken);
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ version: 1, documentToken, executionId: randomUUID(), ownerId: randomUUID(), pid: process.pid } satisfies JournalLockRecord));
        await handle.sync();
        await this.phase('recovery-lock-file-sync');
      } finally { await handle.close(); }
      await this.syncDirectory('recovery-lock-directory-sync');
      return new JournalLock(path, () => this.syncDirectory('unlock-directory-sync'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_IN_PROGRESS');
      throw new CoreWriteJournalError('CORE_WRITE_GUARD_RECOVERY_LOCK_UNAVAILABLE');
    }
  }

  private async atomicWrite(path: string, contents: string, phase: 'intent' | 'dispatch-gate' | 'terminal' | 'recovery'): Promise<void> {
    if (Buffer.byteLength(contents, 'utf8') > 4096) throw new CoreWriteJournalError('CORE_WRITE_GUARD_JOURNAL_CAPACITY_EXCEEDED');
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
      await this.phase(`${phase}-file-sync` as JournalFaultPhase);
    } finally { await handle.close(); }
    await rename(temporary, path);
    await this.syncDirectory(`${phase}-directory-sync` as JournalFaultPhase);
  }

  private async syncDirectory(phase?: JournalFaultPhase): Promise<void> {
    const handle = await open(this.directory, 'r');
    try { await handle.sync(); if (phase) await this.phase(phase); } finally { await handle.close(); }
  }
  private async phase(phase: JournalFaultPhase): Promise<void> { await this.options.fault?.(phase); }
}

function isState(value: unknown): value is CoreWriteState {
  return value === 'not_dispatched' || value === 'confirmed_success' || value === 'confirmed_not_written' || value === 'known_partial_write' || value === 'unknown_execution_result';
}

function isUncertain(state: CoreWriteState): boolean {
  return state === 'unknown_execution_result' || state === 'known_partial_write';
}

function validAuthorization(value: ManualRecoveryAuthorization): boolean {
  return value.oldIllustratorExecutionConfirmedStopped === true
    && typeof value.approvalId === 'string' && value.approvalId.length >= 16 && value.approvalId.length <= 256;
}

function processIsAlive(pid: number): boolean | null {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    // EPERM and unexpected platform errors cannot prove an owner is gone.
    return null;
  }
}
