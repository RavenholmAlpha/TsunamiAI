import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { RuntimeStore } from "./store.js";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  entry: string;
  description?: string;
  permissions?: string[];
  compatibility?: { tsunami?: string; pi?: string };
  configSchema?: Record<string, unknown>;
  scope?: "global" | "project";
}
export interface PluginContext {
  cwd?: string;
  input?: unknown;
  signal?: AbortSignal;
  config?: Record<string, unknown>;
}
export interface PluginInvocationOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9_.-]{1,63}$/;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/;

export class PluginManager {
  constructor(
    private readonly store: RuntimeStore,
    private readonly dataDir: string,
  ) {}

  async installLocal(sourcePath: string): Promise<PluginManifest> {
    const source = path.resolve(sourcePath);
    const stat = await fs.stat(source);
    if (!stat.isDirectory())
      throw new Error("Plugin source is not a directory");
    const manifestPath = await findManifest(source);
    const manifest = await readManifest(manifestPath);
    const sourceRoot = path.dirname(manifestPath);
    const entry = path.resolve(sourceRoot, manifest.entry);
    assertWithin(entry, sourceRoot);
    const entryStat = await fs.stat(entry);
    if (!entryStat.isFile()) throw new Error("Plugin entry is not a file");
    const destination = path.join(this.dataDir, "plugins", manifest.id);
    assertWithin(destination, path.join(this.dataDir, "plugins"));
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const staging = destination + ".staging-" + randomId();
    await fs.rm(staging, { recursive: true, force: true });
    try {
      await fs.cp(sourceRoot, staging, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
      if (await exists(destination)) {
        // Installing over a plugin is an explicit update. Keep a rollback copy
        // until the new copy has been completely installed.
        const backup = destination + ".previous-" + randomId();
        await fs.rename(destination, backup);
        try {
          await fs.rename(staging, destination);
          await fs.rm(backup, { recursive: true, force: true });
        } catch (error) {
          await fs
            .rm(destination, { recursive: true, force: true })
            .catch(() => {});
          await fs.rename(backup, destination).catch(() => {});
          throw error;
        }
      } else {
        await fs.rename(staging, destination);
      }
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
    this.store.upsertPlugin({
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      path: destination,
      enabled: true,
      manifest: manifest as unknown as Record<string, unknown>,
    });
    return manifest;
  }

  list(): ReturnType<RuntimeStore["listPlugins"]> {
    return this.store.listPlugins();
  }
  toggle(id: string, enabled: boolean): void {
    this.store.setPluginEnabled(id, enabled);
  }

  async uninstall(id: string): Promise<void> {
    const plugin = this.store.listPlugins().find((item) => item.id === id);
    if (!plugin) return;
    await fs.rm(plugin.path, { recursive: true, force: false });
    this.store.db.prepare("DELETE FROM plugins WHERE id = ?").run(id);
  }

  async invoke(
    id: string,
    context: PluginContext,
    options: PluginInvocationOptions = {},
  ): Promise<unknown> {
    const plugin = this.store.listPlugins().find((item) => item.id === id);
    if (!plugin || !plugin.enabled)
      throw new Error("Plugin is not installed or enabled");
    const manifest = plugin.manifest as unknown as PluginManifest;
    const entry = path.resolve(plugin.path, manifest.entry);
    assertWithin(entry, plugin.path);
    if (!(await fs.stat(entry).catch(() => undefined))?.isFile())
      throw new Error("Plugin entry does not exist");
    const runContext = { ...context, signal: options.signal };
    const loaded = await loadEntry(entry);
    if (typeof loaded.run !== "function")
      throw new Error("Plugin entry must export run(context)");
    const operation = Promise.resolve(loaded.run(runContext));
    return withTimeout(
      operation,
      options.timeoutMs ?? 120_000,
      "Plugin invocation timed out",
    );
  }
}

async function findManifest(root: string): Promise<string> {
  const candidates = [
    path.join(root, "plugin.json"),
    path.join(root, ".codex-plugin", "plugin.json"),
  ];
  for (const candidate of candidates)
    if (await exists(candidate)) return candidate;
  throw new Error("Plugin manifest plugin.json was not found");
}
async function readManifest(filePath: string): Promise<PluginManifest> {
  const raw = await fs.readFile(filePath, "utf8");
  let manifest: unknown;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new Error("Plugin manifest is not valid JSON");
  }
  if (!manifest || typeof manifest !== "object")
    throw new Error("Plugin manifest must be an object");
  const value = manifest as Record<string, unknown>;
  if (typeof value.id !== "string" || !ID_PATTERN.test(value.id))
    throw new Error("Invalid plugin id");
  if (typeof value.name !== "string" || !value.name.trim())
    throw new Error("Plugin name is required");
  if (typeof value.version !== "string" || !VERSION_PATTERN.test(value.version))
    throw new Error("Plugin version must be semver");
  if (typeof value.entry !== "string" || !value.entry.trim())
    throw new Error("Plugin entry is required");
  if (
    value.permissions !== undefined &&
    (!Array.isArray(value.permissions) ||
      value.permissions.some((item) => typeof item !== "string"))
  )
    throw new Error("Plugin permissions must be string[]");
  return value as unknown as PluginManifest;
}
async function loadEntry(
  entry: string,
): Promise<{ run?: (context: PluginContext) => unknown | Promise<unknown> }> {
  if (path.extname(entry).toLowerCase() === ".cjs")
    return createRequire(import.meta.url)(entry) as {
      run?: (context: PluginContext) => unknown | Promise<unknown>;
    };
  const module = (await import(pathToFileURL(entry).href)) as {
    run?: (context: PluginContext) => unknown | Promise<unknown>;
  };
  return module;
}
function assertWithin(target: string, root: string): void {
  const t = path.resolve(target);
  const r = path.resolve(root);
  if (t !== r && !t.startsWith(r.endsWith(path.sep) ? r : r + path.sep))
    throw new Error("Plugin path escapes its directory");
}
async function exists(filePath: string): Promise<boolean> {
  return fs
    .access(filePath)
    .then(() => true)
    .catch(() => false);
}
function randomId(): string {
  return (
    Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
  );
}
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
