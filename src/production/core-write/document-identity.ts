import { createHash, randomUUID } from 'node:crypto';
import { canonicalizeDocumentPath } from '../mutation/context.js';
import type { DocumentIdentityResolver } from './guard.js';
import type { IllustratorBridge } from '../../executor/bridge.js';

const QA_ENGINE_BINDINGS_KEY = '__dpmManagedQaBindingsV1';

export interface ManagedQaJsxIdentity { nonce: string; }
interface ManagedQaGrant { documentIdentity: string; nonce: string; workPath: string; bridge: IllustratorBridge; }

/**
 * Deliberately separate concepts. `osFileId` is an observation, not a durable
 * document identity: Illustrator saves may replace an inode. R2-A therefore
 * never auto-migrates a journal record after an observation changes.
 */
export interface SavedDocumentObservation {
  canonicalPath: string;
  osFileId: string | null;
  contentFingerprint?: string | null;
}

export interface DocumentIdentity {
  documentId: string;
  pathToken: string;
  fileToken: string | null;
  saveGeneration: number;
  durable: boolean;
}

export type IdentityObservationResult = 'same_saved_generation' | 'file_identity_changed' | 'path_changed';

function token(value: string): string { return createHash('sha256').update(value).digest('hex'); }

export function establishSavedDocumentIdentity(observation: SavedDocumentObservation): DocumentIdentity {
  if (!observation.osFileId) throw new Error('CORE_WRITE_GUARD_OS_FILE_ID_UNAVAILABLE');
  return { documentId: randomUUID(), pathToken: token(observation.canonicalPath), fileToken: token(observation.osFileId), saveGeneration: 1, durable: true };
}

export function compareSavedObservation(identity: DocumentIdentity, observation: SavedDocumentObservation): IdentityObservationResult {
  if (!identity.durable || identity.pathToken !== token(observation.canonicalPath)) return 'path_changed';
  return identity.fileToken === (observation.osFileId ? token(observation.osFileId) : null) ? 'same_saved_generation' : 'file_identity_changed';
}

/** Save As always begins a separate candidate identity; no automatic linking. */
export function saveAsCandidate(observation: SavedDocumentObservation): DocumentIdentity { return establishSavedDocumentIdentity(observation); }

/** Unsaved documents are deliberately not recoverable across an app/MCP restart. */
export function establishUnsavedDocumentIdentity(illustratorSessionId: string): DocumentIdentity {
  return { documentId: randomUUID(), pathToken: token(illustratorSessionId), fileToken: null, saveGeneration: 0, durable: false };
}

/**
 * The only R2-B3 resolver permitted for QA writes. It is established after
 * DPM's own filesystem-copy plus active-document authorization. The mapping
 * is process-local by design: paths, inode observations, and content bytes
 * cannot safely reconstruct a logical document after an MCP restart.
 */
export class ManagedQaWorkCopyIdentityResolver implements DocumentIdentityResolver {
  private readonly identities = new Map<string, string>();
  private readonly sessionGrants = new Map<string, ManagedQaGrant>();

  registerManagedWorkCopy(workPath: string): string {
    const path = canonicalizeDocumentPath(workPath);
    const existing = this.identities.get(path);
    if (existing) return existing;
    const identity = `managed-qa:${randomUUID()}`;
    this.identities.set(path, identity);
    return identity;
  }

  /** A host that observes an Illustrator restart must invalidate all grants. */
  invalidateForIllustratorEnvironmentChange(): void {
    this.identities.clear();
    this.sessionGrants.clear();
  }

  /**
   * Called after DPM has already opened and authorized the exact work copy.
   * The bridge writes a process-local nonce plus the live Document reference
   * into the shared default ExtendScript engine. No path-only grant is made.
   */
  async bindManagedQaSession(sessionId: string, workPath: string, bridge: IllustratorBridge): Promise<ManagedQaJsxIdentity | null> {
    const documentIdentity = this.registerManagedWorkCopy(workPath);
    const nonce = randomUUID();
    const expectedPath = canonicalizeDocumentPath(workPath);
    const result = await bridge.execute<{ ok?: boolean; nonce?: string }>(qaBindJsx(nonce, expectedPath));
    if (!result.ok || result.value?.ok !== true || result.value.nonce !== nonce) return null;
    this.sessionGrants.set(sessionId, { documentIdentity, nonce, workPath: expectedPath, bridge });
    return { nonce };
  }

