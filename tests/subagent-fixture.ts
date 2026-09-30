import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach } from "vitest";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { RunStarter } from "../src/runtime/subagent-service.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";

const exec = promisify(execFile);
const roots: string[] = [];
const closers: Array<() => void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec(
    process.platform === "win32" ? "git.exe" : "git",
    args,
    { cwd },
  );
  return stdout;
}

export async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-subagent-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  await fs.mkdir(repo, { recursive: true });
  await git(repo, ["init", "-q"]);
  await git(repo, ["config", "user.email", "tsunami@example.invalid"]);
  await git(repo, ["config", "user.name", "TSUNAMI fixture"]);
  // Keep byte-exact checkouts regardless of the host's global autocrlf.
  await git(repo, ["config", "core.autocrlf", "false"]);
  await fs.writeFile(path.join(repo, "README.md"), "fixture\n", "utf8");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-qm", "initial"]);
  const dataDir = path.join(root, "data");
  const store = new RuntimeStore(dataDir);
  const vault = new VaultAdapter(dataDir);
  closers.push(() => {
    store.close();
    vault.close();
  });
  const parent = store.createProject({ rootPath: repo, name: "Parent" });
  const parentSession = store.createSession(parent.id, "Parent");
  const coordinator = new MultiAgentCoordinator(
    store,
    new SecretStore(dataDir),
    vault,
    new SkillsManager(store, dataDir),
    dataDir,
    () => undefined,
  );
  return { store, dataDir, repo, parent, parentSession, coordinator };
}

/** Runs finish on their own; `edit` runs in the child's workspace first. */
export function fakeRuns(
  store: RuntimeStore,
  answer = "done",
  edit?: (cwd: string) => Promise<void>,
): RunStarter {
  return {
    start(sessionId, prompt) {
      store.addMessage(sessionId, "user", prompt);
      const run = store.createRun(sessionId);
      const session = store.getSession(sessionId);
      const cwd = store
        .listProjects()
        .find((project) => project.id === session?.projectId)?.rootPath;
      setTimeout(async () => {
        if (edit && cwd) await edit(cwd);
        store.addMessage(sessionId, "assistant", answer);
        store.updateRun(run.id, "succeeded");
      }, 10);
      return { runId: run.id };
    },
    async abort(runId) {
      store.updateRun(runId, "cancelled");
    },
  };
}
