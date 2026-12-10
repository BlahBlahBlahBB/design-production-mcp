import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAdmission } from './ingress-diagnostics.js';

type RegisterSurface = { registerTool: (name:string, config:unknown, handler:(...args:unknown[])=>Promise<unknown>)=>unknown };
export interface ToolAdmission {
  run(name: string, invoke: (replacement?: unknown) => Promise<unknown>, input?: unknown): Promise<{code: string; result?: unknown}>;
}
/** Installed before the existing tool registration; schemas and business callbacks stay unchanged. */
export function installTrackedAdmission(server:McpServer, admission:ToolAdmission):void {
  const surface=server as unknown as RegisterSurface;
  const register=surface.registerTool.bind(server);
  surface.registerTool=(name,config,handler)=>register(name,config,async (...args:unknown[])=>{
    const outcome=await admission.run(name, (replacement) => handler(...(replacement === undefined ? args : [replacement, ...args.slice(1)])), args[0]);
    recordAdmission('result', undefined, outcome.code);
    if(outcome.code==='COMPLETED') return outcome.result;
    if (outcome.result && typeof outcome.result === 'object') {
      // Preserve Core PARTIAL/UNKNOWN evidence; admission may only add its own refusal.
      const original = outcome.result as Record<string, unknown>;
      return { ...original, isError: true, _meta: {
        ...(original._meta && typeof original._meta === 'object' ? original._meta : {}),
        'dpm.productAdmission': outcome.code,
      } };
    }
    return {isError:true,content:[{type:'text',text:outcome.code}],structuredContent:{code:outcome.code}};
  });
}
