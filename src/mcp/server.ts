import type { CallToolResult, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { coordinateCall, isRecord } from "../executor/execution-coordinator.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LocalIllustratorBridge } from "../executor/local-illustrator-bridge.js";
import {
  documentTargetMeta, documentTargetTools, documentWriteTargetSchema, withDocumentBinding,
} from "../illustrator/core/ie3jp/tools/document-identity.js";
import { isBatchBoundsInput } from "../illustrator/core/ie3jp/tools/geometry.js";
import { registerAlexanderTools } from "../illustrator/core/alexander-tools.js";
import { registerCreoldTools } from "../illustrator/core/creold-tools.js";
import { registerAllTools as registerIe3jpCoreTools } from "../illustrator/core/ie3jp/tools/registry.js";
import { registerDpmProductionTools } from "./dpm-production-tools.js";
import { ManagedSessionRegistry } from "../production/session/managed-sessions.js";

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
): McpServer {
  const server = new McpServer({ name: "design-production-mcp", version: "0.3.1" });
  const seen = new Set<RequestId>();
  let lastSettled: { executionId: string; outcome: string } | undefined;
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: Parameters<typeof register>[1], handler: (...args: unknown[]) => Promise<CallToolResult>) =>
    register(name, config, async (...args: unknown[]) => {
      const context = args[args.length - 1] as { requestId: RequestId; signal: AbortSignal; _meta?: Record<string, unknown> };
      if (seen.has(context.requestId) || seen.size >= 8192) {
        return { isError: true, content: [{ type: "text", text: "DPM_REQUEST_NOT_DISPATCHED: Request ID already consumed or session exhausted. Inspect the original outcome before issuing another write." }] };
      }
      seen.add(context.requestId);
      const input = args.length > 1 ? args[0] : undefined;
      const argumentTarget = isRecord(input) ? input.document_target : undefined;
      const metadataTarget = context._meta?.[documentTargetMeta];
      const invoke = () => coordinateCall(name, input, context.signal, () => handler(...args),
        (executionId, outcome) => { lastSettled = { executionId, outcome }; });
      let result;
      if (argumentTarget === undefined && metadataTarget === undefined) {
        result = await invoke();
      } else {
        if (!(documentTargetTools as readonly string[]).includes(name) && !(name === "get_document_structure" && isBatchBoundsInput(input))) {
          return targetRejected("DPM_DOCUMENT_BINDING_UNSUPPORTED", "This tool has no audited document target constraint.");
        }
        if (argumentTarget !== undefined && metadataTarget !== undefined) {
          return targetRejected("DPM_DOCUMENT_BINDING_INVALID", "Supply document_target or dpm.documentTarget metadata once.");
        }
        const parsed = documentWriteTargetSchema.safeParse(argumentTarget ?? metadataTarget);
        if (!parsed.success) return targetRejected("DPM_DOCUMENT_BINDING_INVALID", "Use a current token or an exact absolute path from list_documents.");
        result = await withDocumentBinding(parsed.data, invoke);
      }
      return name === "illustrator_status" && lastSettled
        ? { ...result, _meta: { ...result._meta, "dpm.lastReconciled": lastSettled } } : result;
    })) as McpServer["registerTool"];
  registerIe3jpCoreTools(server);
  registerAlexanderTools(server);
  registerCreoldTools(server);
  registerDpmProductionTools(server, production);
  return server;
}
