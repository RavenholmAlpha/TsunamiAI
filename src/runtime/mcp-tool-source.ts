import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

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

/**
 * MCP clients live in the Host, but Engine tools execute in the Engine child process.
 * This loopback endpoint lets the generated extension reach the Host's MCP
 * connections for the lifetime of one run. It binds to 127.0.0.1 only and
 * rejects any request without the per-run bearer token.
 */
/** One provider over several; calls route by tool name, first listing wins. */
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
      owner.clear();
      const all: McpAgentTool[] = [];
      for (const provider of present)
        for (const tool of await provider.listTools(signal))
          if (!owner.has(tool.name)) {
            owner.set(tool.name, provider);
            all.push(tool);
          }
      return all;
    },
    callTool(name, args, signal) {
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
  const tools = await provider.listTools(signal);
  if (tools.length === 0) return undefined;
  const allowed = new Set(tools.map((tool) => tool.name));
  const token = crypto.randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const inflight = new Set<AbortController>();

  const server = http.createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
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
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reply(413, { error: "request too large" });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      let parsed: { name?: unknown; arguments?: unknown };
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "invalid JSON" });
      }
      const name = typeof parsed.name === "string" ? parsed.name : "";
      if (!allowed.has(name))
        return reply(404, { error: `MCP tool is not available: ${name}` });
      const args =
        parsed.arguments && typeof parsed.arguments === "object"
          ? (parsed.arguments as Record<string, unknown>)
          : {};
      const controller = new AbortController();
      inflight.add(controller);
      // A dropped connection means Engine aborted the tool call.
      res.on("close", () => controller.abort());
      provider
        .callTool(name, args, controller.signal)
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
  return {
    url: `http://127.0.0.1:${port}/call`,
    token,
    tools,
    close: async () => {
      for (const controller of inflight) controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const RUNTIME = `
function text(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  const parts = content.map((item) => {
    if (item && item.type === "text") return String(item.text ?? "");
    if (item && item.type === "resource" && item.resource) return String(item.resource.text ?? item.resource.uri ?? "");
    return item ? "[" + String(item.type) + " content]" : "";
  }).filter(Boolean);
  if (parts.length === 0 && result && result.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent, null, 2));
  return parts.join("\\n") || "(MCP tool returned no content)";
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
          return { content: [{ type: "text", text: (failed ? "MCP tool reported an error: " : "") + text(result) }], details: { mcp: true, failed } };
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
