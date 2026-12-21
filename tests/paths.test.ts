import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSessionContextUsage } from "../src/runtime/context-meter.js";
import { canonicalPath, samePath } from "../src/runtime/paths.js";
import { RuntimeStore } from "../src/runtime/store.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A folder, a link to it, and its parent without links. */
async function linkedFolder(name = "Project") {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-paths-")),
  );
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const folder = path.join(root, name);
  const link = path.join(root, "link");
  await fs.mkdir(folder);
  await fs.symlink(
    folder,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  return { root, folder, link };
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(
    () => true,
    () => false,
  );
}

describe("one folder under several names", () => {
  it("recognizes a folder behind a link, with and without a missing tail", async () => {
    const { root, folder, link } = await linkedFolder();
    expect(canonicalPath(link)).toBe(canonicalPath(folder));
    expect(samePath(link, folder)).toBe(true);
    expect(samePath(`${link}/new/file.md`, `${folder}/new/file.md`)).toBe(true);
    expect(samePath(link, root)).toBe(false);
    expect(samePath(`${link}/a`, `${folder}/b`)).toBe(false);
  });

  it("recognizes other case and Unicode forms that the file system ignores", async () => {
    const { root, folder } = await linkedFolder("Théorie é 论文");
    for (const name of ["THÉORIE É 论文", "Théorie é 论文".normalize("NFD")]) {
      const other = path.join(root, name);
      // A case-sensitive volume has no such folder.
      expect(samePath(other, folder)).toBe(await exists(other));
    }
  });

  it("opens the known project when its folder is chosen by another name", async () => {
    const { root, folder, link } = await linkedFolder();
    const store = new RuntimeStore(path.join(root, "data"));
    cleanup.push(() => store.close());
    const project = store.createProject({ rootPath: folder });
    expect(store.createProject({ rootPath: link }).id).toBe(project.id);
    const upper = path.join(root, "PROJECT");
    if (await exists(upper))
      expect(store.createProject({ rootPath: upper }).id).toBe(project.id);
    expect(store.listProjects()).toHaveLength(1);
  });

  it("measures the context of a session in a project opened through a link", async () => {
    const { root, folder, link } = await linkedFolder();
    const sessions = path.join(root, "engine", "s1", "sessions");
    await fs.mkdir(sessions, { recursive: true });
    // The Engine records the folder without links.
    await fs.writeFile(
      path.join(sessions, "1_s1.jsonl"),
      [
        { type: "session", id: "s1", cwd: folder },
        {
          type: "message",
          id: "a",
          parentId: null,
          message: { role: "user", content: "question" },
        },
      ]
        .map((entry) => `${JSON.stringify(entry)}\n`)
        .join(""),
    );
    const usage = (cwd: string) =>
      readSessionContextUsage({
        dataDir: root,
        sessionId: "s1",
        cwd,
        contextWindow: null,
      });
    expect((await usage(link)).total).toBe(2);
    await expect(usage(root)).rejects.toThrow(/cwd differs/);
  });
});
