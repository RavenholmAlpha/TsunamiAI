import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { McpManager } from "../src/runtime/mcp.js";
import { RuntimeStore } from "../src/runtime/store.js";

type FixtureTransport = StreamableHTTPServerTransport | SSEServerTransport;

interface HttpFixture {
  baseUrl: string;
  close(): Promise<void>;
}

function createFixtureMcpServer(): McpServer {
  const server = new McpServer({ name: "fixture-mcp-http", version: "1.0.0" });
  server.registerTool(
    "echo",
    { description: "Echo text", inputSchema: { text: z.string() } },
    async ({ text }) => ({ content: [{ type: "text", text }] }),
  );
  server.registerResource(
    "hello",
    "resource://hello",
    { description: "Hello resource", mimeType: "text/plain" },
    async (uri) => ({ contents: [{ uri: uri.href, text: "hello-resource" }] }),
  );
  server.registerPrompt(
    "greet",
    { description: "Greet", argsSchema: { name: z.string() } },
    async ({ name }) => ({
      messages: [
        { role: "user", content: { type: "text", text: "Hello " + name } },
      ],
    }),
  );
  return server;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return undefined;
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim() ? JSON.parse(text) : undefined;
}

function sessionHeader(req: IncomingMessage): string | undefined {
  const value = req.headers["mcp-session-id"];
  return Array.isArray(value) ? value[0] : value;
}

function sendJsonError(
  res: ServerResponse,
  statusCode: number,
  message: string,
): void {
  if (res.headersSent) return;
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    }),
  );
}

async function startHttpFixture(): Promise<HttpFixture> {
  const transports = new Map<string, FixtureTransport>();
  const servers = new Set<McpServer>();
  const httpServer = createServer(async (req, res) => {
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    let body: unknown;
    try {
      // Parsing first is required by both official Node transports when they
      // receive a POST body. GET and DELETE requests simply have no body.
      body = req.method === "POST" ? await readJsonBody(req) : undefined;
      if (requestUrl.pathname === "/mcp") {
        await handleStreamableRequest(req, res, body);
        return;
      }
      if (requestUrl.pathname === "/sse" && req.method === "GET") {
        await handleSseConnect(req, res);
        return;
      }
      if (requestUrl.pathname === "/messages" && req.method === "POST") {
        await handleSseMessage(req, res, requestUrl, body);
        return;
      }
      sendJsonError(res, 404, "MCP fixture route not found");
    } catch (error) {
      if (!res.headersSent) {
        sendJsonError(
          res,
          500,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  });

  async function handleStreamableRequest(
    req: IncomingMessage,
    res: ServerResponse,
    body: unknown,
  ): Promise<void> {
    const id = sessionHeader(req);
    let transport: StreamableHTTPServerTransport | undefined;
    if (id) {
      const existing = transports.get(id);
      if (existing instanceof StreamableHTTPServerTransport)
        transport = existing;
      else {
        sendJsonError(res, 400, "Session is not a Streamable HTTP session");
        return;
      }
    } else if (req.method === "POST" && isInitializeRequest(body)) {
      transport = undefined;
      const newTransport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sessionId) => {
          transports.set(sessionId, newTransport);
        },
      });
      transport = newTransport;
      const mcpServer = createFixtureMcpServer();
      servers.add(mcpServer);
      newTransport.onclose = () => {
        const sessionId = newTransport.sessionId;
        if (sessionId) transports.delete(sessionId);
        servers.delete(mcpServer);
      };
      await mcpServer.connect(newTransport);
    } else {
      sendJsonError(res, 400, "Missing valid MCP session");
      return;
    }
    await transport.handleRequest(req, res, body);
  }

  async function handleSseConnect(
    _req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const transport = new SSEServerTransport("/messages", res);
    transports.set(transport.sessionId, transport);
    const mcpServer = createFixtureMcpServer();
    servers.add(mcpServer);
    transport.onclose = () => {
      transports.delete(transport.sessionId);
      servers.delete(mcpServer);
    };
    await mcpServer.connect(transport);
  }

  async function handleSseMessage(
    req: IncomingMessage,
    res: ServerResponse,
    requestUrl: URL,
    body: unknown,
  ): Promise<void> {
    const id = requestUrl.searchParams.get("sessionId");
    const transport = id ? transports.get(id) : undefined;
    if (!(transport instanceof SSEServerTransport)) {
      sendJsonError(res, 404, "SSE session not found");
      return;
    }
    await transport.handlePostMessage(req, res, body);
  }

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    throw new Error("MCP fixture did not expose a TCP address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      await Promise.all(
        [...transports.values()].map(async (transport) => {
          await transport.close().catch(() => undefined);
        }),
      );
      transports.clear();
      servers.clear();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}

