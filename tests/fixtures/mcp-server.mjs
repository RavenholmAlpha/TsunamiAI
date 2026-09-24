import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const server = new McpServer({ name: "fixture-mcp", version: "1.0.0" });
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
await server.connect(new StdioServerTransport());

process.stdin.resume();
await new Promise(() => {});
