import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { SCI_READONLY_TOOLS } from "../src/runtime/sci/sci-policy.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

interface RequestBody {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function: { name: string } }>;
}

async function fixture(restricted = false, role = "explore") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-host-"));
  roots.push(root);
  if (restricted) {
    const roles = path.join(root, ".tsunami", "agents");
    await fs.mkdir(roles, { recursive: true });
    await fs.writeFile(
      path.join(roles, "reader.md"),
      "---\nname: reader\ndescription: Read one file\ntools: read\nisolation: shared\n---\nInspect only.",
    );
  }
  let childBody: RequestBody | undefined;
  let childResponse: http.ServerResponse | undefined;
  let seeChild!: () => void;
  let closeChild!: () => void;
  const childSeen = new Promise<void>((resolve) => {
    seeChild = resolve;
  });
  const childClosed = new Promise<void>((resolve) => {
    closeChild = resolve;
  });
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(
        Buffer.concat(chunks).toString("utf8"),
      ) as RequestBody;
      const child = body.messages.some(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("CHILD_TASK_MARKER"),
      );
      if (child) {
        childBody = body;
        childResponse = response;
        response.once("close", closeChild);
        seeChild();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const delta = body.messages.some((message) => message.role === "tool")
        ? { content: "Parent complete" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "child-call",
                type: "function",
                function: {
                  name: "agent",
                  arguments: JSON.stringify({
                    description: "Child fixture",
                    prompt: "CHILD_TASK_MARKER",
                    subagent_type: restricted ? "reader" : role,
                  }),
                },
              },
            ],
          };
      response.end(
        `data: ${JSON.stringify({
          choices: [
            {
              delta,
              finish_reason: "tool_calls" in delta ? "tool_calls" : "stop",
            },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Server missing");
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
  const client = new HostClient(dataDir);
  await host.start();
  const project = (await client.request("createProject", {
    rootPath: root,
    name: "Subagent fixture",
  })) as { id: string };
  const parent = (await client.request("createSession", {
    projectId: project.id,
    title: "Parent",
  })) as { id: string };
  await client.request("saveProvider", {
    id: "subagent-fixture",
    name: "Subagent fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    modelId: "fixture",
    apiKey: "fixture",
    tools: true,
  });
  await client.request("sendMessage", {
    sessionId: parent.id,
    prompt: "Use an agent to inspect the project.",
    mode: "execute",
    permissionMode: "auto",
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    await host.stop();
    stopped = true;
  };
  return {
    host,
    client,
    childSeen,
    childClosed,
    stop,
    get childBody() {
      return childBody;
    },
    async cleanup() {
      childResponse?.destroy();
      client.close();
      await stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Child request did not settle")),
          20_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe("Host subagent lifecycle", () => {
  it("launches the verifier with read-only tools and evidence-review instructions", async () => {
    const env = await fixture(false, "verifier");
    try {
      await bounded(env.childSeen);
      const names =
        env.childBody?.tools?.map((tool) => tool.function.name) ?? [];
      expect(names).toContain("read");
      for (const name of names)
        expect([
          "read",
          "grep",
          "find",
          "ls",
          "vault_snapshot",
          "vault_search",
          "vault_list_leases",
          ...SCI_READONLY_TOOLS,
        ]).toContain(name);
      const messages = JSON.stringify(env.childBody?.messages);
      expect(messages).toContain("independent read-only verification");
      expect(messages).toContain("Remaining Verification");
      expect(messages).toContain("you cannot execute tests in this role");
    } finally {
      await env.cleanup();
    }
  }, 45_000);

  it("closes the child Engine connection when its run is cancelled through IPC", async () => {
    const env = await fixture();
    try {
      await bounded(env.childSeen);
      const child = env.host.store
        .listSessions()
        .find((session) => session.parentSessionId);
      const run = env.host.store
        .listRuns()
        .find((candidate) => candidate.sessionId === child?.id);
      if (!run) throw new Error("Child run missing");
      await env.client.request("abortRun", { runId: run.id });
      await bounded(env.childClosed);
      expect(env.host.store.getRun(run.id)?.status).toBe("cancelled");
    } finally {
      await env.cleanup();
    }
  }, 45_000);

  it("closes child Engine connections before Host shutdown returns", async () => {
    const env = await fixture();
    try {
      await bounded(env.childSeen);
      env.client.close();
      await env.stop();
      await bounded(env.childClosed);
    } finally {
      await env.cleanup();
    }
  }, 20_000);

  it("offers only the custom role allowlist to the child model", async () => {
    const env = await fixture(true);
    try {
      await bounded(env.childSeen);
      expect(env.childBody?.tools?.map((tool) => tool.function.name)).toEqual([
        "read",
      ]);
    } finally {
      await env.cleanup();
    }
  }, 20_000);
});
