import { createServer, type Server } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { join } from "node:path";
import { ProductAuthorizationRegistry, type ProductGrantEnvelope } from './product-authorization.js';
import type { ProductRecoveryCandidate } from './product-history.js';
import { productSessionFactory } from './product-runtime.js';
export { productOperatorScope } from './product-operator-scope.js';
import { TrackedAdmission } from "./tracked-admission.js";
import { qaReadContract } from "./qa-read-contract.js";
import { qaRecoveryValid } from "./qa-recovery.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { initializeRuntime, drainRuntime } from "./runtime-lifecycle.js";
import { ManagedSessionRegistry } from "../production/session/managed-sessions.js";
import { LocalIllustratorBridge } from "../executor/local-illustrator-bridge.js";
export { initializeRuntime, drainRuntime } from "./runtime-lifecycle.js";
import { createDesignProductionMcpServer } from "./server.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { runIngress, recordHttpResult } from './ingress-diagnostics.js';

const LOOPBACK_HOST = "127.0.0.1";
const MCP_PATH = "/mcp";
const MINIMUM_ACCESS_TOKEN_BYTES = 32;

export interface HttpMcpServerOptions {
  host?: string;
  port?: number;
  /** Programmatic identity injection for the Desktop host and isolated tests. */
  accessToken?: string;
}

export interface RunningHttpMcpServer {
  host: string;
  port: number;
  url: string;
  close(): Promise<void>;
  applyProductControl?(message: ProductHostControlMessage): Promise<{ grantId?: string; revision?: number; candidate?: ProductRecoveryCandidate | null }>;
}

export type ProductHostControlMessage =
  | ({ readonly type: 'grant' } & ProductGrantEnvelope)
  | { readonly type: 'recovery_inspect'; readonly generation: number }
  | { readonly type: 'recovery_apply'; readonly generation: number; readonly executionId: string; readonly head: string }
  | { readonly type: 'revoke'; readonly generation: number; readonly sessionId: string; readonly grantId: string; readonly revision: number };
export type ProductControlEvent =
  | { readonly type: 'session_opened'; readonly sessionId: string; readonly clientName: string }
  | { readonly type: 'session_closed'; readonly sessionId: string }
  | { readonly type: 'task_ended'; readonly sessionId: string; readonly grantId: string; readonly revision: number };

interface McpSession {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
}

function configuredAccessToken(configured?: string): Buffer {
  const token = configured ?? process.env.DPM_MCP_ACCESS_TOKEN;
  if (!token) {
    throw new Error("DPM MCP HTTP access token must be configured.");
  }
  const encoded = Buffer.from(token, "utf8");
  if (encoded.byteLength < MINIMUM_ACCESS_TOKEN_BYTES) {
    throw new Error(`DPM MCP HTTP access token must contain at least ${MINIMUM_ACCESS_TOKEN_BYTES} UTF-8 bytes.`);
  }
  return encoded;
}

function isAuthorized(request: import("node:http").IncomingMessage, expectedToken: Buffer): boolean {
  const authorization = request.headers.authorization;
  if (Array.isArray(authorization) || !authorization?.startsWith("Bearer ")) return false;
  const suppliedToken = Buffer.from(authorization.slice("Bearer ".length), "utf8");
  return suppliedToken.byteLength === expectedToken.byteLength
    && timingSafeEqual(suppliedToken, expectedToken);
}

function hasAllowedLocalHeaders(request: import("node:http").IncomingMessage, port: number): boolean {
  const host = request.headers.host;
  if (!host) return false;
  let hostUrl: URL;
  try {
    hostUrl = new URL(`http://${host}`);
  } catch {
    return false;
  }
  if (hostUrl.hostname !== LOOPBACK_HOST || hostUrl.port !== String(port)) {
    return false;
  }

  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).origin === `http://${LOOPBACK_HOST}:${port}`;
  } catch {
    return false;
  }
}

