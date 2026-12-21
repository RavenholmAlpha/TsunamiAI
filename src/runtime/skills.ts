import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SkillSummary } from "../shared/contracts.js";
import { scrubbedEnv } from "./child-environment.js";
import {
  processTreeSpawnOptions,
  terminateProcessTree,
} from "./process-tree.js";

export { scrubbedEnv } from "./child-environment.js";

import type { RuntimeStore } from "./store.js";

export interface SkillDiagnostic {
  type: "warning" | "collision" | "error";
  message: string;
  path?: string;
  name?: string;
  winnerPath?: string;
  loserPath?: string;
}
export interface SkillManagerOptions {
  searchPaths?: string[];
}
export interface SkillScriptOptions {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}
export interface SkillScriptResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  cancelled: boolean;
  timedOut: boolean;
  command: string;
  cwd: string;
}
interface ParsedSkill {
  name: string;
  description: string;
  disableModelInvocation: boolean;
}
interface Candidate {
  summary: SkillSummary;
  metadata: ParsedSkill;
}
interface ManagedSkillMetadata {
  kind: "local" | "git";
  source: string;
  ref?: string;
  commit?: string;
  subdir?: string;
  digest: string;
}

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
export const MAX_SKILL_FILES = 2_000;
export const MAX_SKILL_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_SKILL_TOTAL_BYTES = 100 * 1024 * 1024;
const MAX_PROCESS_OUTPUT_BYTES = 1024 * 1024;
const MANAGED_FILE = ".tsunami-source.json";

/**
 * Locate the skills that ship with TSUNAMI itself.
 *
 * These teach the agent about capabilities it cannot discover by reading the
 * project: VAULT semantics, verification expectations, and this host's
 * native-module ABI switch. They are read-only inputs to discovery, so a
 * missing directory is not an error.
 */
export function findBuiltinSkillsRoot(): string | undefined {
  const isDirectory = (candidate: string): boolean =>
    fsSync.existsSync(candidate) && fsSync.statSync(candidate).isDirectory();
  // An explicit override is authoritative. Falling through to the search
  // candidates would quietly load the repository's own skills when the
  // override points somewhere else, hiding the misconfiguration.
  const override = process.env.TSUNAMI_BUILTIN_SKILLS;
  if (override) {
    const resolved = path.resolve(override);
    return isDirectory(resolved) ? resolved : undefined;
  }
  const candidates: string[] = [];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath)
    candidates.push(path.resolve(resourcesPath, "upstream", "skills"));
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const base of [process.cwd(), path.resolve(here, "..", ".."), here])
    candidates.push(path.join(base, "skills"));
  return candidates.find(isDirectory);
}

export class SkillsManager {
  private readonly configuredSearchPaths: string[];
  private diagnostics: SkillDiagnostic[] = [];

  constructor(
    private readonly store: RuntimeStore,
    private readonly dataDir: string,
    options: SkillManagerOptions = {},
  ) {
    this.configuredSearchPaths = [...(options.searchPaths ?? [])];
  }

  setSearchPaths(paths: string[]): void {
    this.configuredSearchPaths.splice(
      0,
      this.configuredSearchPaths.length,
      ...paths,
    );
  }
  getDiagnostics(): SkillDiagnostic[] {
    return this.diagnostics.map((item) => ({ ...item }));
  }

