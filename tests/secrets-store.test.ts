import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SecretStore } from "../src/runtime/secrets.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true });
});

describe("SecretStore", () => {
  it("reports stored refs on a cold store without a prior get()", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-secrets-"));
    dirs.push(dir);
    await new SecretStore(dir).set("provider:a", "sk-1");
    const cold = new SecretStore(dir);
    expect(await cold.has("provider:a")).toBe(true);
    expect(await cold.has("provider:b")).toBe(false);
    expect(await cold.get("provider:a")).toBe("sk-1");
  });

  it("writes atomically and leaves no temp files behind", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-secrets-"));
    dirs.push(dir);
    const store = new SecretStore(dir);
    await Promise.all([store.set("a", "1"), store.set("b", "2")]);
    await store.delete("a");
    const files = await fs.readdir(dir);
    expect(files).toEqual(["secrets.json"]);
    const parsed = JSON.parse(
      await fs.readFile(path.join(dir, "secrets.json"), "utf8"),
    ) as Record<string, { value: string }>;
    expect(Object.keys(parsed)).toEqual(["b"]);
    expect(parsed.b?.value).not.toBe("2");
  });
});
