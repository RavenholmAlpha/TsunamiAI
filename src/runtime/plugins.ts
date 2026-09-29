import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { resolveCapabilities, validateConfig } from "./plugin-capabilities.js";
import type { RuntimeStore } from "./store.js";

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  entry: string;
  description?: string;
  permissions?: string[];
  compatibility?: { tsunami?: string; engine?: string };
  configSchema?: Record<string, unknown>;
  scope?: "global" | "project";
}
export interface PluginContext {
  cwd?: string;
  input?: unknown;
  signal?: AbortSignal;
  config?: Record<string, unknown>;
  capabilities?: string[];
}
export interface PluginInvocationOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  capabilities?: string[];
}
export interface PluginManagerOptions {
  allowedCapabilities?: readonly string[];
}

const ID_PATTERN = /^[a-z0-9][a-z0-9_.-]{1,63}$/;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/;

export class PluginManager {
  constructor(
    private readonly store: RuntimeStore,
    private readonly dataDir: string,
    private readonly options: PluginManagerOptions = {},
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
    const requested = options.capabilities ?? context.capabilities ?? [];
    const capabilities = resolveCapabilities(
      manifest.permissions ?? [],
      requested,
      this.options.allowedCapabilities,
    );
    validateConfig(context.config, manifest.configSchema);
    const entry = path.resolve(plugin.path, manifest.entry);
    assertWithin(entry, plugin.path);
    if (!(await fs.stat(entry).catch(() => undefined))?.isFile())
      throw new Error("Plugin entry does not exist");
    return invokeWorker(
      entry,
      {
        cwd: context.cwd,
        input: context.input,
        config: context.config,
        capabilities,
      },
      options,
    );
  }
}

function invokeWorker(
  entry: string,
  context: Record<string, unknown>,
  options: PluginInvocationOptions,
): Promise<unknown> {
  const workerSource = `
    const { parentPort, workerData } = require('node:worker_threads');
    const { createRequire } = require('node:module');
    const { pathToFileURL } = require('node:url');
    const controller = new AbortController();
    parentPort.on('message', (message) => { if (message && message.type === 'abort') controller.abort(); });
    (async () => {
      try {
        const loaded = workerData.entry.endsWith('.cjs') ? createRequire(workerData.entry)(workerData.entry) : await import(pathToFileURL(workerData.entry).href);
        if (typeof loaded.run !== 'function') throw new Error('Plugin entry must export run(context)');
        const granted = new Set(workerData.context.capabilities || []);
        const capabilities = { granted: [...granted], has: (name) => granted.has(name), assert: (name) => { if (!granted.has(name)) throw new Error('Plugin capability denied: ' + name); } };
        parentPort.postMessage({ ok: true, value: await loaded.run({ ...workerData.context, signal: controller.signal, capabilities }) });
      } catch (error) { parentPort.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
    })();`;
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerSource, {
      eval: true,
      workerData: { entry, context },
    });
    let settled = false;
    const finish = (fn: (value: any) => void, value: any) => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("Plugin invocation timed out")),
      options.timeoutMs ?? 120_000,
    );
    worker.once(
      "message",
      (message: { ok: boolean; value?: unknown; error?: string }) => {
        clearTimeout(timer);
        if (message.ok) finish(resolve, message.value);
        else finish(reject, new Error(message.error));
      },
    );
    worker.once("error", (error) => {
      clearTimeout(timer);
      finish(reject, error);
    });
    worker.once("exit", (code) => {
      if (!settled && code !== 0) {
        clearTimeout(timer);
        finish(reject, new Error(`Plugin worker exited with code ${code}`));
      }
    });
    if (options.signal) {
      const abort = () => {
        if (settled) return;
        worker.postMessage({ type: "abort" });
        clearTimeout(timer);
        settled = true;
        reject(new Error("Plugin invocation aborted"));
        setTimeout(() => void worker.terminate(), 100);
      };
      if (options.signal.aborted) abort();
      else options.signal.addEventListener("abort", abort, { once: true });
    }
  });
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
  if (
    value.configSchema !== undefined &&
    (!value.configSchema ||
      typeof value.configSchema !== "object" ||
      Array.isArray(value.configSchema))
  )
    throw new Error("Plugin configSchema must be an object");
  return value as unknown as PluginManifest;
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
