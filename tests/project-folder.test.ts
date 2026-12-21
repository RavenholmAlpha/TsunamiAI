import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { HostMethod, QueuedMessage } from "../src/shared/contracts.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startHost() {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-folder-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  return { root, client };
}

it("starts nothing in a project whose folder is gone, creates nothing there, and says what to do", async () => {
  const { root, client } = await startHost();
  const folder = path.join(root, "推导 项目");
  await fs.mkdir(folder);
  const project = (await client.request("createProject", {
    rootPath: folder,
  })) as { id: string };
  const session = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "fixture",
    name: "Fixture",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:9/v1",
    modelId: "fixture",
    credentialRef: "",
    enabled: true,
  });
  // The user has moved the folder, or its disk is not connected.
  await fs.rename(folder, `${folder} 2`);
  const message = {
    sessionId: session.id,
    projectId: project.id,
    prompt: "推导",
    providerId: "fixture",
  };
  const zh = `找不到项目文件夹：${folder}`;

  await expect(client.request("sendMessage", message)).rejects.toThrow(zh);
  await expect(
    client.request("terminalStart", { projectId: project.id }),
  ).rejects.toThrow(zh);
  // A message that waited for its turn is kept, with the reason.
  await client.request("enqueueMessage", { ...message, id: "queued" });
  await expect
    .poll(async () => {
      const queued = (await client.request("getQueuedMessage", {
        id: "queued",
      })) as QueuedMessage;
      return [queued.status, queued.error];
    })
    .toEqual(["failed", expect.stringContaining("请把文件夹放回原处")]);
  expect(await client.request("listActiveRuns")).toMatchObject({ items: [] });
  await expect(fs.access(folder)).rejects.toThrow();

  await client.request("setSetting", { key: "language", value: "en-US" });
  await expect(
    client.request("terminalStart", { projectId: project.id }),
  ).rejects.toThrow(`The project folder is not there: ${folder}`);

  // Back in its place, the project works as before.
  await fs.rename(`${folder} 2`, folder);
  const { terminalId } = (await client.request("terminalStart", {
    projectId: project.id,
    command: "pwd",
  })) as { terminalId: string };
  expect(terminalId).toMatch(/^term_/);
});

it("creates nothing where the folder of a project was when the project and its panels are opened", async () => {
  const { root, client } = await startHost();
  const folder = path.join(root, "推导 项目");
  await fs.mkdir(folder);
  const project = (await client.request("createProject", {
    rootPath: folder,
  })) as { id: string };
  await fs.rename(folder, `${folder} 2`);
  const ask = (method: HostMethod, params: Record<string, unknown> = {}) =>
    client.request(method, { projectId: project.id, ...params });

  // The window asks for the reviews as soon as a project is opened; the rest is its panels.
  const inProject: Array<[HostMethod, Record<string, unknown>?]> = [
    ["sciReviewList"],
    ["sciReportsList"],
    ["sciRuns"],
    ["sciInit"],
    ["sciRunScript", { code: "print(1)" }],
    ["sciDocuments", { scope: "project" }],
    ["sciCards", { scope: "project" }],
    ["sciCheck", { scope: "project" }],
    ["listProjectTree"],
    ["readProjectFile", { path: "a.md" }],
    ["writeProjectFile", { path: "a.md", text: "a", expectedMtimeMs: 1 }],
    ["gitDiff"],
    ["gitInit"],
    ["gitStageAll"],
    ["gitCommit", { message: "a" }],
    ["gitDiscardAll"],
    ["gitCheckpoint"],
    ["listPullRequests"],
    ["createPullRequest", { title: "a" }],
    ["createWorktree", { targetPath: path.join(root, "worktree") }],
  ];
  for (const [method, params] of inProject)
    await expect(ask(method, params), method).rejects.toThrow(
      `找不到项目文件夹：${folder}。它可能被移动、改名或删除了`,
    );
  // The window asks for the status of every project it opens and takes it as a text.
  expect(await ask("gitStatus")).toMatch(
    `fatal: 找不到项目文件夹：${folder}。它可能被移动、改名或删除了`,
  );
  // The library of all projects is somewhere else and stays in reach.
  expect(await ask("sciDocuments")).toMatchObject({ documents: [] });
  expect(await ask("sciCards")).toBeTruthy();
  await expect(fs.access(folder)).rejects.toThrow();

  await fs.rename(`${folder} 2`, folder);
  expect(await ask("sciReportsList")).toEqual({ reports: [] });
  expect(await ask("sciReviewList")).toEqual({
    reviews: [],
    proposals: [],
    unreadable: [],
  });
}, 60_000);
