import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";

const host = "127.0.0.1";
const maxRequestBodyBytes = 64 * 1024 * 1024;
const runtimeRoot = new URL("../../DPMRuntime/", import.meta.url);


function authorized(request, expected) {
  const value = request.headers.authorization;
  if (!value?.startsWith("Bearer ")) return false;
  const token = Buffer.from(value.slice(7));
  return token.length === expected.length && timingSafeEqual(token, expected);
}

function localHeaders(request, port) {
  try {
    const expected = `http://${host}:${port}`;
    const requestHost = new URL(`http://${request.headers.host}`);
    return requestHost.hostname === host && requestHost.port === String(port)
      && (!request.headers.origin || new URL(request.headers.origin).origin === expected);
  } catch {
    return false;
  }
}

class RequestBodyTooLarge extends Error {}

async function readBody(request) {
  const declaredLength = request.headers["content-length"];
  if (declaredLength !== undefined && Number(declaredLength) > maxRequestBodyBytes) {
    throw new RequestBodyTooLarge();
  }

  const chunks = [];
  let received = 0;
  // Keep the socket open until the server can send a 413 response.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    received += chunk.length;
    if (received > maxRequestBodyBytes) throw new RequestBodyTooLarge();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, received).toString("utf8"));
}

function json(response, status, error) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error }));
}

export async function startOriginalHttp({ port, token, createMcpServer, StreamableHTTPServerTransport, drainRuntime }) {
  const expected = Buffer.from(token ?? "");
  if (expected.length < 32) throw new Error("MCP_HTTP_ACCESS_TOKEN_INVALID");
  const sessions = new Map();
  const entries = new Set();
  const activeCalls = new Set();
  const deliveries = new Set();
  let closing;

  async function createSession() {
    const server = createMcpServer();
    // SDK 1.30.0 has no handler-completion hook. Observe its single, already
    // registered tools/call dispatcher so client cancellation or disconnect
    // cannot make a still-executing handler look finished.
    const handlers = server.server._requestHandlers;
    const callTool = handlers?.get("tools/call");
    if (typeof callTool !== "function") throw new Error("MCP_SDK_DISPATCHER_UNAVAILABLE");
    handlers.set("tools/call", async (request, context) => {
      if (closing) throw new Error("MCP runtime is stopping.");
      const call = Promise.resolve().then(() => callTool(request, context));
      activeCalls.add(call);
      try { return await call; }
      finally { activeCalls.delete(call); }
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: id => { sessions.set(id, entry); },
    });
    const entry = { server, transport };
    transport.onclose = () => {
      sessions.delete(transport.sessionId);
      entries.delete(entry);
    };
    entries.add(entry);
    try { await server.connect(transport); }
    catch (error) { await server.close(); throw error; }
    return entry;
  }

  async function handle(request, response) {
    if (request.url?.split("?")[0] !== "/mcp") { response.writeHead(404).end(); return; }
    if (!authorized(request, expected)) {
      response.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    if (!localHeaders(request, boundPort)) { response.writeHead(403).end(); return; }
    if (closing) { response.writeHead(503, { connection: "close" }).end(); return; }

    let body;
    if (request.method === "POST") {
      try { body = await readBody(request); }
      catch (error) {
        if (error instanceof RequestBodyTooLarge) {
          request.resume();
          response.setHeader("connection", "close");
          json(response, 413, "MCP request body too large.");
        } else {
          json(response, 400, "Invalid JSON request body.");
        }
        return;
      }
    }
    if (closing) { response.writeHead(503, { connection: "close" }).end(); return; }
    const entry = body?.method === "initialize"
      ? await createSession()
      : sessions.get(request.headers["mcp-session-id"]);
    if (closing) { response.writeHead(503, { connection: "close" }).end(); return; }
    if (!entry) { json(response, 404, "Unknown MCP session."); return; }

    const delivery = entry.transport.handleRequest(request, response, body);
    deliveries.add(delivery);
    try { await delivery; }
    finally { deliveries.delete(delivery); }
    if (request.method === "DELETE") await entry.server.close();
  }

  let boundPort;
  const http = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 500, "MCP transport failure.");
      else if (!response.writableEnded) response.end();
    });
  });
  await new Promise((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => { http.off("error", reject); resolve(); });
  });
  boundPort = http.address().port;

  function close() {
    if (closing) return closing;
    const stoppedListening = new Promise((resolve, reject) => {
      http.close(error => error ? reject(error) : resolve());
    });
    closing = (async () => {
      for (const { transport } of entries) transport.closeStandaloneSSEStream();
      await Promise.allSettled(activeCalls);
      await drainRuntime();
      // Let the SDK publish the completed response before ending its streams.
      await setImmediate();
      try {
        await Promise.all([...entries].map(({ server }) => server.close()));
        await Promise.allSettled(deliveries);
      } finally {
        // Drop incomplete HTTP requests once SDK sessions and handlers are done.
        http.closeAllConnections();
        await stoppedListening;
      }
    })();
    return closing;
  }

  return { port: boundPort, close };
}

