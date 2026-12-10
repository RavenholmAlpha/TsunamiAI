import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretStore } from "../src/runtime/secrets.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-secret-commit-"),
  );
  roots.push(root);
  const store = new SecretStore(root);
  await store.set("existing", "original");
  return { root, store };
}

describe("credential commit failures", () => {
  it.each(["set", "delete"] as const)(
    "keeps committed data after failed %s and permits a retry",
    async (operation) => {
      const { root, store } = await fixture();
      const rename = vi
        .spyOn(fs, "rename")
        .mockRejectedValueOnce(new Error("rename failed"));
      const result =
        operation === "set"
          ? store.set("existing", "replacement")
          : store.delete("existing");
      await expect(result).rejects.toThrow("rename failed");
      expect(await store.get("existing")).toBe("original");
      expect(await new SecretStore(root).get("existing")).toBe("original");
      expect(await fs.readdir(root)).toEqual(["secrets.json"]);
      rename.mockRestore();
      await store.set("existing", "retry");
      expect(await new SecretStore(root).get("existing")).toBe("retry");
    },
  );

  it("does not leak a failed queued mutation into a later successful write", async () => {
    const { root, store } = await fixture();
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("first failed"));
    const failed = store.set("rejected", "must-not-persist");
    const succeeded = store.set("accepted", "persisted");
    const results = await Promise.allSettled([failed, succeeded]);
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "fulfilled",
    ]);
    const cold = new SecretStore(root);
    for (const current of [store, cold]) {
      expect(await current.has("rejected")).toBe(false);
      expect(await current.get("accepted")).toBe("persisted");
      expect(await current.get("existing")).toBe("original");
    }
  });

  it("cleans a partially written temporary file on disk-full failure", async () => {
    const { root, store } = await fixture();
    const writeFile = fs.writeFile.bind(fs);
    vi.spyOn(fs, "writeFile").mockImplementationOnce(
      async (file, _data, options) => {
        await writeFile(file, "partial", options);
        throw new Error("disk full");
      },
    );
    await expect(store.set("new", "failed")).rejects.toThrow("disk full");
    expect(await store.has("new")).toBe(false);
    expect(await fs.readdir(root)).toEqual(["secrets.json"]);
    expect(await new SecretStore(root).get("existing")).toBe("original");
  });
});
