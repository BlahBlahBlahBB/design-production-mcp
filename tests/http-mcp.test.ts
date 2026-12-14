import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startHttpMcpServer, startProductHttpMcpServer, type RunningHttpMcpServer } from "../src/mcp/http.js";
import { ProductAuthorizationRegistry } from "../src/mcp/product-authorization.js";
import { createDesignProductionMcpServer } from "../src/mcp/server.js";

const validToken = "test-access-token-with-at-least-thirty-two-bytes";

async function withAccessToken<T>(token: string | undefined, run: () => Promise<T>): Promise<T> {
  const previous = process.env.DPM_MCP_ACCESS_TOKEN;
  if (token === undefined) delete process.env.DPM_MCP_ACCESS_TOKEN;
  else process.env.DPM_MCP_ACCESS_TOKEN = token;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.DPM_MCP_ACCESS_TOKEN;
    else process.env.DPM_MCP_ACCESS_TOKEN = previous;
  }
}

async function withProductListener(run: (listener: RunningHttpMcpServer) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "dpm-http-schema-")));
  const authorizations = new ProductAuthorizationRegistry(1);
  try {
    const listener = await startProductHttpMcpServer(
      { port: 0, accessToken: validToken, stateRoot: join(root, "state"), generation: 1 }, authorizations);
    try { await run(listener); }
    finally { await listener.close(); }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("HTTP MCP fails closed when its startup token is absent, empty, or weak", async () => {
  for (const token of [undefined, "", "too-short"]) {
    await withAccessToken(token, async () => {
      await assert.rejects(startHttpMcpServer({ port: 0 }), /access token must/);
    });
  }
});

test("HTTP MCP authenticates before creating a session and lists the shared factory tools", async () => {
  await withAccessToken(validToken, async () => {
  const running = await startHttpMcpServer({ port: 0 });
  assert.equal(running.host, "127.0.0.1");
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

  const client = new Client({ name: "http-mcp-test", version: "0.0.0" });
  const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
  try {
    for (const authorization of [undefined, "Basic x", "Bearer wrong-token-with-at-least-thirty-two-bytes"]) {
      const response = await fetch(running.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
        body: JSON.stringify(initialize),
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("www-authenticate"), "Bearer");
      assert.equal(response.headers.get("mcp-session-id"), null);
    }
    const queryCredential = await fetch(`${running.url}?access_token=${validToken}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(initialize),
    });
    assert.equal(queryCredential.status, 401);
    assert.equal(queryCredential.headers.get("mcp-session-id"), null);

    const transport = new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { authorization: `Bearer ${validToken}` } },
    });
    await client.connect(transport);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 97);
    assert.ok(tools.tools.some((tool) => tool.name === "illustrator_status"));
    await transport.close();
  } finally {
    await running.close();
  }
  });
});

test("HTTP MCP rejects non-loopback listener configuration", async () => {
  await withAccessToken(validToken, async () => {
    await assert.rejects(
      startHttpMcpServer({ host: "0.0.0.0", port: 0 }),
      /only permits 127\.0\.0\.1/,
    );
  });
});

test("Desktop product HTTP uses the original registry and preserves original schema validation", async () => {
  await withProductListener(async running => {
    const client = new Client({ name: "product-http-registry-test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { authorization: `Bearer ${validToken}` } },
    });
    try {
      await client.connect(transport);
      const tools = await client.listTools();
      assert.equal(tools.tools.length, 97);
      assert.ok(tools.tools.some(tool => tool.name === "delete_objects"));
      assert.ok(tools.tools.some(tool => tool.name === "get_document_info"));
      const denied = await client.callTool({ name: "get_document_info", arguments: {} });
      assert.equal(denied.isError, true);
      assert.match(JSON.stringify(denied), /PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED/);
      const closedTool = await client.callTool({ name: "illustrator_status", arguments: {} });
      assert.equal(closedTool.isError, true);
      assert.match(JSON.stringify(closedTool), /PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED/);
      assert.doesNotMatch(JSON.stringify(closedTool), /DPM_WRITES_BLOCKED|recover-execution|filePath|masterPath|workPath|documentToken|access.?token/i);
      assert.equal(closedTool._meta?.["dpm.execution"], undefined);
      assert.equal(closedTool._meta?.["dpm.lastReconciled"], undefined);
      const rejected = await client.callTool({ name: "create_rectangle", arguments: {} });
      assert.equal(rejected.isError, true);
      assert.match(JSON.stringify(rejected), /Schema validation failed|Invalid input|required/i);
    } finally {
      await transport.close();
    }
  });
});

test("Product HTTP tools/list exactly matches the original MCP registry names and schemas", async () => {
  const originalServer = createDesignProductionMcpServer();
  const originalClient = new Client({ name: "dpm-parity-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  let originalTools: Awaited<ReturnType<typeof originalClient.listTools>>["tools"];
  try {
    await originalServer.connect(serverTransport);
    await originalClient.connect(clientTransport);
    originalTools = (await originalClient.listTools()).tools;
  } finally {
    await originalClient.close();
    await originalServer.close();
    await clientTransport.close();
    await serverTransport.close();
  }

  await withProductListener(async running => {
    const client = new Client({ name: "product-http-parity-test", version: "0.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(running.url), {
      requestInit: { headers: { authorization: `Bearer ${validToken}` } },
    });
    try {
      await client.connect(transport);
      const httpTools = await client.listTools();
      const normalize = (tools: typeof originalTools) => tools
        .map(({ name, inputSchema }) => ({ name, inputSchema }))
        .sort((a, b) => a.name.localeCompare(b.name));
      assert.equal(originalTools.length, 97);
      assert.equal(httpTools.tools.length, originalTools.length);
      assert.deepEqual(normalize(httpTools.tools), normalize(originalTools));
    } finally {
      await transport.close();
    }
  });
});

test("Unauthorized product calls reject before UNKNOWN state lookup and preserve Core UNKNOWN protection", async () => {
  const execDir = await realpath(await mkdtemp(join(tmpdir(), "dpm-http-unknown-")));
  const stateDir = join(execDir, "state");
  await mkdir(stateDir, { mode: 0o700 });
  const pendingId = "11111111-2222-3333-4444-555555555555";
  const pendingPayload = JSON.stringify({
    callId: pendingId,
    ownerPid: 999999,
    dispatchId: null,
    state: "UNKNOWN",
  });
  const pendingFile = join(stateDir, "pending.json");
  await writeFile(pendingFile, pendingPayload, { mode: 0o600 });
  const previousExecDir = process.env.DPM_EXECUTION_STATE_DIR;
  process.env.DPM_EXECUTION_STATE_DIR = stateDir;
  try {
    await withProductListener(async running => {
      const client = new Client({ name: "product-http-unknown-auth-test", version: "0.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(running.url), {
        requestInit: { headers: { authorization: `Bearer ${validToken}` } },
      });
      try {
        await client.connect(transport);
        const status = await client.callTool({ name: "illustrator_status", arguments: {} });
        assert.equal(status.isError, true);
        assert.match(JSON.stringify(status), /PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED/);
        assert.doesNotMatch(JSON.stringify(status), new RegExp(`${pendingId}|DPM_WRITES_BLOCKED|recover-execution`));
        assert.equal(status._meta?.["dpm.execution"], undefined);
        assert.equal(status._meta?.["dpm.lastReconciled"], undefined);

        const mutation = await client.callTool({ name: "delete_objects", arguments: { uuids: ["obj-1"] } });
        assert.equal(mutation.isError, true);
        assert.match(JSON.stringify(mutation), /PRODUCT_OPERATOR_AUTHORIZATION_REQUIRED/);
        assert.doesNotMatch(JSON.stringify(mutation), new RegExp(`${pendingId}|DPM_WRITES_BLOCKED|recover-execution`));
        assert.equal(mutation._meta?.["dpm.execution"], undefined);
      } finally {
        await transport.close();
      }
    });

    // Durable UNKNOWN record must remain intact and still fence Core writes.
    assert.equal(await readFile(pendingFile, "utf8"), pendingPayload);
    const coreServer = createDesignProductionMcpServer();
    const coreClient = new Client({ name: "core-unknown-check", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await coreServer.connect(serverTransport);
      await coreClient.connect(clientTransport);
      const coreStatus = await coreClient.callTool({ name: "illustrator_status", arguments: {} });
      assert.match(JSON.stringify(coreStatus), new RegExp(`DPM_WRITES_BLOCKED.*${pendingId}`));
      const blockedWrite = await coreClient.callTool({ name: "delete_objects", arguments: { uuids: ["obj-1"] } });
      assert.equal(blockedWrite.isError, true);
      assert.match(JSON.stringify(blockedWrite), /DPM_WRITES_BLOCKED/);
    } finally {
      await coreClient.close();
      await coreServer.close();
      await clientTransport.close();
      await serverTransport.close();
    }
  } finally {
    if (previousExecDir === undefined) delete process.env.DPM_EXECUTION_STATE_DIR;
    else process.env.DPM_EXECUTION_STATE_DIR = previousExecDir;
    await rm(execDir, { recursive: true, force: true });
  }
});
