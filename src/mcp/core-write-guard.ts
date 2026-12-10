import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type CoreWriteGuard } from '../production/core-write/guard.js';
import { assertCoreToolManifest, CORE_TOOL_MANIFEST } from '../production/core-write/manifest.js';

type UnsafeMcpServer = {
  registerTool: (name: string, config: unknown, handler: (...args: unknown[]) => Promise<unknown>) => unknown;
};

/**
 * This is the one registration boundary shared by IE3JP, Alexander, Creold,
 * and DPM. A future registered tool cannot bypass the manifest because server
 * construction compares the complete observed surface before returning.
 */
export function installCoreWriteGuard(server: McpServer, guard?: CoreWriteGuard): () => void {
  const unsafe = server as unknown as UnsafeMcpServer;
  const registerTool = unsafe.registerTool.bind(server);
  const registered = new Set<string>();
  unsafe.registerTool = (toolName, config, handler) => {
    if (!CORE_TOOL_MANIFEST[toolName]) throw new Error(`CORE_WRITE_GUARD_UNCLASSIFIED_TOOL:${toolName}`);
    registered.add(toolName);
    return registerTool(toolName, config, async (...args: unknown[]) => {
      // DPM session writes enter the same guard inside ManagedSessionRegistry.
      // Wrapping this public tool a second time would self-block at the durable
      // dispatch gate; server.ts injects the same guard into that registry.
      if (!guard || toolName === 'dpm_save_work_copy' || toolName === 'create_work_copy') return handler(...args);
      return guard.run({ toolName, input: args[0], invoke: () => handler(...args) });
    });
  };
  return () => assertCoreToolManifest(registered);
}
