import { createHash } from 'node:crypto';
import { productOperatorScope, type ProductOperatorScope } from './product-operator-scope.js';

export interface ProductGrantEnvelope {
  readonly generation: number;
  readonly sessionId: string;
  readonly grantId: string;
  readonly revision: number;
  readonly scope: unknown;
}

interface GrantRecord {
  readonly grantId: string;
  readonly revision: number;
  readonly scope: ProductOperatorScope;
  readonly usedTools: Set<string>;
  revoked: boolean;
  inFlight: number;
  waiters: Array<() => void>;
}

interface SessionRecord {
  clientName: string;
  grant?: GrantRecord;
}

/** Process-local authority. It is populated only by the inherited Desktop pipe. */
export class ProductAuthorizationRegistry {
  private closed = false;
  private readonly grantIds = new Set<string>();
  private readonly sessions = new Map<string, SessionRecord>();
  private activeGrant?: { sessionId: string; record: GrantRecord };
  private taskEndedHandler?: (event: { sessionId: string; grantId: string; revision: number }) => void;

  constructor(readonly generation: number) {
    if (!Number.isSafeInteger(generation) || generation < 1) throw new Error('PRODUCT_CONTROL_GENERATION_INVALID');
  }

  setTaskEndedHandler(handler: (event: { sessionId: string; grantId: string; revision: number }) => void): void {
    this.taskEndedHandler = handler;
  }

  sessionOpened(sessionId: string, clientName: string): void {
    if (this.closed) return;
    if (!sessionId || sessionId.length > 128 || this.sessions.has(sessionId)) throw new Error('PRODUCT_SESSION_ID_INVALID');
    this.sessions.set(sessionId, { clientName: clientName.slice(0, 96) });
  }

  sessionClosed(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.revokeNow(session);
    this.sessions.delete(sessionId);
  }

  grant(envelope: ProductGrantEnvelope): { grantId: string; revision: number } {
    if (this.closed) throw new Error('PRODUCT_CONTROL_CLOSED');
    if (envelope.generation !== this.generation) throw new Error('PRODUCT_CONTROL_GENERATION_MISMATCH');
    const session = this.sessions.get(envelope.sessionId);
    if (!session) throw new Error('PRODUCT_SESSION_NOT_ACTIVE');
    if (this.activeGrant) throw new Error('PRODUCT_TASK_ALREADY_ACTIVE');
    if (session.grant) throw new Error('PRODUCT_SESSION_GRANT_ALREADY_USED');
    if (!Number.isSafeInteger(envelope.revision) || envelope.revision !== 1 ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(envelope.grantId)) throw new Error('PRODUCT_GRANT_REVISION_INVALID');
    if (this.grantIds.has(envelope.grantId)) throw new Error('PRODUCT_GRANT_ALREADY_USED');
    const scope = productOperatorScope(envelope.scope);
    this.grantIds.add(envelope.grantId);
    const record: GrantRecord = { grantId: envelope.grantId, revision: envelope.revision,
      scope, usedTools: new Set(), revoked: false, inFlight: 0, waiters: [] };
    session.grant = record;
    this.activeGrant = { sessionId: envelope.sessionId, record };
    return { grantId: record.grantId, revision: record.revision };
  }

  async revoke(sessionId: string, grantId: string, revision: number): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session?.grant || session.grant.grantId !== grantId || session.grant.revision !== revision) {
      throw new Error('PRODUCT_GRANT_NOT_ACTIVE');
    }
    const record = session.grant;
    this.revokeNow(session);
    if (record.inFlight > 0) await new Promise<void>(resolve => record.waiters.push(resolve));
  }

  async close(): Promise<void> {
    this.closed = true;
    const draining = this.activeGrant?.record;
    for (const session of this.sessions.values()) this.revokeNow(session);
    this.sessions.clear();
    if (draining && draining.inFlight > 0) await new Promise<void>(resolve => draining.waiters.push(resolve));
  }

  sessionView(): Array<{ sessionId: string; clientName: string; authorized: boolean; grantId?: string; revision?: number }> {
    return [...this.sessions].map(([sessionId, session]) => ({ sessionId, clientName: session.clientName,
      authorized: !!session.grant && !session.grant.revoked,
      ...(session.grant ? { grantId: session.grant.grantId, revision: session.grant.revision } : {}) }));
  }

  firstRunApprovedActive(): boolean {
    const grant = this.activeGrant?.record;
    return !!grant && !grant.revoked && grant.scope.firstRunApproved;
  }

  policy(sessionId: () => string | undefined) {
    const registry = this;
    const reservations: GrantRecord[] = [];
    const activeRecord = (): GrantRecord | undefined => {
      const id = sessionId();
      const session = id ? registry.sessions.get(id) : undefined;
      const grant = session?.grant;
      return id && grant && !grant.revoked && registry.activeGrant?.sessionId === id &&
        registry.activeGrant.record === grant ? grant : undefined;
    };
    return {
      hasActiveGrant(): boolean { return !!activeRecord(); },
      authorize(tool: string, input: unknown): boolean {
        const grant = activeRecord();
        if (!grant) return false;
        if (grant.usedTools.has(tool)) return false;
        let allowed = false;
        try { allowed = grant.scope.authorize(tool, input); } catch { allowed = false; }
        if (!allowed) return false;
        // This synchronous reservation is the grant/revoke linearization point.
        grant.inFlight++;
        grant.usedTools.add(tool);
        reservations.push(grant);
        return true;
      },
      isReservationCurrent(): boolean {
        const reserved = reservations[0];
        return !!reserved && !reserved.revoked && activeRecord() === reserved;
      },
      revalidate(tool: string, input: unknown): boolean {
        const reserved = reservations[0];
        if (!reserved || reserved.revoked || activeRecord() !== reserved) return false;
        try { return reserved.scope.authorize(tool, input); } catch { return false; }
      },
      release(): void {
        const grant = reservations.shift();
        if (!grant || grant.inFlight < 1) return;
        grant.inFlight--;
        if (grant.inFlight === 0) registry.completeRevocation(grant);
      },
      readRecoveryBinding(): string | undefined {
        const grant = activeRecord();
        if (!grant || reservations[0] !== grant) return;
        return createHash('sha256').update(JSON.stringify([
          registry.generation, sessionId(), grant.grantId, grant.revision, grant.scope.recoveryIdentity,
        ])).digest('hex');
      },
      scopeForReservation(): ProductOperatorScope | undefined { return reservations[0]?.scope; },
      firstRunApproved(): boolean { return reservations.some(grant => grant.scope.firstRunApproved && !grant.revoked); },
      finish(): void {
        const id = sessionId();
        const session = id ? registry.sessions.get(id) : undefined;
        const grant = session?.grant;
        if (id && session && grant && !grant.revoked) {
          registry.revokeNow(session);
          registry.taskEndedHandler?.({ sessionId: id, grantId: grant.grantId, revision: grant.revision });
        }
      },
    };
  }

  private revokeNow(session: SessionRecord): void {
    const grant = session.grant;
    if (!grant || grant.revoked) return;
    grant.revoked = true;
    if (grant.inFlight === 0) this.completeRevocation(grant);
  }

  private completeRevocation(grant: GrantRecord): void {
    if (grant.revoked && this.activeGrant?.record === grant) this.activeGrant = undefined;
    for (const resolve of grant.waiters.splice(0)) resolve();
  }
}
