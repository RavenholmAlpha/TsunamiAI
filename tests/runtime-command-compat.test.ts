import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  EngineAdapter,
  type EngineToolExecutionEvent,
} from "../src/runtime/engine-adapter.js";

async function runFixture(
  command: string,
  permissionMode: "ask" | "yolo",
  allow: boolean,
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-compat-exec-"));
  let approvals = 0;
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const messages = JSON.parse(body).messages as { role: string }[];
      const called = messages.some((message) => message.role === "tool");
      const delta = called
        ? { content: "finished fixture" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "compat_command",
                type: "function",
                function: {
                  name: "run_command",
                  arguments: JSON.stringify({ command }),
                },
              },
            ],
          };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        "data: " +
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta,
                finish_reason: called ? "stop" : "tool_calls",
              },
            ],
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const adapter = new EngineAdapter({
    projectRoot: root,
    permissionMode,
    includeCompatibilityTools: true,
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:" + address.port + "/v1",
      modelId: "fixture",
      apiKey: "synthetic",
    },
    onPermissionRequest: async () => {
      approvals++;
      return allow;
    },
  });
  try {
    const result = await adapter.run({
      message: "run fixture",
      timeoutMs: 15000,
    });
    return {
      result,
      approvals,
      markerExists: await fs.stat(path.join(root, "not-allowed.txt")).then(
        () => true,
        () => false,
      ),
    };
  } finally {
    await adapter.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
it("real compatibility command uses ExtensionAPI.exec and exposes actual output/exit metadata", async () => {
  const { result, approvals } = await runFixture(
    "echo compatibility-real-output",
    "yolo",
    true,
  );
  expect(result.accepted).toBe(true);
  expect(result.settled).toBe(true);
  expect(approvals).toBe(0);
  const event = result.events.find(
    (event) => event.type === "tool_execution_end",
  ) as EngineToolExecutionEvent;
  expect(event?.isError).toBe(false);
  expect(event.result).toMatchObject({
    details: { exitCode: 0, killed: false },
  });
  expect(JSON.stringify(event.result)).toContain("compatibility-real-output");
  expect(JSON.stringify(result.events)).not.toContain(
    "ctx.exec is not a function",
  );
}, 20000);
it("real compatibility command preserves a nonzero exit code instead of fabricating verified success", async () => {
  const { result } = await runFixture("exit 7", "yolo", true);
  const event = result.events.find(
    (event) => event.type === "tool_execution_end",
  ) as EngineToolExecutionEvent;
  expect(event?.result).toMatchObject({
    details: { exitCode: 7, killed: false },
  });
}, 20000);
it("ask denial still blocks a real compatibility write before any shell side effect", async () => {
  const { result, approvals, markerExists } = await runFixture(
    process.platform === "win32"
      ? "Set-Content not-allowed.txt denied"
      : "echo denied > not-allowed.txt",
    "ask",
    false,
  );
  expect(result.accepted).toBe(true);
  expect(approvals).toBe(1);
  expect(markerExists).toBe(false);
  expect(
    result.events.some(
      (event) =>
        event.type === "tool_execution_end" &&
        (event as EngineToolExecutionEvent).isError,
    ),
  ).toBe(true);
}, 20000);
