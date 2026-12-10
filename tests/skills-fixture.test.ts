import assert from "node:assert/strict";
import childProcess, { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import {
  MAX_SKILL_DISCOVERY_DEPTH,
  MAX_SKILL_FILE_BYTES,
  SkillsManager,
} from "../src/runtime/skills.js";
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
  it.each(["before", "during"] as const)(
    "preserves installed links added %s update preparation",
    async (timing) => {
      const source = path.join(root, "link-update-source");
      await writeSkill(source, "link-update", "Fixture", "Original body.");
      await manager.installLocal(source, "global");
      const installed = path.join(dataDir, "skills", "link-update");
      const external = path.join(root, "link-update-external");
      await fs.mkdir(external);
      await fs.writeFile(path.join(external, "keep.txt"), "Protected");
      const link = path.join(installed, "user-link");
      const addLink = () =>
        fs.symlink(
          external,
          link,
          process.platform === "win32" ? "junction" : "dir",
        );
      await writeSkill(source, "link-update", "Fixture", "New body.");
      if (timing === "before") await addLink();
      const originalCopy = fs.cp.bind(fs);
      const copy = vi
        .spyOn(fs, "cp")
        .mockImplementationOnce(async (from, to, options) => {
          await originalCopy(from, to, options);
          if (timing === "during") await addLink();
        });
      try {
        await assert.rejects(
          manager.updateLocal(source, "global"),
          /symbolic link/,
        );
        assert.equal(copy.mock.calls.length, timing === "before" ? 0 : 1);
      } finally {
        copy.mockRestore();
      }
      assert.equal((await fs.lstat(link)).isSymbolicLink(), true);
      assert.match(
        await fs.readFile(path.join(installed, "SKILL.md"), "utf8"),
        /Original body/,
      );
      assert.equal(
        await fs.readFile(path.join(external, "keep.txt"), "utf8"),
        "Protected",
      );
      assert.equal(
        (await fs.readdir(path.dirname(installed))).some(
          (name) =>
            name.startsWith("link-update.staging-") ||
            name.startsWith("link-update.previous-"),
        ),
        false,
      );
    },
  );

  it("preserves installed edits made while an update is being staged", async () => {
    const source = path.join(root, "update-race-source");
    await writeSkill(source, "update-race", "Fixture", "Original body.");
    await manager.installLocal(source, "global");
    const installed = path.join(dataDir, "skills", "update-race");
    const metadataBefore = await fs.readFile(
      path.join(installed, ".tsunami-source.json"),
      "utf8",
    );
    await writeSkill(source, "update-race", "Fixture", "New source body.");
    const originalCopy = fs.cp.bind(fs);
    const copy = vi
      .spyOn(fs, "cp")
      .mockImplementationOnce(async (from, to, options) => {
        await originalCopy(from, to, options);
        await fs.appendFile(
          path.join(installed, "SKILL.md"),
          "\nUser edit during staging.",
        );
      });
    try {
      await assert.rejects(
        manager.updateLocal(source, "global"),
        /changed during update preparation/,
      );
    } finally {
      copy.mockRestore();
    }
    const content = await fs.readFile(path.join(installed, "SKILL.md"), "utf8");
    assert.match(content, /Original body/);
    assert.match(content, /User edit during staging/);
    assert.doesNotMatch(content, /New source body/);
    assert.equal(
      await fs.readFile(path.join(installed, ".tsunami-source.json"), "utf8"),
      metadataBefore,
    );
    const entries = await fs.readdir(path.dirname(installed));
    assert.equal(
      entries.some(
        (name) =>
          name.startsWith("update-race.staging-") ||
          name.startsWith("update-race.previous-"),
      ),
      false,
    );
  });

  it.each(["copy", "metadata"] as const)(
    "cleans failed Git skill %s and permits retry",
    async (failure) => {
      const repo = path.join(root, "retry-repo");
      const source = path.join(repo, "skill");
      await writeSkill(
        source,
        "git-retry",
        "Retry fixture",
        "Complete content.",
      );
      await exec("git", ["init", "-q"], { cwd: repo });
      await exec("git", ["add", "."], { cwd: repo });
      await exec(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "-qm",
          "fixture",
        ],
        { cwd: repo },
      );
      const { stdout } = await exec("git", ["rev-parse", "HEAD"], {
        cwd: repo,
      });
      const destination = path.join(dataDir, "skills", "git-retry");
      const originalWrite = fs.writeFile.bind(fs);
      const fault =
        failure === "copy"
          ? vi.spyOn(fs, "cp").mockImplementationOnce(async () => {
              await originalWrite(
                path.join(destination, "partial.txt"),
                "partial",
              );
              throw new Error("fixture copy failure");
            })
          : vi
              .spyOn(fs, "writeFile")
              .mockImplementation(async (target, data, options) => {
                if (
                  String(target) ===
                  path.join(destination, ".tsunami-source.json")
                )
                  throw new Error("fixture metadata failure");
                return originalWrite(target, data, options);
              });
      const install = () =>
        manager.installGit(
          pathToFileUrl(repo),
          stdout.trim(),
          "global",
          undefined,
          "skill",
        );
      try {
        await assert.rejects(install(), /fixture .* failure/);
        await assert.rejects(fs.access(destination));
        assert.deepEqual(
          await fs.readdir(path.join(dataDir, "skill-clones")),
          [],
        );
        assert.equal(
          store.listSkills().some((skill) => skill.name === "git-retry"),
          false,
        );
      } finally {
        fault.mockRestore();
      }
      assert.ok((await install()).some((skill) => skill.name === "git-retry"));
      await assert.rejects(install(), /already exists/);
      assert.match(
        await fs.readFile(path.join(destination, "SKILL.md"), "utf8"),
        /Complete content/,
      );
    },
  );

  it("removes its partial local install after copy failure and permits retry", async () => {
    const source = path.join(root, "partial-source");
    await writeSkill(source, "partial-install", "Fixture", "Complete body.");
    const destination = path.join(dataDir, "skills", "partial-install");
    const copy = vi.spyOn(fs, "cp").mockImplementationOnce(async () => {
      await fs.writeFile(path.join(destination, "partial.txt"), "partial");
      throw new Error("fixture copy failure");
    });
    try {
      await assert.rejects(
        manager.installLocal(source, "global"),
        /fixture copy failure/,
      );
      await assert.rejects(fs.access(destination));
      assert.equal(
        store.listSkills().some((skill) => skill.name === "partial-install"),
        false,
      );
    } finally {
      copy.mockRestore();
    }
    const installed = await manager.installLocal(source, "global");
    assert.ok(installed.some((skill) => skill.name === "partial-install"));
    assert.match(
      await fs.readFile(path.join(destination, "SKILL.md"), "utf8"),
      /Complete body/,
    );
    await assert.rejects(
      manager.installLocal(source, "global"),
      /already exists/,
    );
    assert.match(
      await fs.readFile(path.join(destination, "SKILL.md"), "utf8"),
      /Complete body/,
    );
  });

  it("refuses external script working-directory links and accepts internal aliases", async () => {
    const source = path.join(root, "cwd-source");
    await writeSkill(
      source,
      "cwd-fixture",
      "Working directory fixture",
      "Run locally.",
    );
    await fs.writeFile(
      path.join(source, "run.cjs"),
      "require('fs').writeFileSync('executed.txt', 'ok'); process.stdout.write(process.cwd());",
    );
    await manager.installLocal(source, "global");
    const loaded = await manager.load("cwd-fixture");
    const installed = loaded.summary.path;
    const outside = path.join(root, "outside-cwd");
    const inside = path.join(installed, "inside");
    await fs.mkdir(outside);
    await fs.mkdir(inside);
    const linkType = process.platform === "win32" ? "junction" : "dir";
    const externalLink = path.join(installed, "external");
    const internalLink = path.join(installed, "internal");
    await fs.symlink(outside, externalLink, linkType);
    await fs.symlink(inside, internalLink, linkType);
    await assert.rejects(
      manager.runScript("cwd-fixture", "run.cjs", { cwd: externalLink }),
      /escapes skill directory/,
    );
    await assert.rejects(fs.access(path.join(outside, "executed.txt")));
    await assert.rejects(
      manager.runScript("cwd-fixture", "run.cjs", {
        cwd: path.join(installed, "run.cjs"),
      }),
      /not a directory/,
    );
    const result = await manager.runScript("cwd-fixture", "run.cjs", {
      cwd: internalLink,
    });
    assert.equal(result.ok, true);
    assert.equal(result.cwd, await fs.realpath(inside));
    assert.equal(
      await fs.readFile(path.join(inside, "executed.txt"), "utf8"),
      "ok",
    );
  });

  it.each(["before", "during-load"] as const)(
    "does not spawn a skill cancelled %s preparation",
    async (timing) => {
      const source = path.join(root, "pre-cancel-source");
      await writeSkill(
        source,
        "pre-cancel",
        "Cancellation fixture",
        "Do not execute.",
      );
      await fs.writeFile(
        path.join(source, "run.cjs"),
        "require('fs').writeFileSync('executed.txt', 'unexpected');",
      );
      await manager.installLocal(source, "global");
      const controller = new AbortController();
      const originalLoad = manager.load.bind(manager);
      const load = vi
        .spyOn(manager, "load")
        .mockImplementation(async (...args) => {
          const loaded = await originalLoad(...args);
          if (timing === "during-load") controller.abort();
          return loaded;
        });
      const spawn = vi.spyOn(childProcess, "spawn");
      syncBuiltinESMExports();
      try {
        if (timing === "before") controller.abort();
        const result = await manager.runScript("pre-cancel", "run.cjs", {
          signal: controller.signal,
        });
        assert.equal(result.cancelled, true);
        assert.equal(result.ok, false);
        assert.equal(result.timedOut, false);
        assert.equal(result.exitCode, null);
        assert.equal(spawn.mock.calls.length, 0);
        await assert.rejects(
          fs.access(path.join(dataDir, "skills", "pre-cancel", "executed.txt")),
        );
      } finally {
        load.mockRestore();
        spawn.mockRestore();
        syncBuiltinESMExports();
      }
    },
  );

  it("bounds source discovery depth and leaves rejected installations untouched", async () => {
    const source = path.join(root, "deep-source");
    const boundary = path.join(
      source,
      ...Array.from({ length: MAX_SKILL_DISCOVERY_DEPTH }, () => "d"),
    );
    await writeSkill(
      path.join(boundary, "too-deep"),
      "deep-rejected",
      "Fixture",
      "Deep body.",
    );
    await assert.rejects(
      manager.installLocal(source, "global"),
      /discovery.*depth limit/,
    );
    await assert.rejects(
      fs.access(path.join(dataDir, "skills", "deep-rejected")),
    );
    assert.equal(
      store.listSkills().some((skill) => skill.name === "deep-rejected"),
      false,
    );
    await writeSkill(boundary, "depth-boundary", "Fixture", "Allowed body.");
    const installed = await manager.installLocal(source, "global");
    assert.ok(installed.some((skill) => skill.name === "depth-boundary"));
  });

  it("does not select skills through external or cyclic directory links", async () => {
    const source = path.join(root, "link-source");
    const outside = path.join(root, "outside-skill");
    await fs.mkdir(source);
    await writeSkill(
      outside,
      "outside-linked",
      "External fixture",
      "Private body.",
    );
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(outside, path.join(source, "external"), linkType);
    await fs.symlink(source, path.join(source, "loop"), linkType);
    await assert.rejects(
      manager.installLocal(source, "global"),
      /does not contain SKILL.md/,
    );
    await assert.rejects(
      fs.access(path.join(dataDir, "skills", "outside-linked")),
    );
    assert.equal(
      store.listSkills().some((skill) => skill.name === "outside-linked"),
      false,
    );
    assert.match(
      await fs.readFile(path.join(outside, "SKILL.md"), "utf8"),
      /Private body/,
    );

    await writeSkill(
      path.join(source, "nested", "real"),
      "nested-real",
      "Nested fixture",
      "Local body.",
    );
    const installed = await manager.installLocal(source, "global");
    assert.ok(installed.some((skill) => skill.name === "nested-real"));
    assert.equal(
      installed.some((skill) => skill.name === "outside-linked"),
      false,
    );
  });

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
      "const fs=require('fs'); fs.writeFileSync('result.txt', JSON.stringify({fixture:process.env.SKILL_FIXTURE,api:process.env.OPENAI_API_KEY,node:process.env.NODE_OPTIONS,lower:process.env.github_token})); process.stdout.write('done');",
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
      {
        env: {
          SKILL_FIXTURE: "real output",
          OPENAI_API_KEY: "synthetic-secret",
          NODE_OPTIONS: "--require=not-loaded.js",
          github_token: "synthetic-token",
        },
        timeoutMs: 15_000,
      },
      projectRoot,
    );
    assert.equal(result.ok, true);
    assert.equal(result.stdout, "done");
    assert.equal(
      await fs.readFile(path.join(loaded.summary.path, "result.txt"), "utf8"),
      '{"fixture":"real output"}',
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
    const spawn = vi.spyOn(childProcess, "spawn");
    syncBuiltinESMExports();
    vi.stubEnv("TSUNAMI_INSTALL_SECRET", "synthetic-install-secret");
    let result: Awaited<ReturnType<SkillsManager["installGit"]>>;
    try {
      result = await manager.installGit(
        pathToFileUrl(repo),
        pinned,
        "global",
        undefined,
        "skills/selected",
      );
      const calls = spawn.mock.calls.filter(([command]) => command === "git");
      assert.equal(calls.length, 3);
      for (const call of calls) {
        const options = call[2] as childProcess.SpawnOptions;
        assert.equal(options.env?.TSUNAMI_INSTALL_SECRET, undefined);
        assert.ok(options.env?.PATH || options.env?.Path);
        assert.equal(
          options.detached,
          process.platform === "win32" ? undefined : true,
        );
      }
    } finally {
      spawn.mockRestore();
      syncBuiltinESMExports();
      vi.unstubAllEnvs();
    }
    assert.ok(result.some((entry) => entry.name === "selected-git"));
    assert.equal(
      result.some((entry) => entry.name === "other-git"),
      false,
    );
    const loaded = await manager.load("selected-git");
    assert.equal(loaded.content, "Pinned version.");
    assert.match(loaded.summary.source, /git/i);
  });

  it("rejects oversized Git skill trees before managed copy and cleans the clone", async () => {
    const repo = path.join(root, "oversized-git-repo");
    await fs.mkdir(repo, { recursive: true });
    await exec("git", ["init", "-q"], { cwd: repo });
    await exec("git", ["config", "user.email", "fixture@example.invalid"], {
      cwd: repo,
    });
    await exec("git", ["config", "user.name", "Skills fixture"], { cwd: repo });
    const skill = path.join(repo, "skills", "large-skill");
    await writeSkill(skill, "large-git", "Large Git skill", "Budget fixture.");
    await fs.writeFile(
      path.join(skill, "payload.bin"),
      Buffer.alloc(MAX_SKILL_FILE_BYTES + 1),
    );
    await exec("git", ["add", "."], { cwd: repo });
    await exec("git", ["commit", "-qm", "large skill"], { cwd: repo });
    const { stdout } = await exec("git", ["rev-parse", "HEAD"], { cwd: repo });
    await assert.rejects(
      manager.installGit(
        pathToFileUrl(repo),
        stdout.trim(),
        "global",
        undefined,
        "skills/large-skill",
      ),
      /file exceeds/,
    );
    await assert.rejects(fs.access(path.join(dataDir, "skills", "large-git")));
    assert.deepEqual(await fs.readdir(path.join(dataDir, "skill-clones")), []);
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
