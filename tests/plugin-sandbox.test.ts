import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginManager, pluginPermissionArgs } from "../src/runtime/plugins.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
const stores: RuntimeStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function install(source: string, permissions: string[] = []) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-plugin-box-"));
  roots.push(root);
  const plugin = path.join(root, "plugin");
  await fs.mkdir(plugin, { recursive: true });
  await fs.writeFile(
    path.join(plugin, "plugin.json"),
    JSON.stringify({
      id: "sandbox-test",
      name: "Sandbox",
      version: "1.0.0",
      entry: "index.mjs",
      permissions,
    }),
  );
  await fs.writeFile(path.join(plugin, "index.mjs"), source);
  const secret = path.join(root, "secret.txt");
  await fs.writeFile(secret, "top-secret");
  const data = path.join(root, "data");
  const store = new RuntimeStore(data);
  stores.push(store);
  const manager = new PluginManager(store, data);
  await manager.installLocal(plugin);
  return { manager, secret, root };
}

const PROBE = `
import fs from "node:fs";
import cp from "node:child_process";
export function run(c) {
  const out = {};
  try { out.read = fs.readFileSync(c.input, "utf8"); } catch (e) { out.read = e.code; }
  try { cp.execSync("echo hi"); out.spawn = "ok"; } catch (e) { out.spawn = e.code; }
  out.env = Object.keys(process.env).filter((k) => /KEY|TOKEN|SECRET/i.test(k));
  return out;
}`;

describe("plugin sandbox", () => {
  it("denies file reads outside the plugin, child processes, and secrets in env", async () => {
    process.env.TSUNAMI_TEST_SECRET_KEY = "leak";
    try {
      const { manager, secret } = await install(PROBE);
      const result = (await manager.invoke("sandbox-test", {
        input: secret,
      })) as { read: string; spawn: string; env: string[] };
      expect(result.read).toBe("ERR_ACCESS_DENIED");
      expect(result.spawn).toBe("ERR_ACCESS_DENIED");
      expect(result.env).toEqual([]);
    } finally {
      delete process.env.TSUNAMI_TEST_SECRET_KEY;
    }
  });

  it("widens access only for declared capabilities", async () => {
    const { manager, secret, root } = await install(PROBE, ["filesystem"]);
    const result = (await manager.invoke("sandbox-test", {
      cwd: root,
      input: secret,
    })) as { read: string; spawn: string };
    expect(result.read).toBe("top-secret");
    expect(result.spawn).toBe("ERR_ACCESS_DENIED");
  });

  it("maps capabilities to permission flags", () => {
    expect(pluginPermissionArgs("/p", [])).toEqual([
      "--permission",
      "--allow-fs-read=/p",
      "--max-old-space-size=256",
    ]);
    expect(pluginPermissionArgs("/p", ["process", "worker"])).toContain(
      "--allow-child-process",
    );
    expect(pluginPermissionArgs("/p", ["filesystem"], "/w")).toEqual(
      expect.arrayContaining(["--allow-fs-read=/w", "--allow-fs-write=/w"]),
    );
  });
});