function unauthorized(response: import("node:http").ServerResponse): void {
  response.writeHead(401, { "www-authenticate": "Bearer" }).end();
}

function resolvedPort(port: number | undefined): number {
  const candidate = port ?? Number(process.env.DPM_MCP_HTTP_PORT ?? 3000);
  if (!Number.isInteger(candidate) || candidate < 0 || candidate > 65_535) {
    throw new Error("DPM MCP HTTP port must be an integer from 0 through 65535.");
  }
  return candidate;
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

export const MAX_HTTP_BODY_BYTES = 64 * 1024 * 1024;
class HttpBodyTooLarge extends Error {}
async function readJsonBody(request: import("node:http").IncomingMessage): Promise<unknown> {
  if (Number(request.headers['content-length']) > MAX_HTTP_BODY_BYTES) throw new HttpBodyTooLarge();
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    received += bytes.length;
    if (received > MAX_HTTP_BODY_BYTES) throw new HttpBodyTooLarge();
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks, received).toString("utf8"));
}

function isInitializeRequest(body: unknown): boolean {
  return !Array.isArray(body)
    && typeof body === "object"
    && body !== null
    && (body as { method?: unknown }).method === "initialize";
}

function containsToolsCallRequest(body: unknown): boolean {
  if (Array.isArray(body)) return body.some(containsToolsCallRequest);
  return typeof body === 'object' && body !== null
    && (body as { method?: unknown }).method === 'tools/call';
}

function containsDisallowedToolsCall(body: unknown, allowedTools: ReadonlySet<string>): boolean {
  if (Array.isArray(body)) return body.some((item) => containsDisallowedToolsCall(item, allowedTools));
  if (typeof body !== 'object' || body === null || (body as { method?: unknown }).method !== 'tools/call') return false;
  const params = (body as { params?: unknown }).params;
  const name = typeof params === 'object' && params !== null ? (params as { name?: unknown }).name : undefined;
  return typeof name !== 'string' || !allowedTools.has(name);
}

function disabledExecution(response: import('node:http').ServerResponse, body: unknown, sessionId: string | undefined): void {
  // JSON-RPC batch is refused as a whole when it contains tools/call. Returning
  // the policy code at the HTTP boundary prevents the SDK from dispatching any
  // sibling request in that batch (including one that precedes the call).
  if (Array.isArray(body)) {
    response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ code: 'MCP_EXECUTION_DISABLED' }));
    return;
  }
  response.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  });
  response.end(JSON.stringify({
    jsonrpc: '2.0',
    id: (body as { id?: unknown } | null)?.id ?? null,
    result: {
      content: [{ type: 'text', text: 'MCP_EXECUTION_DISABLED' }],
      structuredContent: { code: 'MCP_EXECUTION_DISABLED' },
      isError: true,
    },
  }));
}

/**
 * Starts the local authenticated MCP endpoint. The Desktop host owns the token
 * and supplies it through DPM_MCP_ACCESS_TOKEN; this transport never persists it.
 */
export async function startHttpMcpServer(options: HttpMcpServerOptions = {}): Promise<RunningHttpMcpServer> {
  const applicationSupport = join(homedir(), "Library/Application Support");
  const directory = join(applicationSupport, "com.dpm.desktop.delivery02");
  const marker = join(directory, "qa-read-unknown");
  const audit = join(directory, "qa-operator-recovery.json");
  const admission = new TrackedAdmission(join(directory, "global-admission"), [marker], qaReadContract, heldId => qaRecoveryValid(marker, audit, heldId));
  const production = new ManagedSessionRegistry(new LocalIllustratorBridge());
  return startHttpMcpServerInternal(options, () => createDesignProductionMcpServer(production, {toolAdmission: admission}),
    new Set(['get_document_info']));
}

