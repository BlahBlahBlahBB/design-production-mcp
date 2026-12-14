import { CallToolRequestSchema, type CallToolResult, type RequestId } from "@modelcontextprotocol/sdk/types.js";
import { coordinateCall, isRecord } from "../executor/execution-coordinator.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LocalIllustratorBridge } from "../executor/local-illustrator-bridge.js";
import {
  documentTargetMeta, documentTargetTools, documentWriteTargetSchema, productionWriteBindingTools, withDocumentBinding,
} from "../illustrator/core/ie3jp/tools/document-identity.js";
import { isBatchBoundsInput } from "../illustrator/core/ie3jp/tools/geometry.js";
import { registerAlexanderTools } from "../illustrator/core/alexander-tools.js";
import { registerCreoldTools } from "../illustrator/core/creold-tools.js";
import { registerAllTools as registerIe3jpCoreTools } from "../illustrator/core/ie3jp/tools/registry.js";
import { registerDpmProductionTools } from "./dpm-production-tools.js";
import { ManagedSessionRegistry } from "../production/session/managed-sessions.js";

import { installStructuredDiagnostics } from './structured-diagnostics.js';
import { installCoreWriteGuard } from './core-write-guard.js';
import type { CoreWriteGuard } from '../production/core-write/guard.js';
import { installTrackedAdmission, type ToolAdmission } from './install-tracked-admission.js';
export interface DesignProductionMcpServerOptions { coreWriteGuard?: CoreWriteGuard; toolAdmission?: ToolAdmission; }

/**
 * The normal Illustrator surface is IE3JP's direct current-document MCP.
 * DPM's work-copy policy is registered separately and applies only to
 * production workflows.
 */
function targetRejected(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `${code}: ${message}` }] };
}

export function createDesignProductionMcpServer(
  production = new ManagedSessionRegistry(new LocalIllustratorBridge()),
  options: DesignProductionMcpServerOptions = {},
): McpServer {
  const server = new McpServer({ name: "design-production-mcp", version: "0.6.0" });
  const seen = new Set<RequestId>();
  // The SDK strips arguments outside a tool's published schema. Preserve the
  // safety arguments before that step so an unsupported tool never ignores them.
  const rawArguments = new WeakMap<AbortSignal, { target: unknown; objectReferences: unknown }>();
  const setRequestHandler = server.server.setRequestHandler.bind(server.server);
  server.server.setRequestHandler = (schema, handler) => {
    if (!Object.is(schema, CallToolRequestSchema)) return setRequestHandler(schema, handler);
    const callHandler = handler as Parameters<typeof setRequestHandler<typeof CallToolRequestSchema>>[1];
    setRequestHandler(CallToolRequestSchema, (request, context) => {
      const target = request.params.arguments?.document_target;
      const objectReferences = request.params.arguments?.object_references;
      if (target !== undefined || objectReferences !== undefined) rawArguments.set(context.signal, { target, objectReferences });
      return callHandler(request, context);
    });
  };
  let lastSettled: { executionId: string; outcome: string } | undefined;
  if (options.coreWriteGuard || options.toolAdmission) installStructuredDiagnostics(server);
  // Enforce product authorization/admission before the execution coordinator
  // reads or reserves durable UNKNOWN state or attaches reconciliation metadata.
  if (options.toolAdmission) installTrackedAdmission(server, options.toolAdmission);
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: Parameters<typeof register>[1], handler: (...args: unknown[]) => Promise<CallToolResult>) =>
    register(name, config, async (...args: unknown[]) => {
      const context = args[args.length - 1] as { requestId: RequestId; signal: AbortSignal; _meta?: Record<string, unknown> };
      if (seen.has(context.requestId) || seen.size >= 8192) {
        return { isError: true, content: [{ type: "text", text: "DPM_REQUEST_NOT_DISPATCHED: Request ID already consumed or session exhausted. Inspect the original outcome before issuing another write." }] };
      }
      seen.add(context.requestId);
      const input = args.length > 1 ? args[0] : undefined;
      const raw = rawArguments.get(context.signal);
      const argumentTarget = raw?.target;
      const metadataTarget = context._meta?.[documentTargetMeta];
      if (context._meta?.['dpm.objectReferences'] !== undefined) {
        return targetRejected('DPM_OBJECT_REFERENCE_ARGUMENT_REQUIRED', 'Supply references via the object_references tool argument.');
      }
      if (raw?.objectReferences !== undefined) {
        const explicitWrite = name === 'modify_object' || name === 'modify_objects' || name === 'set_appearance'
          || (name === 'set_typography' && isRecord(input) && input.all_stories !== true && Array.isArray(input.uuids));
        if (!explicitWrite || (argumentTarget === undefined && metadataTarget === undefined)) {
          return targetRejected('DPM_OBJECT_REFERENCE_BINDING_UNSUPPORTED', 'Object references require a supported explicit UUID mode and document target.');
        }
      }
      const invoke = () => coordinateCall(name, input, context.signal, () => handler(...args),
        (executionId, outcome) => { lastSettled = { executionId, outcome }; });
      let result;
      if (argumentTarget === undefined && metadataTarget === undefined) {
        result = await invoke();
      } else {
        const productionWrite = (productionWriteBindingTools as readonly string[]).includes(name)
          || (name === "find_objects" && isRecord(input) && input.set_properties !== undefined);
        if (!productionWrite && !(documentTargetTools as readonly string[]).includes(name)
          && !(name === "get_document_structure" && isBatchBoundsInput(input))) {
          return targetRejected("DPM_DOCUMENT_BINDING_UNSUPPORTED", "This tool has no audited document target constraint.");
        }
        if (argumentTarget !== undefined && metadataTarget !== undefined) {
          return targetRejected("DPM_DOCUMENT_BINDING_INVALID", "Supply document_target or dpm.documentTarget metadata once.");
        }
        const parsed = documentWriteTargetSchema.safeParse(argumentTarget ?? metadataTarget);
        if (!parsed.success) return targetRejected("DPM_DOCUMENT_BINDING_INVALID", "Use a current token or an exact absolute path from list_documents.");
        result = await withDocumentBinding(parsed.data, invoke, productionWrite);
      }
      return name === "illustrator_status" && lastSettled
        ? { ...result, _meta: { ...result._meta, "dpm.lastReconciled": lastSettled } } : result;
    })) as McpServer["registerTool"];
  if (options.coreWriteGuard) production.setCoreWriteGuard(options.coreWriteGuard);
  const assertManifest = installCoreWriteGuard(server, options.coreWriteGuard);
  registerIe3jpCoreTools(server);
  registerAlexanderTools(server);
  registerCreoldTools(server);
  registerDpmProductionTools(server, production);
  assertManifest();
  server.server.setRequestHandler = setRequestHandler;
  return server;
}
