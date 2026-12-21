import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { GitService, type SnapshotRestore } from "../src/runtime/git.js";
import { RuntimeHost } from "../src/runtime/host.js";

let root: string;
let folder: string;
let host: RuntimeHost;
let client: HostClient;
let projectId: string;
let runId: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
  folder = path.join(root, "project");
  await fs.mkdir(folder);
  execFileSync("git", ["init", "-q"], { cwd: folder });
  await fs.writeFile(path.join(folder, "论文.tex"), "v1\n");
  host = new RuntimeHost(path.join(root, "data"));
  client = new HostClient(host.dataDir);
  await host.start();
  projectId = await idOf("createProject", { rootPath: folder });
  runId = await finishedRun();
  // What the Engine does before a run.
  await new GitService().snapshot(folder, `run-${runId}`);
  await fs.writeFile(path.join(folder, "论文.tex"), "v1\nmy own lines\n");
  await fs.writeFile(path.join(folder, "笔记.md"), "my own notes\n");
});
afterEach(async () => {
  client.close();
  await host.stop();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const idOf = async (
  method: "createProject" | "createSession",
  params: Record<string, unknown>,
) => ((await client.request(method, params)) as { id: string }).id;
const finishedRun = async () =>
  host.store.createRun(await idOf("createSession", { projectId })).id;
const rewind = (params: Record<string, unknown> = {}) =>
  client.request("rewindRun", { runId, ...params }) as Promise<
    SnapshotRestore & { backup?: string }
  >;
const files = async () =>
  Object.fromEntries(
    await Promise.all(
      (await fs.readdir(folder))
        .filter((name) => name !== ".git")
        .sort()
        .map(async (name) => [
          name,
          await fs.readFile(path.join(folder, name), "utf8"),
        ]),
    ),
  );

it("tells which files a rewind would change, and gives them back afterwards", async () => {
  const mine = await files();
  expect(await rewind({ preview: true })).toMatchObject({
    ok: true,
    removed: ["笔记.md"],
    restored: ["论文.tex"],
  });
  expect(await files()).toEqual(mine);

  const { backup } = await rewind();
  expect(await files()).toEqual({ "论文.tex": "v1\n" });
  expect(await rewind({ undo: backup })).toMatchObject({ ok: true });
  expect(await files()).toEqual(mine);
  expect(
    host.store
      .listEvents()
      .filter((event) => event.type === "checkpoint.restored")
      .map((event) => [event.payload.undo, typeof event.payload.backup]),
  ).toEqual([
    [false, "string"],
    [true, "string"],
  ]);
});

it("leaves the reports of the conversations where they are, also without a library", async () => {
  const report = path.join(folder, "runs/reports/rep_1/report.sci-report.json");
  await fs.mkdir(path.dirname(report), { recursive: true });
  await fs.writeFile(report, "{}");
  await fs.writeFile(path.join(folder, "runs", "mine.log"), "");
  expect(await rewind()).toMatchObject({
    ok: true,
    removed: ["runs/mine.log", "笔记.md"],
  });
  expect(await fs.readFile(report, "utf8")).toBe("{}");
});

it("refuses to undo to anything but the files it has saved itself", async () => {
  const mine = await files();
  for (const undo of [
    `refs/tsunami/checkpoints/run-${runId}`,
    `refs/tsunami/checkpoints/before-rewind-${await finishedRun()}-1`,
    "HEAD",
  ])
    await expect(rewind({ undo }), undo).rejects.toThrow();
  expect(await files()).toEqual(mine);
});
