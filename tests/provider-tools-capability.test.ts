import fs from "node:fs/promises";
import http from "node:http";
import { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { GitService } from "../src/runtime/git.js";
import { RuntimeHost } from "../src/runtime/host.js";

it("honors provider tools=false through AgentEngine and sends a plain chat request", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-no-tools-provider-"),
  );
  let bodyText = "";
  let markRequestSeen!: () => void;
  const requestSeen = new Promise<void>((resolve) => {
    markRequestSeen = resolve;
  });
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodyText = Buffer.concat(chunks).toString("utf8");
      markRequestSeen();
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Plain response" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(path.join(root, "data"));
  const git = new GitService();
  const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
  client.onEvent((event) => events.push(event));
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    expect(
      (
        await git.run(root, [
          "config",
          "filter.fixture.clean",
          "missing-filter-executable",
        ])
      ).ok,
    ).toBe(true);
    await fs.writeFile(
      path.join(root, ".gitattributes"),
      "*.fixture filter=fixture\\n",
    );
    await fs.writeFile(path.join(root, "tracked.fixture"), "raw bytes\\n");
    await host.start();
    const project = (await client.request("createProject", {
      rootPath: root,
      name: "No tools",
    })) as { id: string };
    const session = (await client.request("createSession", {
      projectId: project.id,
      title: "Plain chat",
    })) as { id: string };
    await client.request("saveProvider", {
      id: "plain",
      name: "Plain",
      protocol: "openai-chat",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      modelId: "fixture",
      apiKey: "synthetic-fixture-key",
      tools: false,
    });
    await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "Answer without tools",
      mode: "execute",
      permissionMode: "auto",
    });
    await Promise.race([
      requestSeen,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Provider request not received")),
          25_000,
        ),
      ),
    ]);
    const requestBody = JSON.parse(bodyText) as Record<string, unknown>;
    expect(requestBody.tools).toBeUndefined();
    expect(JSON.stringify(requestBody.messages)).toContain(
      "Answer without tools",
    );
    const system = String(
      (requestBody.messages as Array<{ role: string; content: string }>).find(
        (message) => message.role === "system",
      )?.content,
    );
    expect(system).toContain("<tools>\n(none)");
    expect(system).not.toContain("Prefer edit for targeted changes");
    let completed = false;
    for (let i = 0; i < 100; i++) {
      const snapshot = (await client.request("snapshot")) as {
        runs: Array<{ sessionId: string; status: string }>;
        messages: Array<{ sessionId: string; role: string; text: string }>;
      };
      completed = snapshot.runs.some(
        (run) => run.sessionId === session.id && run.status === "succeeded",
      );
      if (completed) {
        expect(
          snapshot.messages.some(
            (message) =>
              message.sessionId === session.id &&
              message.role === "assistant" &&
              message.text.includes("Plain response"),
          ),
        ).toBe(true);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(completed).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "git.snapshot.filters_bypassed" &&
          event.payload.reason ===
            "Raw-byte checkpoint capture and restore bypass configured Git clean/process/smudge filters.",
      ),
    ).toBe(true);
  } finally {
    client.close();
    await host.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 45_000);