  async discover(
    projectRoot?: string,
    extraSearchPaths: string[] = [],
  ): Promise<SkillSummary[]> {
    this.diagnostics = [];
    const roots: Array<{
      root: string;
      scope: SkillSummary["scope"];
      source: string;
      priority: number;
    }> = [
      {
        root: path.join(this.dataDir, "skills"),
        scope: "global",
        source: "local",
        priority: 10,
      },
    ];
    // Built-ins sit at the lowest priority so a user or project skill with
    // the same name always wins the collision.
    const builtinRoot = findBuiltinSkillsRoot();
    if (builtinRoot)
      roots.push({
        root: builtinRoot,
        scope: "global",
        source: "builtin",
        priority: 5,
      });
    if (projectRoot) {
      roots.push({
        root: path.join(projectRoot, ".tsunami", "skills"),
        scope: "project",
        source: "project",
        priority: 30,
      });
      roots.push({
        root: path.join(projectRoot, ".agents", "skills"),
        scope: "project",
        source: "agents",
        priority: 25,
      });
    }
    for (const root of [...this.configuredSearchPaths, ...extraSearchPaths]) {
      roots.push({
        root,
        scope:
          projectRoot && isWithin(root, projectRoot) ? "project" : "global",
        source: "custom",
        priority: 15,
      });
    }

    const candidates: Candidate[] = [];
    for (const item of roots) {
      candidates.push(
        ...(await this.scanRoot(
          path.resolve(item.root),
          item.scope,
          item.source,
          item.priority,
        )),
      );
    }
    const byName = new Map<string, Candidate>();
    for (const candidate of candidates) {
      const existing = byName.get(candidate.metadata.name);
      if (existing) {
        const winner =
          priority(existing.summary, projectRoot) >=
          priority(candidate.summary, projectRoot)
            ? existing
            : candidate;
        const loser = winner === existing ? candidate : existing;
        this.diagnostics.push({
          type: "collision",
          message: "Skill name collision; the higher-priority source is active",
          name: candidate.metadata.name,
          winnerPath: winner.summary.path,
          loserPath: loser.summary.path,
        });
        byName.set(candidate.metadata.name, winner);
      } else {
        byName.set(candidate.metadata.name, candidate);
      }
    }
    // Store every discovered candidate so the UI can show collisions and let
    // users disable a specific source. Loading resolves the winner above.
    const current = new Map(
      this.store.listSkills().map((skill) => [skill.id, skill]),
    );
    for (const candidate of candidates) {
      const existing = current.get(candidate.summary.id);
      this.store.upsertSkill({
        ...candidate.summary,
        enabled: existing?.enabled ?? candidate.summary.enabled,
      });
    }
    return this.store.listSkills();
  }

  async installLocal(
    sourcePath: string,
    scope: "global" | "project",
    projectRoot?: string,
  ): Promise<SkillSummary[]> {
    const source = await realDirectory(sourcePath);
    const destinationRoot = this.destinationRoot(scope, projectRoot);
    await fs.mkdir(destinationRoot, { recursive: true });
    const sourceSkill = await findSkillDirectory(source);
    if (!sourceSkill)
      throw new Error("The selected directory does not contain SKILL.md");
    await assertNoSymlinks(sourceSkill);
    await assertSkillTreeBudget(sourceSkill);
    const metadata = parseSkill(
      await fs.readFile(path.join(sourceSkill, "SKILL.md"), "utf8"),
      path.basename(sourceSkill),
    );
    assertValidMetadata(metadata, path.join(sourceSkill, "SKILL.md"));
    const destination = path.join(destinationRoot, metadata.name);
    assertWithin(destination, destinationRoot);
    if (fsSync.existsSync(destination)) {
      throw new Error(
        "Skill destination already exists; use updateLocal to avoid overwriting local edits",
      );
    }
    // Exclusive creation establishes ownership before any failure cleanup.
    await fs.mkdir(destination);
    try {
      await copyDirectoryContents(sourceSkill, destination, {
        verbatimSymlinks: false,
      });
      await writeManagedMetadata(destination, {
        kind: "local",
        source,
        digest: await digestDirectory(destination),
      });
    } catch (error) {
      await fs.rm(destination, { recursive: true, force: true });
      throw error;
    }
    return this.discover(projectRoot);
  }

