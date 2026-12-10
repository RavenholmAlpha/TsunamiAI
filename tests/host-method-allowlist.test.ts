import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isHostMethod } from "../src/runtime/host.js";

const RENDERER = path.join(__dirname, "..", "src", "renderer");

async function rendererSources(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return rendererSources(full);
      return /\.tsx?$/.test(entry.name) ? [full] : [];
    }),
  );
  return files.flat();
}

describe("host method allowlist", () => {
  it("accepts every method the renderer requests", async () => {
    const methods = new Set<string>();
    for (const file of await rendererSources(RENDERER)) {
      const source = await fs.readFile(file, "utf8");
      for (const match of source.matchAll(
        /request(?:<[^>]*>)?\(\s*"([A-Za-z]+)"/g,
      ))
        methods.add(match[1] as string);
    }
    expect(methods.size).toBeGreaterThan(0);
    const rejected = [...methods].filter((method) => !isHostMethod(method));
    expect(rejected).toEqual([]);
  });

  it("accepts sub-agent merge and discard from the dock", () => {
    expect(isHostMethod("mergeAgent")).toBe(true);
    expect(isHostMethod("discardAgent")).toBe(true);
  });
});
