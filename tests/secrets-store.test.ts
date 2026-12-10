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
  it.each([
    "{broken-json",
    "null",
    "[]",
    JSON.stringify({ bad: { mode: "unknown", value: "YWJj" } }),
    JSON.stringify({ bad: { mode: "electron", value: "not base64!" } }),
    JSON.stringify({
      bad: { mode: "aes", value: "YWJj", iv: "YWJj", tag: "YWJj" },
    }),
  ])("never overwrites an invalid credential file: %s", async (contents) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-secrets-invalid-"),
    );
    dirs.push(dir);
    const file = path.join(dir, "secrets.json");
    await fs.writeFile(file, contents);
    const store = new SecretStore(dir);
    await expect(store.has("bad")).rejects.toThrow(/Credential store/);
    await expect(store.set("new", "do-not-store")).rejects.toThrow(
      /Credential store/,
    );
    await expect(store.delete("bad")).rejects.toThrow(/Credential store/);
    expect(await fs.readFile(file, "utf8")).toBe(contents);
    expect(await fs.readdir(dir)).toEqual(["secrets.json"]);
  });

  it("retries after repair and never publishes a partially valid map", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-secrets-repair-"),
    );
    dirs.push(dir);
    const file = path.join(dir, "secrets.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        stale: { mode: "electron", value: "YWJj" },
        broken: {},
      }),
    );
    const store = new SecretStore(dir);
    await expect(store.has("stale")).rejects.toThrow(
      /invalid encrypted record/,
    );
    await fs.writeFile(file, "{}");
    expect(await store.has("stale")).toBe(false);
    await store.set("new", "fixture-secret");
    expect(await new SecretStore(dir).get("new")).toBe("fixture-secret");
    expect(await new SecretStore(dir).has("stale")).toBe(false);
  });

  it("does not treat a credential-path read failure as first run", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-secrets-read-"),
    );
    dirs.push(dir);
    await fs.mkdir(path.join(dir, "secrets.json"));
    const store = new SecretStore(dir);
    await expect(store.set("new", "fixture-secret")).rejects.toThrow(
      /Cannot read credential store/,
    );
    expect((await fs.stat(path.join(dir, "secrets.json"))).isDirectory()).toBe(
      true,
    );
  });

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