  async updateLocal(
    sourcePath: string,
    scope: "global" | "project",
    projectRoot?: string,
  ): Promise<SkillSummary[]> {
    const source = await realDirectory(sourcePath);
    const sourceSkill = await findSkillDirectory(source);
    if (!sourceSkill)
      throw new Error("The selected directory does not contain SKILL.md");
    await assertNoSymlinks(sourceSkill);
    await assertSkillTreeBudget(sourceSkill);
    const metadata = parseSkill(
      await fs.readFile(path.join(sourceSkill, "SKILL.md"), "utf8"),
      path.basename(sourceSkill),
    );
    assertValidMetadata(metadata, path.join(sourceSkill, "SKILL.md"));
    const destination = path.join(
      this.destinationRoot(scope, projectRoot),
      metadata.name,
    );
    assertWithin(destination, this.destinationRoot(scope, projectRoot));
    const previous = await readManagedMetadata(destination);
    if (!previous || previous.kind !== "local") {
      throw new Error(
        "Skill update conflict: destination is not a managed local skill",
      );
    }
    await assertNoSymlinks(destination);
    await assertSkillTreeBudget(destination);
    const currentDigest = await digestDirectory(destination);
    if (currentDigest !== previous.digest) {
      throw new Error("Skill update conflict: installed skill has local edits");
    }
    const staging = destination + ".staging-" + cryptoRandom();
    const backup = destination + ".previous-" + cryptoRandom();
    let movedOriginal = false;
    try {
      await fs.cp(sourceSkill, staging, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
      await writeManagedMetadata(staging, {
        kind: "local",
        source,
        digest: await digestDirectory(staging),
      });
      await assertNoSymlinks(destination);
      await assertSkillTreeBudget(destination);
      if ((await digestDirectory(destination)) !== currentDigest)
        throw new Error(
          "Skill update conflict: installed skill changed during update preparation",
        );
      await fs.rename(destination, backup);
      movedOriginal = true;
      await fs.rename(staging, destination);
      await fs.rm(backup, { recursive: true, force: true });
    } finally {
      if (
        movedOriginal &&
        !fsSync.existsSync(destination) &&
        fsSync.existsSync(backup)
      )
        await fs.rename(backup, destination);
      await fs.rm(staging, { recursive: true, force: true });
    }
    return this.discover(projectRoot);
  }

  async installGit(
    url: string,
    ref: string | undefined,
    scope: "global" | "project",
    projectRoot?: string,
    subdir?: string,
  ): Promise<SkillSummary[]> {
    if (!/^(https?:|ssh:|git@|file:)/i.test(url))
      throw new Error("Unsupported skill Git URL");
    const root = this.destinationRoot(scope, projectRoot);
    await fs.mkdir(root, { recursive: true });
    const clone = path.join(this.dataDir, "skill-clones", cryptoRandom());
    await fs.mkdir(path.dirname(clone), { recursive: true });
    try {
      // A shallow branch clone cannot resolve arbitrary pinned commits.
      await runProcess("git", ["clone", "--no-checkout", url, clone], {
        cwd: path.dirname(clone),
        timeoutMs: 120_000,
      });
      await runProcess(
        "git",
        ["-C", clone, "checkout", "--detach", ref || "HEAD"],
        { timeoutMs: 60_000 },
      );
      const selected = subdir ? path.resolve(clone, subdir) : clone;
      assertWithin(selected, clone);
      const realSelected = await fs.realpath(selected);
      assertWithin(realSelected, await fs.realpath(clone));
      const skillDir = await findSkillDirectory(realSelected);
      if (!skillDir)
        throw new Error("Git repository does not contain a SKILL.md skill");
      await assertNoSymlinks(skillDir);
      await assertSkillTreeBudget(skillDir);
      const metadata = parseSkill(
        await fs.readFile(path.join(skillDir, "SKILL.md"), "utf8"),
        path.basename(skillDir),
      );
      assertValidMetadata(metadata, path.join(skillDir, "SKILL.md"));
      const destination = path.join(root, metadata.name);
      assertWithin(destination, root);
      if (fsSync.existsSync(destination))
        throw new Error(
          "Skill destination already exists; installation would overwrite local edits",
        );
      const commit = await captureProcess("git", [
        "-C",
        clone,
        "rev-parse",
        "HEAD",
      ]);
      await fs.mkdir(destination);
      try {
        await copyDirectoryContents(skillDir, destination, {
          filter: (source) => path.basename(source) !== ".git",
        });
        await writeManagedMetadata(destination, {
          kind: "git",
          source: url,
          ...(ref ? { ref } : {}),
          commit: commit.trim(),
          ...(subdir ? { subdir } : {}),
          digest: await digestDirectory(destination),
        });
      } catch (error) {
        await fs.rm(destination, { recursive: true, force: true });
        throw error;
      }
      return this.discover(projectRoot);
    } finally {
      await fs.rm(clone, { recursive: true, force: true });
    }
  }

  async load(
    name: string,
    projectRoot?: string,
  ): Promise<{
    summary: SkillSummary;
    content: string;
    references: string[];
    disableModelInvocation: boolean;
  }> {
    await this.discover(projectRoot);
    const matches = this.store
      .listSkills()
      .filter((skill) => skill.name === name);
    const summary = matches.sort(
      (a, b) => priority(b, projectRoot) - priority(a, projectRoot),
    )[0];
    if (!summary || !summary.enabled)
      throw new Error("Skill not found or disabled: " + name);
    const raw = await fs.readFile(path.join(summary.path, "SKILL.md"), "utf8");
    const metadata = parseSkill(raw, path.basename(summary.path));
    assertValidMetadata(metadata, path.join(summary.path, "SKILL.md"));
    return {
      summary,
      content: stripFrontmatter(raw),
      references: await listReferences(summary.path),
      disableModelInvocation: metadata.disableModelInvocation,
    };
  }

  async readReference(
    name: string,
    referencePath: string,
    projectRoot?: string,
  ): Promise<Buffer> {
    const loaded = await this.load(name, projectRoot);
    const target = path.resolve(loaded.summary.path, referencePath);
    assertWithin(target, loaded.summary.path);
    const realRoot = await fs.realpath(loaded.summary.path);
    const realTarget = await fs.realpath(target);
    assertWithin(realTarget, realRoot);
    return fs.readFile(realTarget);
  }

  async runScript(
    name: string,
    scriptPath: string,
    options: SkillScriptOptions = {},
    projectRoot?: string,
  ): Promise<SkillScriptResult> {
    const loaded = await this.load(name, projectRoot);
    const script = path.resolve(loaded.summary.path, scriptPath);
    assertWithin(script, loaded.summary.path);
    const realScript = await fs.realpath(script);
    assertWithin(realScript, await fs.realpath(loaded.summary.path));
    const stat = await fs.stat(realScript);
    if (!stat.isFile()) throw new Error("Skill script is not a file");
    const extension = path.extname(realScript).toLowerCase();
    const invocation = interpreter(extension, realScript);
    const cwd = path.resolve(options.cwd ?? loaded.summary.path);
    assertWithin(cwd, loaded.summary.path);
    const realCwd = await fs.realpath(cwd);
    assertWithin(realCwd, await fs.realpath(loaded.summary.path));
    if (!(await fs.stat(realCwd)).isDirectory())
      throw new Error("Skill working directory is not a directory");
    return spawnScript(invocation.command, invocation.args, {
      ...options,
      cwd: realCwd,
      signal: options.signal,
    });
  }

  async toggle(id: string, enabled: boolean): Promise<void> {
    this.store.toggleSkill(id, enabled);
  }

  async uninstall(id: string): Promise<void> {
    const skill = this.store.listSkills().find((item) => item.id === id);
    if (!skill) return;
    const root =
      skill.scope === "global"
        ? path.join(this.dataDir, "skills")
        : path.dirname(skill.path);
    if (!isWithin(skill.path, root) || !(await readManagedMetadata(skill.path)))
      throw new Error("Cannot uninstall an external or unmanaged skill");
    await fs.rm(skill.path, { recursive: true, force: false });
    this.store.db.prepare("DELETE FROM skills WHERE id = ?").run(id);
  }

  private destinationRoot(
    scope: "global" | "project",
    projectRoot?: string,
  ): string {
    if (scope === "project") {
      if (!projectRoot)
        throw new Error("projectRoot is required for project skills");
      return path.join(path.resolve(projectRoot), ".tsunami", "skills");
    }
    return path.join(this.dataDir, "skills");
  }

  private async scanRoot(
    root: string,
    scope: SkillSummary["scope"],
    source: string,
    _priority: number,
  ): Promise<Candidate[]> {
    if (!fsSync.existsSync(root)) return [];
    const result: Candidate[] = [];
    const rootReal = await fs.realpath(root).catch(() => root);
    const walk = async (dir: string): Promise<void> => {
      const skillFile = path.join(dir, "SKILL.md");
      if (fsSync.existsSync(skillFile)) {
        const realDir = await fs.realpath(dir).catch(() => dir);
        if (!isWithin(realDir, rootReal)) {
          this.diagnostics.push({
            type: "warning",
            message: "Skipped skill symlink outside search root",
            path: dir,
          });
          return;
        }
        try {
          const metadata = parseSkill(
            await fs.readFile(skillFile, "utf8"),
            path.basename(dir),
          );
          assertValidMetadata(metadata, skillFile);
          const managed = await readManagedMetadata(realDir);
          const summary: SkillSummary = {
            id:
              "skill_" +
              Buffer.from(scope + ":" + realDir).toString("base64url"),
            name: metadata.name,
            description: metadata.description,
            scope,
            path: realDir,
            enabled: true,
            source: managed?.kind ?? source,
          };
          result.push({ summary, metadata });
        } catch (error) {
          this.diagnostics.push({
            type: "warning",
            message: errorMessage(error),
            path: skillFile,
          });
        }
        return;
      }
      let entries: fsSync.Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules")
          continue;
        const child = path.join(dir, entry.name);
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const stat = await fs.stat(child).catch(() => undefined);
        if (stat?.isDirectory()) {
          const realChild = await fs.realpath(child).catch(() => child);
          if (isWithin(realChild, rootReal)) await walk(child);
          else
            this.diagnostics.push({
              type: "warning",
              message: "Skipped skill symlink outside search root",
              path: child,
            });
        }
      }
    };
    await walk(root);
    return result;
  }
}

