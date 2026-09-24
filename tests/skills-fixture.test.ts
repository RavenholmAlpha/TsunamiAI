import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, it } from "vitest";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";

const exec = promisify(execFile);
let root: string;
let dataDir: string;
let projectRoot: string;
let store: RuntimeStore;
let manager: SkillsManager;

async function writeSkill(
  directory: string,
  name: string,
  description: string,
  body: string,
): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, "SKILL.md"),
    ["---", "name: " + name, "description: " + description, "---", body].join(
      "\n",
    ),
    "utf8",
  );
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-skills-"));
  dataDir = path.join(root, "data");
  projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  store = new RuntimeStore(dataDir);
  manager = new SkillsManager(store, dataDir);
});
afterEach(async () => {
  store.close();
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
});

describe("SkillsManager real fixtures", () => {
  it("keeps disabled state after reindex and blocks manual load and script execution", async () => {
    const source = path.join(root, "source-skill");
    await writeSkill(
      source,
      "repo-audit",
      "Inspect a repository",
      "Audit instructions.",
    );
    await fs.mkdir(path.join(source, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(source, "scripts", "run.cjs"),
      "process.stdout.write('real script');",
    );
    const installed = await manager.installLocal(source, "global");
    const summary = installed.find((skill) => skill.name === "repo-audit");
    assert.ok(summary);
    await manager.toggle(summary.id, false);
    const indexed = await manager.discover();
    assert.equal(
      indexed.find((skill) => skill.id === summary.id)?.enabled,
      false,
    );
    await assert.rejects(manager.load("repo-audit"), /disabled/);
    await assert.rejects(
      manager.runScript("repo-audit", "scripts/run.cjs"),
      /disabled/,
    );
  });

  it("loads body and references on demand and executes a real script", async () => {
    const source = path.join(root, "script-skill");
    await writeSkill(
      source,
      "script-skill",
      "Run a local fixture",
      "Read references/details.txt when needed.",
    );
    await fs.mkdir(path.join(source, "references"), { recursive: true });
    await fs.mkdir(path.join(source, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(source, "references", "details.txt"),
      "fixture reference",
      "utf8",
    );
    await fs.writeFile(
      path.join(source, "scripts", "run.cjs"),
      "const fs=require('fs'); fs.writeFileSync('result.txt', process.env.SKILL_FIXTURE); process.stdout.write('done');",
      "utf8",
    );
    await manager.installLocal(source, "project", projectRoot);
    const loaded = await manager.load("script-skill", projectRoot);
    assert.equal(loaded.content, "Read references/details.txt when needed.");
    assert.ok(loaded.references.includes("references/details.txt"));
    assert.equal(
      (
        await manager.readReference(
          "script-skill",
          "references/details.txt",
          projectRoot,
        )
      ).toString(),
      "fixture reference",
    );
    const result = await manager.runScript(
      "script-skill",
      "scripts/run.cjs",
      { env: { SKILL_FIXTURE: "real output" }, timeoutMs: 15_000 },
      projectRoot,
    );
    assert.equal(result.ok, true);
    assert.equal(result.stdout, "done");
    assert.equal(
      await fs.readFile(path.join(loaded.summary.path, "result.txt"), "utf8"),
      "real output",
    );
  });

  it("rejects local update when the installed skill has changed and keeps its content", async () => {
    const source = path.join(root, "update-source");
    await writeSkill(source, "edit-safe", "Update fixture", "Version one.");
    await manager.installLocal(source, "global");
    const installedFile = path.join(dataDir, "skills", "edit-safe", "SKILL.md");
    await fs.writeFile(
      installedFile,
      "---\nname: edit-safe\ndescription: Update fixture\n---\nLocal edit.",
      "utf8",
    );
    await writeSkill(source, "edit-safe", "Update fixture", "Version two.");
    await assert.rejects(
      manager.updateLocal(source, "global"),
      /local edits|conflict/i,
    );
    assert.match(await fs.readFile(installedFile, "utf8"), /Local edit/);
  });

  it("does not uninstall a skill from an external search path", async () => {
    const external = path.join(root, "external", "outside");
    await writeSkill(external, "outside", "External skill", "Protected.");
    manager.setSearchPaths([path.dirname(external)]);
    const indexed = await manager.discover();
    const skill = indexed.find((entry) => entry.name === "outside");
    assert.ok(skill);
    await assert.rejects(
      manager.uninstall(skill.id),
      /managed|external|uninstall/i,
    );
    assert.equal(
      await fs
        .readFile(path.join(external, "SKILL.md"), "utf8")
        .then((x) => x.includes("Protected.")),
      true,
    );
  });

  it("installs only selected Git subdirectory at a pinned commit", async () => {
    const repo = path.join(root, "fixture-repo");
    await fs.mkdir(repo);
    await exec("git", ["init", "-q"], { cwd: repo });
    await exec("git", ["config", "user.email", "fixture@example.invalid"], {
      cwd: repo,
    });
    await exec("git", ["config", "user.name", "Skills fixture"], { cwd: repo });
    await writeSkill(
      path.join(repo, "skills", "selected"),
      "selected-git",
      "Selected Git skill",
      "Pinned version.",
    );
    await writeSkill(
      path.join(repo, "skills", "other"),
      "other-git",
      "Other Git skill",
      "Should not install.",
    );
    await exec("git", ["add", "."], { cwd: repo });
    await exec("git", ["commit", "-qm", "first"], { cwd: repo });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repo });
    const pinned = stdout.trim();
    await writeSkill(
      path.join(repo, "skills", "selected"),
      "selected-git",
      "Selected Git skill",
      "Newer version.",
    );
    await exec("git", ["add", "."], { cwd: repo });
    await exec("git", ["commit", "-qm", "second"], { cwd: repo });
    const result = await manager.installGit(
      pathToFileUrl(repo),
      pinned,
      "global",
      undefined,
      "skills/selected",
    );
    assert.ok(result.some((entry) => entry.name === "selected-git"));
    assert.equal(
      result.some((entry) => entry.name === "other-git"),
      false,
    );
    const loaded = await manager.load("selected-git");
    assert.equal(loaded.content, "Pinned version.");
    assert.match(loaded.summary.source, /git/i);
  });

  it("cancels a running script and reports cancellation without a fake success", async () => {
    const source = path.join(root, "cancel-skill");
    await writeSkill(
      source,
      "cancel-skill",
      "Cancel a script",
      "The script should be cancellable.",
    );
    await fs.mkdir(path.join(source, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(source, "scripts", "wait.cjs"),
      "setTimeout(() => process.stdout.write('late'), 5000);",
      "utf8",
    );
    await manager.installLocal(source, "global");
    const controller = new AbortController();
    const run = manager.runScript("cancel-skill", "scripts/wait.cjs", {
      signal: controller.signal,
      timeoutMs: 15_000,
    });
    setTimeout(() => controller.abort(), 50);
    const result = await run;
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(result.timedOut, false);
  });
});

function pathToFileUrl(value: string): string {
  return new URL(
    "file:///" + value.replaceAll("\\", "/").replace(/^([A-Za-z]):/, "$1:"),
  ).toString();
}
