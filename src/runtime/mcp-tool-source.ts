import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { stringifyBounded } from "./mcp-response.js";

/** A tool the agent may call, served by an MCP server connected in the Host. */
export interface McpAgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface McpAgentToolProvider {
  listTools(signal?: AbortSignal): Promise<McpAgentTool[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export interface McpToolEndpoint {
  url: string;
  token: string;
  tools: McpAgentTool[];
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const MAX_MCP_TOOLS_PER_RUN = 128;
export const MAX_MCP_TOOL_SCHEMA_BYTES = 64 * 1024;
export const MAX_MCP_TOOL_SCHEMAS_BYTES = 1024 * 1024;
export const MAX_MCP_TOOL_CALLS_IN_FLIGHT = 16;

/**
 * MCP clients live in the Host, but Engine tools execute in the Engine child process.
 * This loopback endpoint lets the generated extension reach the Host's MCP
 * connections for the lifetime of one run. It binds to 127.0.0.1 only and
 * rejects any request without the per-run bearer token.
 */
export function mcpToolSchemaBytes(tool: McpAgentTool): number {
  return Buffer.byteLength(
    stringifyBounded(tool, MAX_MCP_TOOL_SCHEMA_BYTES),
    "utf8",
  );
}

export function validateMcpToolSchemas(tools: readonly McpAgentTool[]): void {
  if (tools.length > MAX_MCP_TOOLS_PER_RUN)
    throw new Error(
      `MCP server exposed more than ${MAX_MCP_TOOLS_PER_RUN} tools for one run`,
    );
  let aggregateBytes = 0;
  for (const tool of tools) {
    const bytes = mcpToolSchemaBytes(tool);
    aggregateBytes += bytes;
    if (aggregateBytes > MAX_MCP_TOOL_SCHEMAS_BYTES)
      throw new Error(
        "MCP tool declarations exceed the 1 MiB per-run schema limit",
      );
  }
}

/** One provider over several; publish a complete unambiguous routing table. */
export function composeToolProviders(
  ...providers: (McpAgentToolProvider | undefined)[]
): McpAgentToolProvider | undefined {
  const present = providers.filter((p): p is McpAgentToolProvider =>
    Boolean(p),
  );
  if (present.length === 0) return undefined;
  const owner = new Map<string, McpAgentToolProvider>();
  return {
    async listTools(signal) {
      signal?.throwIfAborted();
      const discovered = new Map<string, McpAgentToolProvider>();
      const all: McpAgentTool[] = [];
      for (const provider of present) {
        for (const tool of await provider.listTools(signal)) {
          if (!tool.name || discovered.has(tool.name))
            throw new Error(
              `Empty or duplicate tool declaration: ${tool.name}`,
            );
          discovered.set(tool.name, provider);
          all.push(tool);
        }
      }
      signal?.throwIfAborted();
      owner.clear();
      for (const [name, provider] of discovered) owner.set(name, provider);
      return all;
    },
    callTool(name, args, signal) {
      signal?.throwIfAborted();
      const provider = owner.get(name);
      if (!provider)
        return Promise.reject(new Error(`Tool is not available: ${name}`));
      return provider.callTool(name, args, signal);
    },
  };
}

export async function startMcpToolEndpoint(
  provider: McpAgentToolProvider,
  signal?: AbortSignal,
): Promise<McpToolEndpoint | undefined> {
  signal?.throwIfAborted();
  const tools = await provider.listTools(signal);
  signal?.throwIfAborted();
  validateMcpToolSchemas(tools);
  if (tools.length === 0) return undefined;
  const allowed = new Set(tools.map((tool) => tool.name));
  const token = crypto.randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const inflight = new Set<AbortController>();

  const server = http.createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      let serialized: string;
      try {
        serialized = stringifyBounded(body, MAX_RESPONSE_BYTES);
      } catch (error) {
        status =
          error instanceof Error &&
          error.message.includes("response byte limit")
            ? 502
            : error instanceof Error &&
                error.message.includes("response item limit")
              ? 502
              : 500;
        serialized = JSON.stringify({
          error:
            status === 502
              ? "Tool result exceeds the 4 MiB bridge response limit or 1,000,000 item limit; request a smaller result or use pagination"
              : "Tool result is not JSON serializable",
        });
      }
      if (Buffer.byteLength(serialized, "utf8") > MAX_RESPONSE_BYTES) {
        status = 502;
        serialized = JSON.stringify({
          error:
            "Tool result exceeds the 4 MiB bridge response limit; request a smaller result or use pagination",
        });
      }
      res.writeHead(status, { "content-type": "application/json" });
      res.end(serialized);
    };
    const auth = Buffer.from(String(req.headers.authorization ?? ""));
    if (
      auth.length !== expected.length ||
      !crypto.timingSafeEqual(auth, expected)
    )
      return reply(401, { error: "unauthorized" });
    if (req.method !== "POST" || req.url !== "/call")
      return reply(404, { error: "not found" });
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      if (res.writableEnded || res.destroyed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reply(413, { error: "request too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded || res.destroyed) return;
      let payload: unknown;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "invalid JSON" });
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return reply(400, { error: "request must be an object" });
      const parsed = payload as Record<string, unknown>;
      const name = typeof parsed.name === "string" ? parsed.name : "";
      if (!allowed.has(name))
        return reply(404, { error: `MCP tool is not available: ${name}` });
      if (
        parsed.arguments !== undefined &&
        (!parsed.arguments ||
          typeof parsed.arguments !== "object" ||
          Array.isArray(parsed.arguments))
      )
        return reply(400, { error: "arguments must be an object" });
      const args = (parsed.arguments ?? {}) as Record<string, unknown>;
      if (inflight.size >= MAX_MCP_TOOL_CALLS_IN_FLIGHT)
        return reply(429, {
          error:
            "MCP run concurrency limit reached; retry after an outstanding tool call settles",
        });
      const controller = new AbortController();
      inflight.add(controller);
      // A dropped connection means Engine aborted the tool call.
      res.on("close", () => controller.abort());
      Promise.resolve()
        .then(() => provider.callTool(name, args, controller.signal))
        .then((result) => reply(200, { result }))
        .catch((error: unknown) =>
          reply(500, {
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .finally(() => inflight.delete(controller));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    signal?.removeEventListener("abort", onAbort);
    for (const controller of inflight) controller.abort();
    inflight.clear();
    closing = new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    return closing;
  };
  const onAbort = () => {
    void close();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  return {
    url: `http://127.0.0.1:${port}/call`,
    token,
    tools,
    close,
  };
}

const RUNTIME = `
function toEngineContent(result, failed) {
  const raw = result && Array.isArray(result.content) ? result.content : [];
  const blocks = [];
  const textParts = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "text") {
      const s = String(item.text ?? "");
      if (s) textParts.push(s);
    } else if (item.type === "resource" && item.resource) {
      const s = String(item.resource.text ?? item.resource.uri ?? "");
      if (s) textParts.push(s);
    } else if (item.type === "image" && typeof item.data === "string" && item.data.length > 0) {
      blocks.push({ type: "image", data: item.data, mimeType: String(item.mimeType || "image/png") });
    } else {
      textParts.push("[" + String(item.type) + " content]");
    }
  }
  if (textParts.length === 0 && result && result.structuredContent !== undefined) {
    textParts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  const merged = textParts.join("\\n") || (blocks.length ? "(Tool returned image content)" : "(MCP tool returned no content)");
  blocks.unshift({ type: "text", text: (failed ? "MCP tool reported an error: " : "") + merged });
  return blocks;
}

export default function tsunamiMcpTools(engine) {
  for (const spec of TOOLS) {
    engine.registerTool({
      name: spec.name,
      label: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      async execute(_id, params, signal) {
        try {
          const response = await fetch(URL_, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN },
            body: JSON.stringify({ name: spec.name, arguments: params && typeof params === "object" ? params : {} }),
            signal,
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body && body.error ? body.error : "HTTP " + response.status);
          const result = body.result;
          const failed = Boolean(result && result.isError);
          return { content: toEngineContent(result, failed), details: { mcp: true, failed } };
        } catch (e) {
          return { content: [{ type: "text", text: "MCP tool failed: " + (e && e.message ? e.message : String(e)) }], details: { mcp: true, failed: true } };
        }
      },
    });
  }
}
`;

/** Generate the Engine extension that exposes the Host's MCP tools to the agent. */
export function buildMcpToolExtension(endpoint: {
  url: string;
  token: string;
  tools: McpAgentTool[];
}): string {
  return [
    `const URL_ = ${JSON.stringify(endpoint.url)};`,
    `const TOKEN = ${JSON.stringify(endpoint.token)};`,
    `const TOOLS = ${JSON.stringify(endpoint.tools)};`,
    RUNTIME,
  ].join("\n");
}
