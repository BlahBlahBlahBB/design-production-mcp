import { basename } from 'node:path';
import { LocalIllustratorBridge } from '../executor/local-illustrator-bridge.js';
import type { IllustratorBridge } from '../executor/bridge.js';
import { CoreWriteGuard } from '../production/core-write/guard.js';
import { ManagedQaWorkCopyIdentityResolver } from '../production/core-write/document-identity.js';
import { classifyTrustedWriteResult } from '../production/core-write/trusted-result-classifier.js';
import { ManagedSessionRegistry } from '../production/session/managed-sessions.js';
import { createDesignProductionMcpServer } from './server.js';
import { TrackedAdmission } from './tracked-admission.js';
import { ProductHistory } from './product-history.js';
import { withProductDocument } from './product-document.js';
import { runProductExport } from './product-export.js';
import type { ProductOperatorScope } from './product-operator-scope.js';
import type { ProductAuthorizationRegistry } from './product-authorization.js';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstText(value: unknown): Record<string, unknown> | undefined {
  if (!record(value) || value.isError || !Array.isArray(value.content)) return;
  const first = value.content[0];
  if (first?.type !== 'text' || typeof first.text !== 'string') return;
  const payload: unknown = JSON.parse(first.text);
  if (record(payload) && !payload.error) return payload;
}

interface Binding { workPath: string; nonce: string; sessionId: string }

class ProductIdentity extends ManagedQaWorkCopyIdentityResolver {
  private pending?: Binding;
  active?: Binding;

  override async bindManagedQaSession(sessionId: string, workPath: string, bridge: IllustratorBridge) {
    const identity = await super.bindManagedQaSession(sessionId, workPath, bridge);
    if (identity) this.pending = { ...identity, workPath, sessionId };
    return identity;
  }

  verifyCopy(result: unknown, scope: ProductOperatorScope): boolean {
    const payload = firstText(result);
    const copy = payload?.value;
    if (!this.pending || payload?.ok !== true || payload.contextState !== 'READY' || !record(copy) ||
        copy.sessionId !== this.pending.sessionId || copy.workPath !== scope.workPath ||
        this.pending.workPath !== scope.workPath || copy.masterPath !== scope.masterPath || !record(copy.verification)) return false;
    const v = copy.verification;
    return v.masterPath === scope.masterPath && v.workPath === scope.workPath &&
      typeof v.masterSha256Before === 'string' && /^[0-9a-f]{64}$/.test(v.masterSha256Before) &&
      v.masterSha256Before === v.masterSha256After && v.masterSha256Before === v.workCopySha256;
  }

  completeCopy(): void { this.active = this.pending; this.pending = undefined; }

  override async resolve(tool: string, input: unknown): Promise<string | null> {
    if (tool === 'modify_object' || tool === 'export' || tool === 'export_pdf') {
      // This lookup is process-local. The original script also checks the
      // live Illustrator Document reference in the very invocation that acts.
      return this.active ? super.resolve('dpm_internal_write', {workPath:this.active.workPath}) : null;
    }
    return super.resolve(tool, input);
  }
}

function trustedResult(tool: string, input: Record<string, unknown>, result: unknown,
    scope: ProductOperatorScope, identity: ProductIdentity): boolean {
  if (tool === 'create_work_copy') return identity.verifyCopy(result, scope);
  if (tool === 'modify_object') return classifyTrustedWriteResult(tool, input, result) === 'confirmed_success';
  const info = firstText(result);
  if (tool === 'get_document_info') {
    return info?.filePath === scope.masterPath && info.fileName === basename(scope.masterPath) &&
      typeof info.artboardCount === 'number' && Number.isSafeInteger(info.artboardCount) && info.artboardCount > 0 &&
      Array.isArray(info.artboards) && info.artboards.length === info.artboardCount;
  }
  if (tool === 'dpm_save_work_copy') {
    return info?.ok === true && info.contextState === 'READY' && record(info.value) &&
      info.value.path === scope.workPath && info.value.saved === true;
  }
  if (tool !== 'export' && tool !== 'export_pdf') return false;
  if (!record(result) || !record(result.structuredContent)) return false;
  const output = result.structuredContent.productExport;
  return info?.success === true && info.output_path === input.output_path && record(output) && output.path === input.output_path &&
    output.format === (tool === 'export' ? 'png' : 'pdf') && typeof output.sha256 === 'string' && /^[0-9a-f]{64}$/.test(output.sha256) &&
    typeof output.bytes === 'number' && Number.isSafeInteger(output.bytes) && output.bytes > 0;
}

