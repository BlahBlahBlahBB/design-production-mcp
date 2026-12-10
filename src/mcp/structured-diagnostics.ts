import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  createDiagnostic,
  isJsxExecutionError,
  type StructuredDiagnostic,
} from '../illustrator/core/ie3jp/executor/structured-diagnostics.js';

type UnsafeMcpServer = {
  validateToolInput: (tool: unknown, args: unknown, toolName: string) => Promise<unknown>;
  registerTool: (name: string, config: unknown, handler: (...args: unknown[]) => Promise<unknown>) => unknown;
};

export const MAX_DIAGNOSTIC_RESPONSE_LENGTH = 1024;

function diagnosticText(error: string, diagnostic: StructuredDiagnostic): string {
  // JSON is bounded because StructuredDiagnostic contains fixed-size primitive
  // metadata only. Never serialize params, JSX source, or native stderr here.
  const text = JSON.stringify({ error, diagnostic });
  // This should be unreachable with fixed-size fields, but remains a hard
  // boundary if a future caller adds an unconstrained value.
  if (text.length <= MAX_DIAGNOSTIC_RESPONSE_LENGTH) return text;
  return JSON.stringify({
    error: 'Illustrator tool execution failed',
    diagnostic: {
      executionId: diagnostic.executionId,
      errorCategory: diagnostic.errorCategory,
      executionOutcome: diagnostic.executionOutcome,
    },
  });
}

function unexpectedDiagnostic(toolName: string, elapsedMs: number): StructuredDiagnostic {
  return createDiagnostic({
    toolName,
    // A handler can fail in tool logic, coordinate resolution, or a future
    // adapter. The dispatch boundary has no evidence that it was transport.
    executionStage: 'unknown',
    elapsedMs,
    timeoutMs: null,
    errorCategory: 'unknown_execution_result',
    nativeErrorNumber: null,
    nativeErrorLine: null,
    resultFilePresent: false,
    executionOutcome: 'unknown_execution_result',
  });
}

/**
 * Wrap only the MCP dispatch boundaries. It does not alter a successful tool
 * result and it intentionally does not introduce retry or mutation state.
 */
export function installStructuredDiagnostics(server: McpServer): void {
  const unsafe = server as unknown as UnsafeMcpServer;
  const validateToolInput = unsafe.validateToolInput.bind(server);
  unsafe.validateToolInput = async (tool, args, toolName) => {
    const startedAt = Date.now();
    try {
      return await validateToolInput(tool, args, toolName);
    } catch {
      const diagnostic = createDiagnostic({
        toolName,
        executionStage: 'schema_validation',
        elapsedMs: Date.now() - startedAt,
        timeoutMs: null,
        errorCategory: 'schema_validation',
        nativeErrorNumber: null,
        nativeErrorLine: null,
        resultFilePresent: false,
        executionOutcome: 'not_dispatched',
      });
      throw new McpError(ErrorCode.InvalidParams, diagnosticText('Schema validation failed', diagnostic));
    }
  };

  const registerTool = unsafe.registerTool.bind(server);
  unsafe.registerTool = (toolName, config, handler) => registerTool(
    toolName,
    config,
    async (...args: unknown[]) => {
      const startedAt = Date.now();
      try {
        return await handler(...args);
      } catch (error) {
        const diagnostic = isJsxExecutionError(error)
          ? { ...error.diagnostic, toolName, elapsedMs: Math.max(error.diagnostic.elapsedMs, Date.now() - startedAt) }
          : unexpectedDiagnostic(toolName, Date.now() - startedAt);
        return {
          content: [{ type: 'text' as const, text: diagnosticText('Illustrator tool execution failed', diagnostic) }],
          isError: true,
        };
      }
    },
  );
}