export interface ProductHttpMcpServerOptions extends HttpMcpServerOptions {
  /** Trusted programmatic injection for isolated QA. Never read from HTTP or env. */
  stateRoot?: string;
  /** Per-child generation supplied by the trusted Desktop controller. */
  generation?: number;
  /** Private inherited control-channel events; never populated from MCP input. */
  onControlEvent?: (event: ProductControlEvent) => void;
}

/** Authenticate the connection at HTTP ingress and enforce the host's plan
 * inside every SDK session. One listener owns one admission and history. */
export async function startProductHttpMcpServer(options: ProductHttpMcpServerOptions = {},
    authorizations: ProductAuthorizationRegistry): Promise<RunningHttpMcpServer> {
  if (!authorizations) throw new Error('PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED');
  if (!(authorizations instanceof ProductAuthorizationRegistry)) throw new Error('PRODUCT_INVALID_OR_EXPIRED_OPERATOR_SCOPE');
  if (options.generation !== undefined && options.generation !== authorizations.generation)
    throw new Error('PRODUCT_CONTROL_GENERATION_MISMATCH');
  authorizations.setTaskEndedHandler(event => options.onControlEvent?.({ type: 'task_ended', ...event }));
  const factory = productSessionFactory(authorizations, options.stateRoot);
  const running = await startHttpMcpServerInternal(options, binding => factory(binding ?? {}), undefined,
    (sessionId, clientName) => {
      authorizations.sessionOpened(sessionId, clientName);
      options.onControlEvent?.({ type: 'session_opened', sessionId, clientName });
    }, sessionId => {
      authorizations.sessionClosed(sessionId);
      options.onControlEvent?.({ type: 'session_closed', sessionId });
    });
  return { ...running, async applyProductControl(message) {
    if (message.generation !== authorizations.generation) throw new Error('PRODUCT_CONTROL_GENERATION_MISMATCH');
    if (message.type === 'recovery_inspect') return {candidate: await factory.inspectReadRecovery()};
    if (message.type === 'recovery_apply') return {candidate: await factory.recoverRead(message.executionId, message.head)};
    if (message.type === 'grant') return authorizations.grant(message);
    if (message.type === 'revoke') {
      await authorizations.revoke(message.sessionId, message.grantId, message.revision);
      return { grantId: message.grantId, revision: message.revision };
    }
    throw new Error('PRODUCT_CONTROL_MESSAGE_INVALID');
  }};
}