function parseSkill(raw: string, fallbackName: string): ParsedSkill {
  const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s*\r?\n|$)/);
  const fields: Record<string, string> = {};
  if (match?.[1]) {
    for (const line of match[1].split(/\r?\n/)) {
      const index = line.indexOf(":");
      if (index <= 0) continue;
      fields[line.slice(0, index).trim()] = line
        .slice(index + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return {
    name: fields.name || fallbackName,
    description: fields.description || "",
    disableModelInvocation: fields["disable-model-invocation"] === "true",
  };
}
function assertValidMetadata(metadata: ParsedSkill, filePath: string): void {
  const errors: string[] = [];
  if (metadata.name.length > MAX_NAME_LENGTH)
    errors.push("name exceeds 64 characters");
  if (!/^[a-z0-9-]+$/.test(metadata.name))
    errors.push(
      "name must contain lowercase letters, digits, and hyphens only",
    );
  if (
    metadata.name.startsWith("-") ||
    metadata.name.endsWith("-") ||
    metadata.name.includes("--")
  )
    errors.push("name has invalid hyphen placement");
  if (!metadata.description.trim()) errors.push("description is required");
  if (metadata.description.length > MAX_DESCRIPTION_LENGTH)
    errors.push("description exceeds 1024 characters");
  if (errors.length)
    throw new Error(
      "Invalid skill metadata in " + filePath + ": " + errors.join("; "),
    );
}
function stripFrontmatter(raw: string): string {
  return raw.replace(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n?/, "").trim();
}
async function listReferences(root: string): Promise<string[]> {
  const result: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.name === "SKILL.md" || entry.name === MANAGED_FILE) continue;
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile())
        result.push(path.relative(root, child).split(path.sep).join("/"));
    }
  };
  await walk(root);
  return result.sort();
}
export const MAX_SKILL_DISCOVERY_DEPTH = 16;
export const MAX_SKILL_DISCOVERY_ENTRIES = 10_000;

