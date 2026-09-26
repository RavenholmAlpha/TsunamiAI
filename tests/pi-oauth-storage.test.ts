import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { PiAdapter } from "../src/runtime/pi-adapter.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

it("keeps Pi OAuth auth.json outside the persistent session directory", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pi-oauth-"));
  roots.push(root);
  const sessionDir = path.join(root, "persistent-sessions");
  const adapter = new PiAdapter({
    projectRoot: root,
    sessionDir,
    model: {
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5.6-luna",
      oauthCredential: {
        type: "oauth",
        access: "private-access",
        refresh: "private-refresh",
        expires: Date.now() + 3600000,
      },
    },
  });
  await (
    adapter as unknown as { ensureStarted(): Promise<void> }
  ).ensureStarted();
  const prepared = await (
    adapter as unknown as { prepareAgentDir(): Promise<{ path: string }> }
  ).prepareAgentDir();
  expect(prepared.path).not.toBe(sessionDir);
  await expect(fs.stat(sessionDir)).resolves.toBeDefined();
  expect(
    await fs.readFile(path.join(prepared.path, "auth.json"), "utf8"),
  ).toContain("private-access");
  await adapter.dispose();
  await expect(fs.stat(prepared.path)).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    fs.stat(path.join(sessionDir, "auth.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});