async function launch() {
  const { DPM_PRODUCT_INSTANCE_ID: instanceId, DPM_PRODUCT_GENERATION, DPM_RUNTIME_BUILD_ID: buildId,
    DPM_RUNTIME_STATE_DOMAIN: domain, DPM_MCP_HTTP_PORT, DPM_MCP_ACCESS_TOKEN: token } = process.env;
  const generation = Number(DPM_PRODUCT_GENERATION);
  const port = Number(DPM_MCP_HTTP_PORT);
  const manifest = JSON.parse(readFileSync(new URL("runtime-manifest.json", runtimeRoot), "utf8"));
  if (!instanceId || !Number.isSafeInteger(generation) || generation < 1
      || !Number.isInteger(port) || port < 1 || port > 65535
      || !buildId || manifest.buildId !== buildId || !["plan-b-qa", "r7a-p0-01-candidate"].includes(domain)
      || manifest.runtimeDomain !== domain || !/^[a-f0-9]{64}$/.test(manifest.sourceInputSHA256 ?? '')) {
    throw new Error("PLAN_B_LAUNCH_IDENTITY_INVALID");
  }

  const [{ createDesignProductionMcpServer }, { StreamableHTTPServerTransport },
    { ensureTmpDir, cleanupTmpDirSync }, { waitForPendingExecutions }] = await Promise.all([
    import(new URL("app/dist/src/mcp/server.js", runtimeRoot)),
    import(new URL("app/node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.js", runtimeRoot)),
    import(new URL("app/dist/src/illustrator/core/ie3jp/executor/file-transport.js", runtimeRoot)),
    import(new URL("app/dist/src/illustrator/core/ie3jp/executor/jsx-runner.js", runtimeRoot)),
  ]);

  let sequence = 0;
  let startup;
  let stopping = false;
  let buffer = Buffer.alloc(0);
  function frame(type, payload) {
    process.stdout.write(JSON.stringify({ schemaVersion: 1, instanceId, generation,
      sequence: ++sequence, type, payload }) + "\n");
  }

  async function shutdown(code) {
    if (stopping) return;
    stopping = true;
    process.stdin.destroy();
    try {
      const running = await startup;
      await running?.close();
      process.exitCode = code;
    } catch {
      process.stderr.write("PLAN_B_RUNTIME_SHUTDOWN_FAILED\n");
      process.exitCode = 1;
    }
  }

  process.stdin.on("data", chunk => {
    if (stopping) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length > 16 * 1024) { void shutdown(1); return; }
    const newline = buffer.indexOf(0x0a);
    if (newline < 0) return;
    try {
      const command = JSON.parse(buffer.subarray(0, newline).toString("utf8"));
      if (startup || newline !== buffer.length - 1
          || command.schemaVersion !== 1 || command.instanceId !== instanceId
          || command.generation !== generation || command.sequence !== 1 || command.type !== "start"
          || Object.keys(command.payload).length !== 0) throw new Error("PLAN_B_START_INVALID");
      buffer = Buffer.alloc(0);
      startup = (async () => {
        await ensureTmpDir();
        process.once("exit", cleanupTmpDirSync);
        return startOriginalHttp({ port, token, createMcpServer: createDesignProductionMcpServer,
          StreamableHTTPServerTransport, drainRuntime: waitForPendingExecutions });
      })();
      void startup.then(running => { if (!stopping) frame("ready", { pid: process.pid, port: running.port }); })
        .catch(() => { process.stderr.write("PLAN_B_RUNTIME_START_FAILED\n"); void shutdown(1); });
    } catch { void shutdown(1); }
  });
  process.stdin.on("end", () => void shutdown(buffer.length === 0 ? 0 : 1));
  process.stdin.on("error", () => void shutdown(1));
  process.stdout.on("error", () => void shutdown(1));
  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));
  frame("hello", { pid: process.pid });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  launch().catch(() => { process.stderr.write("PLAN_B_LAUNCH_FAILED\n"); process.exitCode = 1; });
}