async function findSkillDirectory(source: string): Promise<string | undefined> {
  let inspected = 0;
  const visit = async (
    directory: string,
    depth: number,
  ): Promise<string | undefined> => {
    if (depth > MAX_SKILL_DISCOVERY_DEPTH)
      throw new Error("Skill discovery exceeds the directory depth limit");
    if (fsSync.existsSync(path.join(directory, "SKILL.md"))) return directory;
    const entries = await fs.opendir(directory);
    for await (const entry of entries) {
      if (++inspected > MAX_SKILL_DISCOVERY_ENTRIES)
        throw new Error("Skill discovery exceeds the entry limit");
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const found = await visit(path.join(directory, entry.name), depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return visit(source, 0);
}
async function realDirectory(value: string): Promise<string> {
  const resolved = path.resolve(value);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) throw new Error("Skill source is not a directory");
  return fs.realpath(resolved);
}
async function assertSkillTreeBudget(root: string): Promise<void> {
  let files = 0;
  let totalBytes = 0n;
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
        continue;
      }
      if (!entry.isFile()) continue;
      files++;
      if (files > MAX_SKILL_FILES)
        throw new Error(
          `Skill exceeds the ${MAX_SKILL_FILES}-file installation limit`,
        );
      const stat = await fs.stat(target);
      if (stat.size > MAX_SKILL_FILE_BYTES)
        throw new Error(
          `Skill file exceeds the ${MAX_SKILL_FILE_BYTES}-byte installation limit`,
        );
      totalBytes += BigInt(stat.size);
      if (totalBytes > BigInt(MAX_SKILL_TOTAL_BYTES))
        throw new Error(
          `Skill exceeds the ${MAX_SKILL_TOTAL_BYTES}-byte total installation limit`,
        );
    }
  };
  await walk(root);
}

