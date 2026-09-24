import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AttachmentService } from "../src/runtime/attachments.js";
import { GitService } from "../src/runtime/git.js";
import { PluginManager } from "../src/runtime/plugins.js";
import { RuntimeStore } from "../src/runtime/store.js";

const run = promisify(execFile);
const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-workflow-"));
const repo = path.join(root, "repo");
await fs.mkdir(repo, { recursive: true });
const store = new RuntimeStore(path.join(root, "data"));
try {
  await run("git", ["init", "-q"], { cwd: repo });
  await run("git", ["config", "user.email", "tsunami@example.invalid"], {
    cwd: repo,
  });
  await run("git", ["config", "user.name", "TSUNAMI fixture"], { cwd: repo });
  const file = path.join(repo, "file.txt");
  await fs.writeFile(file, "before\n", "utf8");
  await run("git", ["add", "file.txt"], { cwd: repo });
  await run("git", ["commit", "-qm", "initial"], { cwd: repo });
  const project = store.createProject({ rootPath: repo, name: "Git fixture" });
  const git = new GitService();
  await fs.writeFile(file, "after\n", "utf8");
  const checkpoint = await git.checkpoint(repo, "edit");
  assert.equal(checkpoint.ok, true);
  await git.revertCheckpoint(repo, checkpoint.message);
  assert.equal(
    (await fs.readFile(file, "utf8")).replace(/\r\n/g, "\n"),
    "before\n",
  );
  const worktreePath = path.join(root, "worktree");
  const worktree = await git.createWorktree(
    repo,
    worktreePath,
    `tsunami-fixture-${Date.now()}`,
  );
  assert.equal(
    (await fs.readFile(path.join(worktree.path, "file.txt"), "utf8")).replace(
      /\r\n/g,
      "\n",
    ),
    "before\n",
  );
  assert.equal((await git.removeWorktree(repo, worktree.path, true)).ok, true);
  const attachmentSource = path.join(root, "report.txt");
  await fs.writeFile(attachmentSource, "report", "utf8");
  const attachment = await new AttachmentService(
    store,
    path.join(root, "data"),
  ).save({ sourcePath: attachmentSource, projectId: project.id });
  assert.equal(attachment.sizeBytes, 6);
  const pluginSource = path.join(root, "plugin");
  await fs.mkdir(pluginSource, { recursive: true });
  await fs.writeFile(
    path.join(pluginSource, "plugin.json"),
    JSON.stringify({
      id: "fixture-report",
      name: "Fixture report",
      version: "1.0.0",
      entry: "index.cjs",
    }),
    "utf8",
  );
  await fs.writeFile(
    path.join(pluginSource, "index.cjs"),
    "exports.run = ({ input }) => ({ report: String(input), ok: true });",
    "utf8",
  );
  const plugins = new PluginManager(store, path.join(root, "data"));
  await plugins.installLocal(pluginSource);
  assert.deepEqual(
    await plugins.invoke("fixture-report", { input: "selected" }),
    { report: "selected", ok: true },
  );
  const schedule = store.createSchedule({
    projectId: project.id,
    name: "Fixture schedule",
    intervalMs: 1000,
    template: "run fixture",
  });
  await new Promise((resolve) => setTimeout(resolve, 1_100));
  const due = store.dueSchedules();
  assert.equal(
    due.some((item) => item.id === schedule.id),
    true,
  );
  assert.equal(store.claimScheduleRun(schedule.id, schedule.nextRunAt), true);
  console.log(
    JSON.stringify({
      ok: true,
      checkpoint: checkpoint.message,
      worktree: worktree.path,
      attachment: attachment.id,
      plugin: "fixture-report",
      schedule: schedule.id,
    }),
  );
} finally {
  store.close();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
