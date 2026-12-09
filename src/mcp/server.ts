import type { CallToolResult, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { coordinateCall } from "../executor/execution-coordinator.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LocalIllustratorBridge } from "../executor/local-illustrator-bridge.js";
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
export function createDesignProductionMcpServer(
  production = new ManagedSessionRegistry(new LocalIllustratorBridge()),
): McpServer {
  const server = new McpServer({ name: "design-production-mcp", version: "0.3.1" });
  const seen = new Set<RequestId>();
  let lastSettled: { executionId: string; outcome: string } | undefined;
  const register = server.registerTool.bind(server);
  server.registerTool = ((name: string, config: Parameters<typeof register>[1], handler: (...args: unknown[]) => Promise<CallToolResult>) =>
    register(name, config, async (...args: unknown[]) => {
      const context = args[args.length - 1] as { requestId: RequestId; signal: AbortSignal };
      if (seen.has(context.requestId) || seen.size >= 8192) {
        return { isError: true, content: [{ type: "text", text: "DPM_REQUEST_NOT_DISPATCHED: Request ID already consumed or session exhausted. Inspect the original outcome before issuing another write." }] };
      }
      seen.add(context.requestId);
      const result = await coordinateCall(name, args.length > 1 ? args[0] : undefined, context.signal, () => handler(...args),
        (executionId, outcome) => { lastSettled = { executionId, outcome }; });
      return name === "illustrator_status" && lastSettled
        ? { ...result, _meta: { ...result._meta, "dpm.lastReconciled": lastSettled } } : result;
    })) as McpServer["registerTool"];
  registerIe3jpCoreTools(server);
  registerAlexanderTools(server);
  registerCreoldTools(server);
  registerDpmProductionTools(server, production);
  return server;
}
