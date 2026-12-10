import { expect, it, vi } from "vitest";
import { startMcpToolEndpoint } from "../src/runtime/mcp-tool-source.js";

const tools = [
  { name: "fixture", description: "fixture", parameters: { type: "object" } },
];
it("does not discover or open a bridge for an already cancelled run", async () => {
  const controller = new AbortController();
  controller.abort();
  const listTools = vi.fn(async () => tools);
  await expect(
    startMcpToolEndpoint(
      { listTools, callTool: async () => ({}) },
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(listTools).not.toHaveBeenCalled();
});
it("refuses discovery results if cancellation happened while discovering", async () => {
  const controller = new AbortController();
  await expect(
    startMcpToolEndpoint(
      {
        listTools: async () => {
          controller.abort();
          return tools;
        },
        callTool: async () => ({}),
      },
      controller.signal,
    ),
  ).rejects.toThrow();
});
it("cancels active calls, closes its port, and permits repeated close even with a late result", async () => {
  const controller = new AbortController();
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  let finish!: (value: unknown) => void;
  let callSignal: AbortSignal | undefined;
  const endpoint = await startMcpToolEndpoint(
    {
      listTools: async () => tools,
      callTool: async (_name, _args, signal) => {
        callSignal = signal;
        started();
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    },
    controller.signal,
  );
  if (!endpoint) throw new Error("Missing endpoint");
  const request = fetch(endpoint.url, {
    method: "POST",
    headers: { authorization: `Bearer ${endpoint.token}` },
    body: JSON.stringify({ name: "fixture", arguments: {} }),
  }).then(
    () => "response",
    () => "disconnected",
  );
  try {
    await entered;
    controller.abort();
    expect(callSignal?.aborted).toBe(true);
    const closed = endpoint.close();
    expect(endpoint.close()).toBe(closed);
    await closed;
    expect(await request).toBe("disconnected");
    finish({ content: [{ type: "text", text: "late output" }] });
    await expect(
      fetch(endpoint.url, { signal: AbortSignal.timeout(1000) }),
    ).rejects.toThrow();
    await endpoint.close();
  } finally {
    finish?.({});
    await endpoint.close();
  }
});
