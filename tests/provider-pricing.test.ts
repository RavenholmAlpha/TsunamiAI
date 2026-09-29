import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

const base = {
  name: "Fixture",
  protocol: "anthropic" as const,
  baseUrl: "https://api.example.test",
  modelId: "model-a",
  enabled: true,
  capabilities: {
    tools: true,
    images: false,
    reasoning: false,
    parallelTools: true,
  },
};

describe("provider pricing", () => {
  it("persists valid per-million rates and drops invalid ones", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pricing-"));
    dirs.push(root);
    const store = new RuntimeStore(path.join(root, "data"));
    try {
      store.saveProvider({
        ...base,
        id: "priced",
        pricing: {
          input: 3,
          output: 15,
          cacheRead: -1,
          cacheWrite: Number.NaN,
        },
      });
      store.saveProvider({ ...base, id: "unpriced", modelId: "model-b" });
      const byId = new Map(store.listProviders().map((p) => [p.id, p]));
      expect(byId.get("priced")?.pricing).toEqual({ input: 3, output: 15 });
      expect(byId.get("unpriced")?.pricing).toBeUndefined();

      // Clearing pricing by omitting it on the next save.
      store.saveProvider({ ...base, id: "priced" });
      expect(
        store.listProviders().find((p) => p.id === "priced")?.pricing,
      ).toBeUndefined();
    } finally {
      store.close();
    }
  });

  it("survives reopening the database", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pricing-"));
    dirs.push(root);
    const dataDir = path.join(root, "data");
    const first = new RuntimeStore(dataDir);
    first.saveProvider({ ...base, id: "p", pricing: { input: 1.25 } });
    first.close();
    const second = new RuntimeStore(dataDir);
    try {
      expect(second.listProviders()[0]?.pricing).toEqual({ input: 1.25 });
    } finally {
      second.close();
    }
  });
});