async function assertNoSymlinks(root: string): Promise<void> {
  let entries = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_SKILL_DISCOVERY_DEPTH)
      throw new Error("Skill tree exceeds the directory depth limit");
    const directory = await fs.opendir(dir);
    for await (const entry of directory) {
      if (++entries > MAX_SKILL_DISCOVERY_ENTRIES)
        throw new Error("Skill tree exceeds the entry limit");
      const child = path.join(dir, entry.name);
      if (entry.isSymbolicLink())
        throw new Error("Skill contains a symbolic link: " + child);
      if (entry.isDirectory()) await walk(child, depth + 1);
      else if (!entry.isFile())
        throw new Error("Skill contains an unsupported file type");
    }
  };
  await walk(root, 0);
}
async function readManagedMetadata(
  skillPath: string,
): Promise<ManagedSkillMetadata | undefined> {
  try {
    const raw = await fs.readFile(path.join(skillPath, MANAGED_FILE), "utf8");
    const parsed = JSON.parse(raw) as ManagedSkillMetadata;
    if (
      !parsed ||
      (parsed.kind !== "local" && parsed.kind !== "git") ||
      typeof parsed.digest !== "string"
    )
      return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}
async function writeManagedMetadata(
  skillPath: string,
  metadata: ManagedSkillMetadata,
): Promise<void> {
  await fs.writeFile(
    path.join(skillPath, MANAGED_FILE),
    JSON.stringify(metadata, null, 2) + "\n",
    "utf8",
  );
}
async function digestDirectory(root: string): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(64 * 1024);
  let totalBytes = 0;
  const walk = async (dir: string): Promise<void> => {
    const names = (await fs.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.name !== MANAGED_FILE)
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of names) {
      const child = path.join(dir, entry.name);
      hash.update(path.relative(root, child).split(path.sep).join("/") + "\0");
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const handle = await fs.open(child, "r");
        try {
          if (!(await handle.stat()).isFile())
            throw new Error("Skill digest target is not a regular file");
          let fileBytes = 0;
          while (true) {
            const { bytesRead } = await handle.read(
              buffer,
              0,
              buffer.length,
              null,
            );
            if (!bytesRead) break;
            fileBytes += bytesRead;
            totalBytes += bytesRead;
            if (fileBytes > MAX_SKILL_FILE_BYTES)
              throw new Error(
                "Skill file exceeds the byte limit while hashing",
              );
            if (totalBytes > MAX_SKILL_TOTAL_BYTES)
              throw new Error(
                "Skill exceeds the total byte limit while hashing",
              );
            hash.update(buffer.subarray(0, bytesRead));
          }
        } finally {
          await handle.close();
        }
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}
function assertWithin(target: string, root: string): void {
  if (!isWithin(target, root)) throw new Error("Path escapes skill directory");
}
function isWithin(target: string, root: string): boolean {
  const t = path.resolve(target);
  const r = path.resolve(root);
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}
function priority(skill: SkillSummary, projectRoot?: string): number {
  if (skill.scope === "project")
    return projectRoot && isWithin(skill.path, projectRoot) ? 100 : 70;
  if (skill.source === "custom") return 50;
  // Skills shipped with TSUNAMI rank below every user-authored skill, so a
  // user can override a built-in by reusing its name. Without this they tied
  // with global user skills at 10 and the winner depended on scan order.
  if (skill.source === "builtin") return 5;
  return 10;
}
function cryptoRandom(): string {
  return (
    Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
  );
}
function interpreter(
  extension: string,
  script: string,
): { command: string; args: string[] } {
  if (extension === ".ps1")
    return {
      command: process.platform === "win32" ? "powershell.exe" : "pwsh",
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script,
      ],
    };
  if (extension === ".py")
    return {
      command: process.platform === "win32" ? "python.exe" : "python3",
      args: [script],
    };
  if (extension === ".js" || extension === ".mjs" || extension === ".cjs")
    return { command: process.execPath, args: [script] };
  if (extension === ".cmd" || extension === ".bat")
    return {
      command: process.platform === "win32" ? "cmd.exe" : "sh",
      args:
        process.platform === "win32" ? ["/d", "/s", "/c", script] : [script],
    };
  if (extension === ".sh") return { command: "bash", args: [script] };
  throw new Error("Unsupported skill script extension: " + extension);
}

