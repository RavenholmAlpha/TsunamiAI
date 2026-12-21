import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";
import { stringifyBounded } from "../src/runtime/mcp-response.js";
import {
  buildMcpToolExtension,
  MAX_MCP_TOOL_CALLS_IN_FLIGHT,
  type McpAgentToolProvider,
  type McpToolEndpoint,
  startMcpToolEndpoint,
} from "../src/runtime/mcp-tool-source.js";

interface RegisteredTool {
  name: string;
  execute: (
    id: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { text: string }[] }>;
}

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

async function importSource<T>(source: string, name: string): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-mcp-ext-"));
  dirs.push(dir);
  const file = path.join(dir, name);
  await fs.writeFile(file, source, "utf8");
  return (await import(pathToFileURL(file).href)) as T;
}

/** The tool that the generated extension registers with the Engine. */
async function extensionTool(endpoint: McpToolEndpoint) {
  const extension = await importSource<{
    default: (engine: { registerTool: (tool: RegisteredTool) => void }) => void;
  }>(buildMcpToolExtension(endpoint), "tsunami-mcp-tools.mjs");
  let registered: RegisteredTool | undefined;
  extension.default({
    registerTool: (tool) => {
      registered = tool;
    },
  });
  if (!registered) throw new Error("tool missing");
  return registered;
}

function provider(calls: unknown[]): McpAgentToolProvider {
  return {
    listTools: async () => [
      {
        name: "mcp_fixture_echo",
        description: "Echo text",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
        },
      },
    ],
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (args.fail)
        return { isError: true, content: [{ type: "text", text: "boom" }] };
      return { content: [{ type: "text", text: `echo:${String(args.text)}` }] };
    },
  };
}