/** One listener owns the global queue. Each SDK session gets its own native
 * Document grant and managed registry; disconnect/restart discards them. */
export interface ProductSessionBinding { sessionId?: string }

export function productSessionFactory(authorizations: ProductAuthorizationRegistry, stateRoot?: string) {
  const history = new ProductHistory(() => authorizations.firstRunApprovedActive(), stateRoot);
  const admission = new TrackedAdmission(history.journal.directory, [], undefined, undefined, history);
  const createSession = (binding: ProductSessionBinding) => {
    const scopePolicy = authorizations.policy(() => binding.sessionId);
    const identity = new ProductIdentity();
    let edited = false;
    let saved = false;
    let finished = false;
    const coreWriteGuard = new CoreWriteGuard({enabled:true, managedProductMode:true, journal:history.journal, identityResolver:identity});
    const registry = new ManagedSessionRegistry(new LocalIllustratorBridge());
    return createDesignProductionMcpServer(registry, {coreWriteGuard, toolAdmission: {
      async run(tool, invoke, input) {
        if (!scopePolicy.hasActiveGrant()) return {code:'PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED'};
        if (!record(input)) return {code:'PRODUCT_SCOPE_DENIED'};
        if (finished) return {code:'PRODUCT_WORK_COPY_BINDING_EXPIRED'};
        const isExport = tool === 'export' || tool === 'export_pdf';
        const isWorkTool = isExport || tool === 'modify_object' || tool === 'dpm_save_work_copy';
        if (isWorkTool && !identity.active) return {code:'PRODUCT_WORK_COPY_BINDING_REQUIRED'};
        if (tool === 'dpm_save_work_copy' && (!edited || input.sessionId !== identity.active?.sessionId))
          return {code:'PRODUCT_WORK_COPY_BINDING_REQUIRED'};
        if (isExport && edited && !saved) return {code:'PRODUCT_WORK_COPY_SAVE_REQUIRED'};
        if (!isWorkTool && tool !== 'get_document_info' && tool !== 'create_work_copy') return {code:'PRODUCT_SCOPE_DENIED'};

        let reservedScope: ProductOperatorScope | undefined;
        const run = () => {
          reservedScope = scopePolicy.scopeForReservation();
          const scope = reservedScope;
          if (!scope) throw new Error('PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED');
          if (tool === 'create_work_copy') return invoke();
          if (tool === 'get_document_info') return withProductDocument({workPath:scope.masterPath}, () => invoke());
          const doc = identity.active!;
          if (tool === 'dpm_save_work_copy') return withProductDocument(doc, () => invoke());
          if (tool === 'modify_object') {
            if (typeof input.uuid !== 'string') throw new Error('PRODUCT_OBJECT_IDENTITY_REQUIRED');
            return withProductDocument({...doc, objectUuid:input.uuid}, () => invoke());
          }
          const exportTool = tool as 'export' | 'export_pdf';
          return withProductDocument(doc, () => runProductExport(exportTool, input, invoke));
        };
        const outcome = await admission.runWithContract(tool, run, (_name, value) => {
          const scope = reservedScope;
          if (!scope || !trustedResult(tool, input, value, scope, identity)) return false;
          if (tool === 'create_work_copy' || tool === 'dpm_save_work_copy') scope.bindVerifiedCopy();
          return true;
        }, input, scopePolicy);
        if (outcome.code === 'COMPLETED') {
          if (tool === 'create_work_copy') identity.completeCopy();
          if (tool === 'modify_object') edited = true;
          if (tool === 'dpm_save_work_copy') saved = true;
          // The original PDF handler uses saveAs, ending this Document binding.
          if (tool === 'export_pdf') { finished = true; scopePolicy.finish?.(); }
        }
        return outcome;
      }
    }});
  };
  return Object.assign(createSession, {
    inspectReadRecovery: () => history.inspectReadRecovery(),
    recoverRead: (executionId: string, head: string) => history.recoverRead(executionId, head),
  });
}