function spawnScript(
  command: string,
  args: string[],
  options: SkillScriptOptions & { cwd: string },
): Promise<SkillScriptResult> {
  const maxBytes = options.maxOutputBytes ?? 1_000_000;
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    if (options.signal?.aborted) {
      resolve({
        ok: false,
        exitCode: null,
        stdout: "",
        stderr: "",
        cancelled: true,
        timedOut: false,
        command: [command, ...args].join(" "),
        cwd: options.cwd,
      });
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: scrubbedEnv({ ...process.env, ...options.env }),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const append = (value: string, current: string): string =>
      (current + value).slice(-maxBytes);
    child.stdout.on("data", (chunk) => {
      stdout = append(String(chunk), stdout);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(String(chunk), stderr);
    });
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        ok: exitCode === 0 && !timedOut && !cancelled,
        exitCode,
        stdout,
        stderr,
        cancelled,
        timedOut,
        command: [command, ...args].join(" "),
        cwd: options.cwd,
      });
    };
    const kill = (): void => {
      if (process.platform === "win32" && child.pid) {
        void spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else child.kill("SIGTERM");
    };
    const onAbort = (): void => {
      cancelled = true;
      kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    };
    child.once("error", (error) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    });
    child.once("close", (code) => finish(code));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.input) child.stdin.write(options.input);
    child.stdin.end();
  });
}
async function runProcess(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: scrubbedEnv(process.env),
      ...processTreeSpawnOptions(),
      windowsHide: true,
      stdio: "ignore",
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child);
    }, options.timeoutMs ?? 120_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(command + " timed out"));
      code === 0
        ? resolve()
        : reject(new Error(command + " exited with code " + String(code)));
    });
  });
}
async function captureProcess(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: scrubbedEnv(process.env),
      ...processTreeSpawnOptions(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child);
    }, options.timeoutMs ?? 120_000);
    let capturedBytes = 0;
    let outputExceeded = false;
    const capture = (chunk: Buffer, stderrChunk: boolean) => {
      if (outputExceeded) return;
      capturedBytes += chunk.length;
      if (capturedBytes > MAX_PROCESS_OUTPUT_BYTES) {
        outputExceeded = true;
        terminateProcessTree(child);
        return;
      }
      if (stderrChunk) stderr += chunk.toString("utf8");
      else stdout += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => capture(chunk, false));
    child.stderr.on("data", (chunk: Buffer) => capture(chunk, true));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (outputExceeded)
        return reject(new Error(command + " output exceeds the 1 MiB limit"));
      if (timedOut) return reject(new Error(command + " timed out"));
      code === 0
        ? resolve(stdout)
        : reject(
            new Error(
              command +
                " exited with code " +
                String(code) +
                (stderr ? ": " + stderr.trim() : ""),
            ),
          );
    });
  });
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function copyDirectoryContents(
  sourceDir: string,
  destinationDir: string,
  options: {
    verbatimSymlinks?: boolean;
    filter?: (source: string, destination: string) => boolean;
  } = {},
): Promise<void> {
  // Node 24 throws ERR_FS_CP_EEXIST when fs.cp(..., { force: false, errorOnExist: true })
  // targets an already-created empty directory; copy each child entry instead.
  for (const name of await fs.readdir(sourceDir)) {
    const src = path.join(sourceDir, name);
    const dst = path.join(destinationDir, name);
    if (options.filter && !options.filter(src, dst)) continue;
    await fs.cp(src, dst, {
      recursive: true,
      force: false,
      errorOnExist: true,
      ...(options.verbatimSymlinks !== undefined
        ? { verbatimSymlinks: options.verbatimSymlinks }
        : {}),
      ...(options.filter ? { filter: options.filter } : {}),
    });
  }
}