async function exerciseManager(manager: McpManager, id: string): Promise<void> {
  assert.equal(
    (await manager.listTools(id)).some((tool) => tool.name === "echo"),
    true,
  );
  assert.equal(
    (await manager.listResources(id)).some(
      (resource) => resource.uri === "resource://hello",
    ),
    true,
  );
  assert.equal(
    (await manager.listPrompts(id)).some((prompt) => prompt.name === "greet"),
    true,
  );
  const result = await manager.call(
    id,
    "echo",
    { text: id + "-ok" },
    new AbortController().signal,
  );
  assert.equal(JSON.stringify(result).includes(id + "-ok"), true);
  const resource = await manager.readResource(id, "resource://hello");
  assert.equal(JSON.stringify(resource).includes("hello-resource"), true);
  const prompt = await manager.getPrompt(id, "greet", { name: "TSUNAMI" });
  assert.equal(JSON.stringify(prompt).includes("TSUNAMI"), true);
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-mcp-"));
const serverPath = path.resolve("tests/fixtures/mcp-server.mjs");
const store = new RuntimeStore(path.join(root, "data"));
const errors: string[] = [];
const manager = new McpManager(store, {
  onEvent: (event) => {
    if (event.type === "error") errors.push(event.error);
  },
});
const httpFixture = await startHttpFixture();
try {
  const stdioSummary = await manager.connect({
    id: "fixture",
    name: "Fixture MCP",
    transport: "stdio",
    command: process.execPath,
    args: [serverPath],
    autoReconnect: false,
  });
  assert.equal(stdioSummary.connected, true);
  await exerciseManager(manager, "fixture");

  const streamableSummary = await manager.connect({
    id: "streamable",
    name: "Streamable HTTP Fixture",
    transport: "streamable-http",
    url: httpFixture.baseUrl + "/mcp",
    autoReconnect: false,
  });
  assert.equal(streamableSummary.connected, true);
  await exerciseManager(manager, "streamable");

  const sseSummary = await manager.connect({
    id: "sse",
    name: "SSE Fixture",
    transport: "sse",
    url: httpFixture.baseUrl + "/sse",
    autoReconnect: false,
  });
  assert.equal(sseSummary.connected, true);
  await exerciseManager(manager, "sse");

  await assert.rejects(
    manager.connect({
      id: "missing",
      name: "Missing MCP",
      transport: "streamable-http",
      url: httpFixture.baseUrl + "/missing",
      connectTimeoutMs: 2_000,
      autoReconnect: false,
    }),
    /MCP fixture route not found|404|Bad Request|Internal server error/i,
  );
  assert.equal(errors.length > 0, true);

  await manager.disconnectAll();
  console.log(
    JSON.stringify({
      ok: true,
      transports: ["stdio", "streamable-http", "sse"],
      streamable: {
        tools: streamableSummary.tools,
        resources: streamableSummary.resources,
        prompts: streamableSummary.prompts,
      },
      sse: {
        tools: sseSummary.tools,
        resources: sseSummary.resources,
        prompts: sseSummary.prompts,
      },
      errors: errors.length,
    }),
  );
} finally {
  await manager.disconnectAll();
  await httpFixture.close();
  store.close();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
