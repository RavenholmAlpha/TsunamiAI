import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { PluginSummary } from "../shared/contracts.js";
import { canonicalPath } from "./paths.js";
import { resolveCapabilities, validateConfig } from "./plugin-capabilities.js";
import {
  processTreeSpawnOptions,
  terminateProcessTree,
} from "./process-tree.js";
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

const UNSUPPORTED_CAPABILITIES = new Set(["network", "process"]);

export function unavailablePluginCapabilities(
  permissions: readonly string[] = [],
): string[] {
  return [
    ...new Set(
      permissions.filter((permission) =>
        UNSUPPORTED_CAPABILITIES.has(permission),
      ),
    ),
  ];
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
            .catch((cleanupError: unknown) =>
              console.warn(
                "Removing partial plugin install failed:",
                cleanupError,
              ),
            );
          await fs.rename(backup, destination).catch((restoreError: unknown) =>
            // The previous version is still on disk at `backup`; say where.
            console.error(
              `Restoring plugin from ${backup} failed:`,
              restoreError,
            ),
          );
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
      enabled: unavailablePluginCapabilities(manifest.permissions).length === 0,
      manifest: manifest as unknown as Record<string, unknown>,
    });
    return manifest;
  }

  list(): PluginSummary[] {
    return this.store.listPlugins().map((plugin) => ({
      ...plugin,
      unavailableCapabilities: unavailablePluginCapabilities(
        Array.isArray(plugin.manifest.permissions)
          ? plugin.manifest.permissions.filter(
              (item): item is string => typeof item === "string",
            )
          : [],
      ),
    }));
  }
  toggle(id: string, enabled: boolean): void {
    if (enabled) {
      const plugin = this.store.listPlugins().find((item) => item.id === id);
      if (
        plugin &&
        unavailablePluginCapabilities(
          Array.isArray(plugin.manifest.permissions)
            ? plugin.manifest.permissions.filter(
                (item): item is string => typeof item === "string",
              )
            : [],
        ).length
      )
        throw new Error(
          "Plugin cannot be enabled until OS isolation supports its network/process capabilities",
        );
    }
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
    if (!plugin) throw new Error("Plugin is not installed");
    if (!plugin.enabled) {
      const unavailable = unavailablePluginCapabilities(
        Array.isArray(plugin.manifest.permissions)
          ? plugin.manifest.permissions.filter(
              (item): item is string => typeof item === "string",
            )
          : [],
      );
      if (unavailable.length)
        throw new Error(
          `Plugin capabilities are unavailable until OS isolation is configured: ${unavailable.join(", ")}`,
        );
      throw new Error("Plugin is not enabled");
    }
    const manifest = plugin.manifest as unknown as PluginManifest;
    const requested = options.capabilities ?? context.capabilities ?? [];
    const capabilities = resolveCapabilities(
      manifest.permissions ?? [],
      requested,
      this.options.allowedCapabilities,
    );
    const unenforced = capabilities.filter((capability) =>
      UNSUPPORTED_CAPABILITIES.has(capability),
    );
    if (unenforced.length)
      throw new Error(
        `Plugin capabilities are unavailable until OS isolation is configured: ${unenforced.join(", ")}`,
      );
    validateConfig(context.config, manifest.configSchema);
    // Node may not follow a link above the only folder the plugin can read.
    const directory = canonicalPath(plugin.path);
    const entry = path.resolve(directory, manifest.entry);
    assertWithin(entry, directory);
    if (!(await fs.stat(entry).catch(() => undefined))?.isFile())
      throw new Error("Plugin entry does not exist");
    return invokeWorker(
      directory,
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

const RUNNER_SOURCE = `
  const { createRequire } = require('node:module');
  const { pathToFileURL } = require('node:url');
  const controller = new AbortController();
  process.on('message', async (message) => {
    if (!message) return;
    if (message.type === 'abort') return controller.abort();
    if (message.type !== 'run') return;
    try {
      const loaded = message.entry.endsWith('.cjs') ? createRequire(message.entry)(message.entry) : await import(pathToFileURL(message.entry).href);
      if (typeof loaded.run !== 'function') throw new Error('Plugin entry must export run(context)');
      const granted = new Set(message.context.capabilities || []);
      const capabilities = { granted: [...granted], has: (name) => granted.has(name), assert: (name) => { if (!granted.has(name)) throw new Error('Plugin capability denied: ' + name); } };
      process.send({ ok: true, value: await loaded.run({ ...message.context, signal: controller.signal, capabilities }) });
    } catch (error) { process.send({ ok: false, error: error instanceof Error ? error.message : String(error) }); }
  });`;

/**
 * Node permission-model flags for one invocation. The plugin can always read
 * its own directory; declared capabilities widen that. Network access is not
 * restricted by the Node permission model.
 */
export function pluginPermissionArgs(
  pluginDir: string,
  capabilities: readonly string[],
  cwd?: string,
): string[] {
  const granted = new Set(capabilities);
  const args = [
    "--permission",
    `--allow-fs-read=${pluginDir}`,
    "--max-old-space-size=256",
  ];
  if (cwd && (granted.has("filesystem") || granted.has("filesystem:read")))
    args.push(...accessFlags("read", cwd));
  if (cwd && (granted.has("filesystem") || granted.has("filesystem:write")))
    args.push(...accessFlags("write", cwd));
  if (granted.has("process")) args.push("--allow-child-process");
  if (granted.has("worker")) args.push("--allow-worker");
  return args;
}

/** Node compares only the text of a path, so a linked folder has two flags. */
function accessFlags(access: "read" | "write", folder: string): string[] {
  const real = canonicalPath(folder);
  const names = real === path.resolve(folder) ? [folder] : [folder, real];
  return names.map((name) => `--allow-fs-${access}=${name}`);
}

/** Plugins get no host secrets; only what Node needs to start. */
function pluginEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" };
  for (const key of ["PATH", "Path", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP"])
    if (process.env[key]) env[key] = process.env[key];
  return env;
}

function invokeWorker(
  pluginDir: string,
  entry: string,
  context: Record<string, unknown>,
  options: PluginInvocationOptions,
): Promise<unknown> {
  const cwd = typeof context.cwd === "string" ? context.cwd : undefined;
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        ...pluginPermissionArgs(
          pluginDir,
          (context.capabilities as string[] | undefined) ?? [],
          cwd,
        ),
        "-e",
        RUNNER_SOURCE,
      ],
      {
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        env: pluginEnv(),
        windowsHide: true,
        ...processTreeSpawnOptions(),
      },
    );
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });
    child.send({ type: "run", entry, context });
    let settled = false;
    const terminate = () => {
      if (child.exitCode === null) terminateProcessTree(child);
    };
    const finish = (fn: (value: any) => void, value: any) => {
      if (settled) return;
      settled = true;
      terminate();
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error("Plugin invocation timed out")),
      Math.min(Math.max(options.timeoutMs ?? 120_000, 1), 600_000),
    );
    child.once("message", (raw) => {
      const message = raw as { ok: boolean; value?: unknown; error?: string };
      clearTimeout(timer);
      if (message.ok) finish(resolve, message.value);
      else finish(reject, new Error(message.error));
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      finish(reject, error);
    });
    child.once("exit", (code) => {
      if (!settled) {
        clearTimeout(timer);
        const detail = stderr.trim() ? `: ${stderr.trim().slice(0, 500)}` : "";
        finish(
          reject,
          new Error(`Plugin process exited with code ${code}${detail}`),
        );
      }
    });
    if (options.signal) {
      const abort = () => {
        if (settled) return;
        if (child.connected) child.send({ type: "abort" });
        clearTimeout(timer);
        settled = true;
        reject(new Error("Plugin invocation aborted"));
        setTimeout(terminate, 100);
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