async function startHttpMcpServerInternal(options: HttpMcpServerOptions, createSdkServer: (binding?: { sessionId?: string }) => McpServer,
    qaAllowedTools?: ReadonlySet<string>,
    onSessionOpened?: (sessionId: string, clientName: string) => void,
    onSessionClosed?: (sessionId: string) => void): Promise<RunningHttpMcpServer> {
  if (options.host !== undefined && options.host !== LOOPBACK_HOST) {
    throw new Error(`DPM MCP HTTP server only permits ${LOOPBACK_HOST}.`);
  }
  const accessToken = configuredAccessToken(options.accessToken);
  await initializeRuntime();

  const sessions = new Map<string, McpSession>();
  const sessionTransports = new Set<McpSession>();

  const createSession = async (clientName: string): Promise<McpSession> => {
    const binding: { sessionId?: string } = {};
    const server = createSdkServer(binding);
    let transport: StreamableHTTPServerTransport;
    let entry: McpSession;
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (sessionId): void => {
        binding.sessionId = sessionId;
        sessions.set(sessionId, entry);
        onSessionOpened?.(sessionId, clientName);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) {
        sessions.delete(transport.sessionId);
        onSessionClosed?.(transport.sessionId);
      }
      const entry = [...sessionTransports].find((candidate) => candidate.transport === transport);
      if (entry) sessionTransports.delete(entry);
    };
    await server.connect(transport);
    entry = { server, transport };
    sessionTransports.add(entry);
    return entry;
  };

  let boundPort: number | undefined;
  const httpServer = createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`).pathname;
    if (pathname !== MCP_PATH) {
      response.writeHead(404).end();
      return;
    }
    void (async () => {
      if (!isAuthorized(request, accessToken)) {
        unauthorized(response);
        return;
      }
      if (boundPort === undefined || !hasAllowedLocalHeaders(request, boundPort)) {
        response.writeHead(403).end();
        return;
      }
      const sessionId = request.headers["mcp-session-id"];
      const requestedSessionId = Array.isArray(sessionId) ? sessionId[0] : sessionId;
      let body: unknown;
      if (request.method === "POST") {
        try {
          body = await readJsonBody(request);
        } catch (error) {
          if (error instanceof HttpBodyTooLarge) {
            request.resume();
            response.writeHead(413, { "content-type": "application/json", connection: "close" });
            response.end(JSON.stringify({ error: "MCP request body too large." }));
            return;
          }
          response.writeHead(400, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "Invalid JSON request body." }));
          return;
        }
      }
      await runIngress(body, async () => {
      // Reject an entire mixed batch before the SDK can dispatch its first call.
      if ((Array.isArray(body) && containsToolsCallRequest(body)) ||
          (qaAllowedTools && containsDisallowedToolsCall(body, qaAllowedTools))) {
        recordHttpResult('policy_denied');
        disabledExecution(response, body, requestedSessionId);
        return;
      }
      const initParams = typeof body === 'object' && body !== null ? (body as { params?: unknown }).params : undefined;
      const clientInfo = typeof initParams === 'object' && initParams !== null
        ? (initParams as { clientInfo?: unknown }).clientInfo : undefined;
      const rawClientName = typeof clientInfo === 'object' && clientInfo !== null
        ? (clientInfo as { name?: unknown }).name : undefined;
      const clientName = typeof rawClientName === 'string' ? rawClientName.slice(0, 96) : 'unknown client';
      const entry = isInitializeRequest(body)
        ? await createSession(clientName)
        : requestedSessionId ? sessions.get(requestedSessionId) : undefined;
      if (!entry) {
        recordHttpResult('unknown_session');
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "Unknown MCP session." }));
        return;
      }
      try { await entry.transport.handleRequest(request, response, body); recordHttpResult('dispatched'); }
      catch (error) { recordHttpResult('transport_error'); throw error; }
      if (request.method === "DELETE") await entry.server.close();
      });
    })().catch(() => {
      // Do not log or serialize arbitrary transport errors: they can contain
      // request metadata. In particular, never risk reflecting credentials.
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json" });
      }
      if (!response.writableEnded) {
        response.end(JSON.stringify({ error: "MCP transport failure" }));
      }
    });
  });

  try {
    await listen(httpServer, resolvedPort(options.port));
  } catch (error) {
    throw error;
  }

  const address = httpServer.address();
  if (!address || typeof address === "string" || address.address !== LOOPBACK_HOST) {
    await closeServer(httpServer);
    await Promise.all([...sessionTransports].map(async ({ server, transport }) => {
      await transport.close();
      await server.close();
    }));
    throw new Error("DPM MCP HTTP server did not bind to IPv4 loopback.");
  }
  boundPort = address.port;

  let closed = false;
  return {
    host: LOOPBACK_HOST,
    port: address.port,
    url: `http://${LOOPBACK_HOST}:${address.port}${MCP_PATH}`,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      const closing = closeServer(httpServer);
      try {
        await Promise.all([...sessionTransports].map(async ({ server, transport }) => {
          await transport.close();
          await server.close();
        }));
      } finally {
        // Product shutdown drains the authorization reservation first. An SSE
        // response whose client disconnected must not keep the listener alive.
        if (onSessionOpened) httpServer.closeAllConnections();
        await closing;
      }
    },
  };
}

async function main(): Promise<void> {
  const running = await startHttpMcpServer();
  console.error(`DPM MCP HTTP listening at ${running.url}`);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void running.close()
      .then(drainRuntime)
      .finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  });
}