  /** Re-check engine state and the exact active Document reference before every Core dispatch. */
  async managedQaJsxIdentity(sessionId: string): Promise<ManagedQaJsxIdentity | null> {
    const grant = this.sessionGrants.get(sessionId);
    if (!grant) return null;
    const result = await grant.bridge.execute<{ ok?: boolean; nonce?: string }>(qaVerifyJsx(grant.nonce, grant.workPath));
    if (!result.ok || result.value?.ok !== true || result.value.nonce !== grant.nonce) return null;
    return { nonce: grant.nonce };
  }

  async resolve(toolName: string, input: unknown): Promise<string | null> {
    // Direct Core documents, normal saved files, Save As targets, and unsaved
    // documents have no restart-safe proof in this phase. Do not infer one
    // from path, inode, name, or changing content.
    if (toolName === 'generate_template_variants' && isRecord(input) && typeof input.managed_qa_session_id === 'string') {
      const grant = this.sessionGrants.get(input.managed_qa_session_id);
      return grant && await this.managedQaJsxIdentity(input.managed_qa_session_id) ? grant.documentIdentity : null;
    }
    if (toolName !== 'dpm_internal_write' || !isRecord(input) || typeof input.workPath !== 'string') return null;
    try {
      const path = canonicalizeDocumentPath(input.workPath);
      // A fresh work-copy destination is filesystem-exclusive and has no
      // active document yet. This is a setup resource scope only; it is never
      // used to identify a document after creation.
      if (input.operation === 'create-work-copy') return `managed-qa-setup:${token(path)}`;
      return this.identities.get(path) ?? null;
    }
    catch { return null; }
  }
}

function qaBindJsx(nonce: string, expectedPath: string): string {
  return `
    var __qaExpectedPath = ${JSON.stringify(expectedPath)};
    if (app.documents.length === 0) throw new Error('QA_BIND_NO_DOCUMENT');
    var __qaDoc = app.activeDocument;
    var __qaActualPath = null;
    try { __qaActualPath = __qaDoc.fullName.fsName.replace(/\\\\/g, '/'); } catch (_) {}
    if (__qaActualPath !== __qaExpectedPath) throw new Error('QA_BIND_ACTIVE_DOCUMENT_MISMATCH');
    var __qaBindings = $.global.${QA_ENGINE_BINDINGS_KEY} || {};
    __qaBindings[${JSON.stringify(nonce)}] = { nonce:${JSON.stringify(nonce)}, document:__qaDoc, path:__qaExpectedPath };
    $.global.${QA_ENGINE_BINDINGS_KEY} = __qaBindings;
    return { ok:true, nonce:${JSON.stringify(nonce)} };
  `;
}

function qaVerifyJsx(nonce: string, expectedPath: string): string {
  return `
    var __qaBindings = $.global.${QA_ENGINE_BINDINGS_KEY};
    var __qaBinding = __qaBindings && __qaBindings[${JSON.stringify(nonce)}];
    if (!__qaBinding || __qaBinding.nonce !== ${JSON.stringify(nonce)} || !__qaBinding.document) throw new Error('QA_BIND_ENGINE_STATE_MISSING');
    var __qaActualPath = null;
    try { __qaActualPath = __qaBinding.document.fullName.fsName.replace(/\\\\/g, '/'); } catch (_) {}
    if (__qaActualPath !== ${JSON.stringify(expectedPath)} || app.activeDocument !== __qaBinding.document) throw new Error('QA_BIND_TARGET_ASSERTION_FAILED');
    return { ok:true, nonce:${JSON.stringify(nonce)} };
  `;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
