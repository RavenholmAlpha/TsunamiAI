import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A project with one session on a real Engine that talks to a local model. */
async function conversation() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-folder-"));
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      requests.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "ack" }, finish_reason: "stop" }],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as { port: number };
  const project = path.join(root, "Project");
  await fs.mkdir(project);
  /** Run one turn and return what the model was sent. */
  const turn = async (projectRoot: string, message: string) => {
    const adapter = new EngineAdapter({
      projectRoot,
      engineRoot: path.resolve("engine"),
      model: {
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "fixture",
        apiKey: "fixture",
      },
      sessionDir: path.join(root, "sessions"),
      sessionId: "sess_folder",
      persistSession: true,
    });
    try {
      const result = await adapter.run({ message, timeoutMs: 60_000 });
      expect(result.settled, result.error).toBe(true);
    } finally {
      await adapter.dispose();
    }
    return requests.at(-1);
  };
  return { root, project, turn };
}

describe("a session whose project folder got another name", () => {
  it("continues after the folder was moved and a link left in its place", async () => {
    const { root, project, turn } = await conversation();
    await turn(project, "FIRST_TURN");
    await fs.rename(project, path.join(root, "moved"));
    await fs.symlink(
      path.join(root, "moved"),
      project,
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(await turn(project, "SECOND_TURN")).toContain("FIRST_TURN");
    expect(await fs.readdir(path.join(root, "sessions"))).toHaveLength(1);
  }, 120_000);

  it("continues after only the case of the folder name changed", async (context) => {
    const { root, project, turn } = await conversation();
    await turn(project, "FIRST_TURN");
    await fs.rename(project, path.join(root, "PROJECT"));
    // The project is still known by its old name.
    await fs.access(project).catch(() => context.skip());
    expect(await turn(project, "SECOND_TURN")).toContain("FIRST_TURN");
  }, 120_000);
});
