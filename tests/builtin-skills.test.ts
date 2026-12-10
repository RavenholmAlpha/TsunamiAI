import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findBuiltinSkillsRoot, SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import {
  buildSystemPrompt,
  estimateSystemPromptTokens,
} from "../src/runtime/system-prompt.js";

const roots: string[] = [];
const stores: RuntimeStore[] = [];
const savedEnv = process.env.TSUNAMI_BUILTIN_SKILLS;

afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  if (savedEnv === undefined) delete process.env.TSUNAMI_BUILTIN_SKILLS;
  else process.env.TSUNAMI_BUILTIN_SKILLS = savedEnv;
  for (const dir of roots.splice(0))
    await fs.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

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

async function newManager(): Promise<{
  manager: SkillsManager;
  projectRoot: string;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-builtin-"));
  roots.push(dir);
  const dataDir = path.join(dir, "data");
  const projectRoot = path.join(dir, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  const store = new RuntimeStore(dataDir);
  stores.push(store);
  return { manager: new SkillsManager(store, dataDir), projectRoot };
}

describe("built-in skills", () => {
  it("ships skills that parse and describe when to load them", async () => {
    // The real shipped directory, not a fixture: invalid frontmatter here
    // would silently drop the skill from every run.
    const builtin = findBuiltinSkillsRoot();
    expect(builtin).toBeDefined();
    const { manager, projectRoot } = await newManager();
    process.env.TSUNAMI_BUILTIN_SKILLS = builtin as string;
    const found = await manager.discover(projectRoot);
    const names = found.map((skill) => skill.name);
    for (const expected of [
      "vault-collaboration",
      "verification-discipline",
      "windows-project-commands",
    ])
      expect(names).toContain(expected);
    // Engine selects a skill by its description, so it must say when to load it.
    for (const skill of found.filter((item) => item.source === "builtin")) {
      expect(skill.description.length).toBeGreaterThan(40);
      expect(skill.description.toLowerCase()).toMatch(/load|call|use|when/);
      expect(skill.enabled).toBe(true);
    }
    expect(manager.getDiagnostics().filter((d) => d.type === "error")).toEqual(
      [],
    );
  });

  it("lets a project skill override a built-in of the same name", async () => {
    const { manager, projectRoot } = await newManager();
    const fake = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-fakebi-"));
    roots.push(fake);
    await writeSkill(
      path.join(fake, "verification-discipline"),
      "verification-discipline",
      "Built-in copy that must lose the collision.",
      "builtin body",
    );
    process.env.TSUNAMI_BUILTIN_SKILLS = fake;
    await writeSkill(
      path.join(projectRoot, ".tsunami", "skills", "verification-discipline"),
      "verification-discipline",
      "Project override that must win the collision.",
      "project body",
    );
    await manager.discover(projectRoot);
    const loaded = await manager.load("verification-discipline", projectRoot);
    expect(loaded.content).toContain("project body");
    expect(loaded.summary.scope).toBe("project");
  });

  it("treats a missing built-in directory as no skills, not an error", async () => {
    const { manager, projectRoot } = await newManager();
    process.env.TSUNAMI_BUILTIN_SKILLS = path.join(
      os.tmpdir(),
      "tsunami-absent-dir",
    );
    const found = await manager.discover(projectRoot);
    expect(found.filter((skill) => skill.source === "builtin")).toEqual([]);
    expect(manager.getDiagnostics().filter((d) => d.type === "error")).toEqual(
      [],
    );
  });
});

describe("system prompt", () => {
  it("tells the agent how to act on the injected skills block", () => {
    const prompt = buildSystemPrompt({ cwd: "C:/work/app", mode: "execute" });
    expect(prompt).toContain("C:/work/app");
    // Engine injects <available_skills> with locations; the prompt must point at it
    // rather than repeat a path-less inventory.
    expect(prompt).toContain("<available_skills>");
    expect(prompt).toMatch(/read that SKILL\.md/i);
    expect(prompt).toMatch(/verified/i);
  });

  it("describes the editing tools only when they are registered", () => {
    const execute = buildSystemPrompt({ cwd: "C:/w", mode: "execute" });
    expect(execute).toContain("Prefer edit");
    expect(execute).toContain("git diff");
    expect(execute).not.toContain("write_file");
    expect(execute).not.toContain("run_command");
    const plan = buildSystemPrompt({ cwd: "C:/w", mode: "plan" });
    expect(plan).not.toContain("Prefer edit");
    expect(plan).toMatch(/Do not modify files/i);
  });

  it("carries project rules through unchanged", () => {
    const prompt = buildSystemPrompt({
      cwd: "C:/w",
      mode: "execute",
      rules: "Rules from AGENTS.md:\nNever commit without asking.",
    });
    expect(prompt).toContain("Never commit without asking.");
  });

  it("estimates tokens from the prompt the agent actually receives", () => {
    const input = { cwd: "C:/w", mode: "execute" as const };
    expect(estimateSystemPromptTokens(input)).toBe(
      Math.ceil(buildSystemPrompt(input).length / 4),
    );
    // A stale copied literal would not grow with the real prompt.
    expect(estimateSystemPromptTokens(input)).toBeGreaterThan(40);
  });
});
