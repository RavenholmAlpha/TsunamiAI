import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { findBuiltinSkillsRoot } from "../src/runtime/skills.js";
import { buildSystemPrompt } from "../src/runtime/system-prompt.js";

const roots: string[] = [];
const servers: http.Server[] = [];
const adapters: EngineAdapter[] = [];

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of roots.splice(0)) {
    try {
      await fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    } catch {
      // Windows may hold the dir briefly after Engine exits; harmless.
    }
  }
});

/** Provider that records every request body Engine sends upstream. */
async function recordingProvider(sink: string[]): Promise<string> {
  const server = http.createServer((request, response) => {
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(404);
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      sink.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ack" }, finish_reason: "stop" }] })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address !== "object")
    throw new Error("recording provider did not bind");
  return `http://127.0.0.1:${address.port}/v1`;
}

async function runWith(options: {
  systemPrompt: string;
  skillPaths?: string[];
}): Promise<string[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-sysprompt-"));
  roots.push(dir);
  const projectRoot = path.join(dir, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  const bodies: string[] = [];
  const baseUrl = await recordingProvider(bodies);
  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
    agentDir: path.join(dir, "agent"),
    model: {
      protocol: "openai-chat",
      baseUrl,
      modelId: "fixture",
      apiKey: "fixture",
    },
    persistSession: false,
    approveProject: true,
    systemPrompt: options.systemPrompt,
    ...(options.skillPaths ? { skillPaths: options.skillPaths } : {}),
  });
  adapters.push(adapter);
  expect(adapter.status.available, adapter.status.reason).toBe(true);
  const result = await adapter.run({ message: "ping", timeoutMs: 60_000 });
  expect(result.accepted, result.error).toBe(true);
  return bodies;
}

describe("TSUNAMI system prompt reaches the model", () => {
  it("sends the capability briefing upstream", async () => {
    const prompt = buildSystemPrompt({
      cwd: "C:/work/app",
      mode: "execute",
      rules: "Rules from AGENTS.md:\nNever commit without asking.",
    });
    const bodies = await runWith({ systemPrompt: prompt });
    const sent = bodies.find((body) => body.includes("You are TSUNAMI"));
    expect(sent, "Engine forwarded the system prompt upstream").toBeDefined();
    // The agent must be told which tools exist and how to report.
    expect(sent).toContain("Prefer edit for targeted changes");
    expect(sent).toContain("git diff");
    expect(sent).toContain("Never commit without asking.");
    expect(sent).toMatch(/read that SKILL/);
  }, 120_000);

  it("carries the built-in skills to the model with loadable locations", async () => {
    const builtin = findBuiltinSkillsRoot();
    expect(builtin, "built-in skills ship with the app").toBeDefined();
    const skillPaths = [
      path.join(builtin as string, "vault-collaboration"),
      path.join(builtin as string, "verification-discipline"),
    ];
    const bodies = await runWith({
      systemPrompt: buildSystemPrompt({ cwd: "C:/w", mode: "execute" }),
      skillPaths,
    });
    const sent = bodies.find((body) => body.includes("available_skills"));
    // Engine injects name + description + absolute location. The description is
    // what makes the model pick the skill, and the location is what makes it
    // loadable, so both must actually arrive.
    expect(sent, "Engine injected the skills block").toBeDefined();
    expect(sent).toContain("vault-collaboration");
    expect(sent).toContain("verification-discipline");
    expect(sent).toMatch(/VAULT shared memory|inherit other agents/);
    expect(sent).toContain("SKILL.md");
  }, 120_000);

  it("withholds the editing tool briefing in plan mode", async () => {
    const bodies = await runWith({
      systemPrompt: buildSystemPrompt({ cwd: "C:/w", mode: "plan" }),
    });
    const sent = bodies.find((body) => body.includes("You are TSUNAMI"));
    expect(sent).toBeDefined();
    expect(sent).toMatch(/Plan mode is active/);
    expect(sent).not.toContain("- read_file / write_file act on paths");
  }, 120_000);
});