describe("MCP tools exposed to the Engine agent", () => {
  it("bounds in-flight tool calls and recovers capacity after completion", async () => {
    let entered = 0;
    let signalEntered!: () => void;
    const allEntered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async () => {
        entered++;
        if (entered === MAX_MCP_TOOL_CALLS_IN_FLIGHT) signalEntered();
        await gate;
        return { content: [{ type: "text", text: "done" }] };
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    const send = () =>
      fetch(endpoint.url, {
        method: "POST",
        headers: { authorization: `Bearer ${endpoint.token}` },
        body: JSON.stringify({ name: "mcp_fixture_echo", arguments: {} }),
      });
    try {
      const pending = Array.from(
        { length: MAX_MCP_TOOL_CALLS_IN_FLIGHT },
        send,
      );
      await allEntered;
      const overloaded = await send();
      expect(overloaded.status).toBe(429);
      expect(await overloaded.json()).toMatchObject({
        error: expect.stringContaining("concurrency limit"),
      });
      release();
      const completed = await Promise.all(pending);
      expect(completed.every((response) => response.status === 200)).toBe(true);
      expect((await send()).status).toBe(200);
    } finally {
      release();
      await endpoint.close();
    }
  });

  it("rejects malformed payload shapes and remains usable after provider exceptions", async () => {
    const calls: unknown[] = [];
    const base = provider(calls);
    const endpoint = await startMcpToolEndpoint({
      listTools: base.listTools,
      callTool: (name, args, signal) => {
        if (args.throwSync) throw new Error("sync fixture failure");
        return base.callTool(name, args, signal);
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    const send = (value: unknown) =>
      fetch(endpoint.url, {
        method: "POST",
        headers: { authorization: `Bearer ${endpoint.token}` },
        body: JSON.stringify(value),
      });
    try {
      for (const value of [
        null,
        [],
        1,
        "text",
        ...[null, [], 3, "text"].map((arguments_) => ({
          name: "mcp_fixture_echo",
          arguments: arguments_,
        })),
      ]) {
        expect((await send(value)).status).toBe(400);
      }
      expect(calls).toHaveLength(0);
      expect(
        (
          await send({
            name: "mcp_fixture_echo",
            arguments: { throwSync: true },
          })
        ).status,
      ).toBe(500);
      const response = await send({
        name: "mcp_fixture_echo",
        arguments: { text: "still alive" },
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("still alive");
    } finally {
      await endpoint.close();
    }
  });
  it("returns a single JSON error for unserializable tool results and keeps serving", async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async (_name, args) =>
        args.kind === "cycle"
          ? cyclic
          : args.kind === "bigint"
            ? { value: 1n }
            : { content: [{ type: "text", text: "ok" }] },
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      for (const kind of ["cycle", "bigint", "normal"]) {
        const response = await fetch(endpoint.url, {
          method: "POST",
          headers: { authorization: `Bearer ${endpoint.token}` },
          body: JSON.stringify({
            name: "mcp_fixture_echo",
            arguments: { kind },
          }),
        });
        expect(response.status).toBe(kind === "normal" ? 200 : 500);
        const body = await response.json();
        if (kind !== "normal")
          expect(body).toEqual({
            error: "Tool result is not JSON serializable",
          });
        else
          expect(body).toMatchObject({ result: { content: [{ text: "ok" }] } });
      }
    } finally {
      await endpoint.close();
    }
  });

  it("handles getter errors and keeps serving subsequent calls", async () => {
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async (_name, args) => {
        if (args.kind === "getter") {
          const value: Record<string, unknown> = {};
          Object.defineProperty(value, "explode", {
            enumerable: true,
            get() {
              throw new Error("fixture getter");
            },
          });
          return value;
        }
        return { content: [{ type: "text", text: "alive" }] };
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      for (const kind of ["getter", "normal"]) {
        const response = await fetch(endpoint.url, {
          method: "POST",
          headers: { authorization: `Bearer ${endpoint.token}` },
          body: JSON.stringify({
            name: "mcp_fixture_echo",
            arguments: { kind },
          }),
        });
        expect(response.status).toBe(kind === "getter" ? 500 : 200);
        const body = await response.json();
        if (kind === "normal")
          expect(body.result.content[0].text).toBe("alive");
      }
    } finally {
      await endpoint.close();
    }
  });

  it("stops serializing oversized arrays before visiting every element", async () => {
    const huge = new Array(200_000);
    let reads = 0;
    const oversized = new Proxy(huge, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads++;
        if (typeof property === "string" && /^\d+$/.test(property))
          return "x".repeat(32);
        return Reflect.get(target, property, receiver);
      },
    });
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async () => oversized,
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { authorization: `Bearer ${endpoint.token}` },
        body: JSON.stringify({ name: "mcp_fixture_echo", arguments: {} }),
      });
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining("response limit"),
      });
      expect(reads).toBeGreaterThan(0);
      expect(reads).toBeLessThan(huge.length);
    } finally {
      await endpoint.close();
    }
  });

  it("counts JSON's negative-zero encoding at the exact byte limit", () => {
    const payload = { result: { value: -0, padding: "a".repeat(7) } };
    const cap = Buffer.byteLength(JSON.stringify(payload));
    expect(Buffer.byteLength(JSON.stringify(payload))).toBe(cap);
    expect(stringifyBounded(payload, cap)).toBe(JSON.stringify(payload));
    expect(() => stringifyBounded(payload, cap - 1)).toThrow(/byte limit/);
  });

  it("bounds result bytes including the JSON envelope and stays usable after rejection", async () => {
    const cap = 4 * 1024 * 1024;
    const overhead = Buffer.byteLength(JSON.stringify({ result: "" }));
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async (_name, args) => {
        if (args.kind === "boundary") return "a".repeat(cap - overhead);
        if (args.kind === "oversized") return "a".repeat(cap - overhead + 1);
        if (args.kind === "unicode")
          return "\u4e2d".repeat(Math.floor(cap / 2));
        return "ok";
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      for (const kind of ["boundary", "oversized", "unicode", "normal"]) {
        const response = await fetch(endpoint.url, {
          method: "POST",
          headers: { authorization: `Bearer ${endpoint.token}` },
          body: JSON.stringify({
            name: "mcp_fixture_echo",
            arguments: { kind },
          }),
        });
        const text = await response.text();
        if (kind === "oversized" || kind === "unicode") {
          expect(response.status).toBe(502);
          expect(text.length).toBeLessThan(300);
          expect(JSON.parse(text).error).toContain("pagination");
        } else {
          expect(response.status).toBe(200);
          expect(Buffer.byteLength(text)).toBeLessThanOrEqual(cap);
          if (kind === "boundary") expect(Buffer.byteLength(text)).toBe(cap);
          else expect(JSON.parse(text)).toEqual({ result: "ok" });
        }
      }
    } finally {
      await endpoint.close();
    }
  });

  it("returns no endpoint when no MCP tool is connected", async () => {
    const endpoint = await startMcpToolEndpoint({
      listTools: async () => [],
      callTool: async () => ({}),
    });
    expect(endpoint).toBeUndefined();
  });

  it("rejects requests without the run token or for undeclared tools", async () => {
    const calls: unknown[] = [];
    const endpoint = await startMcpToolEndpoint(provider(calls));
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const body = JSON.stringify({ name: "mcp_fixture_echo", arguments: {} });
      const noAuth = await fetch(endpoint.url, { method: "POST", body });
      expect(noAuth.status).toBe(401);
      const wrong = await fetch(endpoint.url, {
        method: "POST",
        body,
        headers: { authorization: "Bearer nope" },
      });
      expect(wrong.status).toBe(401);
      const undeclared = await fetch(endpoint.url, {
        method: "POST",
        body: JSON.stringify({ name: "mcp_other_tool" }),
        headers: { authorization: `Bearer ${endpoint.token}` },
      });
      expect(undeclared.status).toBe(404);
      expect(calls).toHaveLength(0);
      expect(new URL(endpoint.url).hostname).toBe("127.0.0.1");
    } finally {
      await endpoint.close();
    }
  });

  it("registers Engine tools that forward calls to the Host MCP bridge", async () => {
    const calls: unknown[] = [];
    const endpoint = await startMcpToolEndpoint(provider(calls));
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const ext = await importSource<{
        default: (engine: {
          registerTool: (tool: RegisteredTool) => void;
        }) => void;
      }>(buildMcpToolExtension(endpoint), "tsunami-mcp-tools.mjs");
      const tools: RegisteredTool[] = [];
      ext.default({ registerTool: (tool) => tools.push(tool) });
      expect(tools.map((tool) => tool.name)).toEqual(["mcp_fixture_echo"]);
      const tool = tools[0];
      if (!tool) throw new Error("tool missing");

      const ok = await tool.execute("1", { text: "hi" });
      expect(ok.content[0]?.text).toBe("echo:hi");
      expect(calls).toEqual([
        { name: "mcp_fixture_echo", args: { text: "hi" } },
      ]);

      // Only what a tool throws is an error for the Engine, the model and the interface.
      await expect(tool.execute("2", { fail: true })).rejects.toThrow(/^boom$/);
      await endpoint.close();
      await expect(tool.execute("3", {})).rejects.toThrow("ECONNREFUSED");
    } finally {
      await endpoint.close();
    }
  });

  it("waits for a tool longer than the Engine waits for other HTTP answers", async () => {
    await fetch("data:,");
    const dispatcher = Symbol.for("undici.globalDispatcher.1");
    const original = Reflect.get(globalThis, dispatcher);
    Reflect.set(
      globalThis,
      dispatcher,
      new original.constructor({ headersTimeout: 100 }),
    );
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        return { content: [{ type: "text", text: "late" }] };
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      await expect(
        fetch(endpoint.url, {
          method: "POST",
          headers: { authorization: `Bearer ${endpoint.token}` },
          body: JSON.stringify({ name: "mcp_fixture_echo" }),
        }),
      ).rejects.toThrow("fetch failed");
      const tool = await extensionTool(endpoint);
      expect(await tool.execute("1", {})).toMatchObject({
        content: [{ text: "late" }],
      });
    } finally {
      Reflect.set(globalThis, dispatcher, original);
      await endpoint.close();
    }
  });

  it("ends the tool call in the Host when the Engine stops it", async () => {
    let entered!: (signal?: AbortSignal) => void;
    const called = new Promise<AbortSignal | undefined>((resolve) => {
      entered = resolve;
    });
    const endpoint = await startMcpToolEndpoint({
      listTools: provider([]).listTools,
      callTool: (_name, _args, signal) => {
        entered(signal);
        return new Promise(() => {});
      },
    });
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const stop = new AbortController();
      const tool = await extensionTool(endpoint);
      const call = tool.execute("1", {}, stop.signal);
      const signal = await called;
      stop.abort();
      await expect(call).rejects.toThrow();
      await expect.poll(() => signal?.aborted).toBe(true);
    } finally {
      await endpoint.close();
    }
  });

  it("leaves it to the Engine to end the calls of a run that is stopped, and begins no other", async () => {
    const run = new AbortController();
    const engine = new AbortController();
    const begun: (AbortSignal | undefined)[] = [];
    const endpoint = await startMcpToolEndpoint(
      {
        listTools: provider([]).listTools,
        callTool: (_name, _args, signal) => {
          begun.push(signal);
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new Error("cancelled in the Host")),
            );
          });
        },
      },
      run.signal,
    );
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const tool = await extensionTool(endpoint);
      /** What the model reads of a call. */
      const call = (id: string) =>
        tool.execute(id, {}, engine.signal).then(
          () => "a result",
          (error: Error) => error.message,
        );
      const first = call("1");
      await expect.poll(() => begun.length).toBe(1);
      run.abort();
      expect(begun[0]?.aborted).toBe(true);
      // The next call of the message: the Engine has not heard of the stop yet.
      const second = call("2");
      const pause = new Promise((resolve) => setTimeout(resolve, 200, "open"));
      expect(await Promise.race([first, second, pause])).toBe("open");
      engine.abort();
      const stopped = "The user stopped this call before it had a result.";
      expect(await Promise.all([first, second])).toEqual([stopped, stopped]);
      expect(begun).toHaveLength(1);
    } finally {
      await endpoint.close();
    }
  });

  it("requires approval for external MCP tools in both ask and auto modes", async () => {
    type Decide = (event: { toolName: string; input: unknown }) => {
      needsApproval: boolean;
    };
    const build = (permissionMode: "ask" | "auto") =>
      buildPermissionExtension({
        projectRoot: os.tmpdir(),
        permissionMode,
        includeCompatibilityTools: false,
        mutatingVaultTools: [],
      });
    const ask = await importSource<{ decision: Decide }>(
      build("ask"),
      "ask.mjs",
    );
    const auto = await importSource<{ decision: Decide }>(
      build("auto"),
      "auto.mjs",
    );
    const event = { toolName: "mcp_fixture_echo", input: {} };
    expect(ask.decision(event).needsApproval).toBe(true);
    expect(auto.decision(event).needsApproval).toBe(true);
    expect(auto.decision({ toolName: "agent", input: {} }).needsApproval).toBe(
      false,
    );
  });
});
