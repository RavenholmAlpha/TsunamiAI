import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginManager } from "../src/runtime/plugins.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function fixture(manifest: Record<string, unknown>, source: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-plugin-cap-"));
  roots.push(root);
  const plugin = path.join(root, "plugin");
  await fs.mkdir(plugin, { recursive: true });
  await fs.writeFile(
    path.join(plugin, "plugin.json"),
    JSON.stringify(manifest),
  );
  await fs.writeFile(path.join(plugin, "index.mjs"), source);
  const data = path.join(root, "data");
  const store = new RuntimeStore(data);
  const manager = new PluginManager(store, data);
  await manager.installLocal(plugin);
  return { root, store, manager };
}

describe("plugin capability enforcement", () => {
  it("denies requested capabilities absent from the manifest", async () => {
    const { manager, store } = await fixture(
      {
        id: "cap-test",
        name: "Cap",
        version: "1.0.0",
        entry: "index.mjs",
        permissions: ["filesystem:read"],
      },
      "export function run(c) { return c.capabilities.assert('filesystem'); }",
    );
    try {
      await expect(
        manager.invoke("cap-test", {}, { capabilities: ["filesystem"] }),
      ).rejects.toThrow(/capabilit/i);
    } finally {
      store.close();
    }
  });
  it("exposes only manifest capabilities and validates config schema", async () => {
    const { manager, store } = await fixture(
      {
        id: "cap-schema",
        name: "Cap",
        version: "1.0.0",
        entry: "index.mjs",
        permissions: ["filesystem:read"],
        configSchema: {
          type: "object",
          required: ["token"],
          properties: { token: { type: "string" } },
        },
      },
      "export function run(c) { return { network: c.capabilities.has('network'), fs: c.capabilities.has('filesystem:read'), token: c.config.token }; }",
    );
    try {
      await expect(
        manager.invoke("cap-schema", { config: {} }),
      ).rejects.toThrow(/config/i);
      await expect(
        manager.invoke("cap-schema", { config: { token: "ok" } }),
      ).resolves.toEqual({ network: false, fs: true, token: "ok" });
    } finally {
      store.close();
    }
  });
  it.each(["network", "process"] as const)(
    "installs %s plugins disabled and reports the unavailable capability",
    async (capability) => {
      const { manager, store } = await fixture(
        {
          id: `state-${capability}`,
          name: "Cap",
          version: "1.0.0",
          entry: "index.mjs",
          permissions: [capability],
        },
        "export function run() { return 'must not run'; }",
      );
      try {
        expect(
          manager.list().find((item) => item.id === `state-${capability}`),
        ).toMatchObject({
          enabled: false,
          unavailableCapabilities: [capability],
        });
        expect(() => manager.toggle(`state-${capability}`, true)).toThrow(
          /OS isolation/,
        );
        expect(
          manager.list().find((item) => item.id === `state-${capability}`)
            ?.enabled,
        ).toBe(false);
        manager.toggle(`state-${capability}`, false);
      } finally {
        store.close();
      }
    },
  );

  it.each(["network", "process"] as const)(
    "refuses the unenforceable %s capability until OS isolation is available",
    async (capability) => {
      const { manager, store } = await fixture(
        {
          id: `cap-${capability}`,
          name: "Cap",
          version: "1.0.0",
          entry: "index.mjs",
          permissions: [capability],
        },
        "export function run() { return 'must not run'; }",
      );
      try {
        await expect(manager.invoke(`cap-${capability}`, {})).rejects.toThrow(
          /OS isolation/,
        );
      } finally {
        store.close();
      }
    },
  );

  it("cancels plugin work and cleans up on abort and timeout", async () => {
    const { manager, store } = await fixture(
      { id: "cap-cancel", name: "Cap", version: "1.0.0", entry: "index.mjs" },
      "export async function run(c) { await new Promise((resolve) => setTimeout(resolve, 10000)); return 'late'; }",
    );
    try {
      const controller = new AbortController();
      const pending = manager.invoke(
        "cap-cancel",
        {},
        { signal: controller.signal, timeoutMs: 1000 },
      );
      setTimeout(() => controller.abort(), 20);
      await expect(pending).rejects.toThrow(/abort|cancel/i);
      await expect(
        manager.invoke("cap-cancel", {}, { timeoutMs: 20 }),
      ).rejects.toThrow(/timed out|timeout/i);
      await expect(
        manager.invoke("cap-cancel", {}, { timeoutMs: 20 }),
      ).rejects.toThrow(/timed out|timeout/i);
    } finally {
      store.close();
    }
  });
});
