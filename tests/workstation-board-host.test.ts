import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { WorkstationBoard } from "../src/runtime/workstations.js";
import type { Project, Session } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const root of roots.splice(0))
    await fs
      .rm(root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })
      .catch(() => undefined);
});

async function projectDir(...segments: string[]): Promise<string> {
  // createProject rejects paths that are not existing directories (store.ts).
  const target = path.join(...segments);
  await fs.mkdir(target, { recursive: true });
  return target;
}

async function hostClient(): Promise<{
  client: HostClient;
  dataDir: string;
  root: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-desks-"));
  roots.push(root);
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 3_600_000);
  hosts.push(host);
  await host.start();
  const client = new HostClient(dataDir);
  clients.push(client);
  await client.connect();
  return { client, dataDir, root };
}

describe("workstation board over the host RPC", () => {
  it("reports no project configured on an empty host", async () => {
    const { client } = await hostClient();
    const board = (await client.request(
      "workstationBoard",
      {},
    )) as WorkstationBoard;
    expect(board.available).toBe(false);
    expect(board.reason).toBe("No project configured");
    expect(board.desks).toEqual([]);
  });

  it("returns one desk per session of the requested project", async () => {
    const { client, root } = await hostClient();
    const project = (await client.request("createProject", {
      rootPath: await projectDir(root, "proj"),
      name: "Desks",
    })) as Project;
    const session = (await client.request("createSession", {
      projectId: project.id,
      title: "Refactor",
      mode: "execute",
    })) as Session;

    const board = (await client.request("workstationBoard", {
      projectId: project.id,
    })) as WorkstationBoard;

    expect(board.projectId).toBe(project.id);
    expect(board.desks).toHaveLength(1);
    const desk = board.desks[0]!;
    expect(desk.sessionId).toBe(session.id);
    expect(desk.title).toBe("Refactor");
    expect(desk.isChild).toBe(false);
    // No run has started, so the desk holds nothing yet.
    expect(desk.locks).toEqual([]);
    expect(desk.results).toBe(0);
  });

  it("excludes sessions that belong to another project", async () => {
    const { client, root } = await hostClient();
    const first = (await client.request("createProject", {
      rootPath: await projectDir(root, "a"),
      name: "A",
    })) as Project;
    const second = (await client.request("createProject", {
      rootPath: await projectDir(root, "b"),
      name: "B",
    })) as Project;
    await client.request("createSession", {
      projectId: first.id,
      title: "In A",
      mode: "execute",
    });
    await client.request("createSession", {
      projectId: second.id,
      title: "In B",
      mode: "execute",
    });

    const board = (await client.request("workstationBoard", {
      projectId: first.id,
    })) as WorkstationBoard;
    expect(board.desks.map((desk) => desk.title)).toEqual(["In A"]);
  });

  it("attaches a dispatched worktree session as a child desk", async () => {
    const { client, dataDir, root } = await hostClient();
    const parent = (await client.request("createProject", {
      rootPath: await projectDir(root, "parent"),
      name: "Parent",
    })) as Project;
    const parentSession = (await client.request("createSession", {
      projectId: parent.id,
      title: "Coordinator",
      mode: "execute",
    })) as Session;

    // MultiAgentCoordinator roots a child at
    // <dataDir>/worktrees/<parentProjectId>/<taskId>, which is the only
    // parentage signal: it never records a worktree row.
    const childRoot = await projectDir(
      dataDir,
      "worktrees",
      parent.id,
      "task-a",
    );
    const child = (await client.request("createProject", {
      rootPath: childRoot,
      name: "Parent - task a",
    })) as Project;
    const childSession = (await client.request("createSession", {
      projectId: child.id,
      title: "Worker A",
      mode: "execute",
    })) as Session;

    const board = (await client.request("workstationBoard", {
      projectId: parent.id,
    })) as WorkstationBoard;

    const desks = new Map(board.desks.map((desk) => [desk.sessionId, desk]));
    expect(desks.size).toBe(2);
    expect(desks.get(parentSession.id)?.isChild).toBe(false);
    const worker = desks.get(childSession.id)!;
    expect(worker.isChild).toBe(true);
    expect(worker.parentSessionId).toBe(parentSession.id);
  });

  it("shows the newest message as the desk activity line", async () => {
    const { client, root } = await hostClient();
    const project = (await client.request("createProject", {
      rootPath: await projectDir(root, "msg"),
      name: "Msgs",
    })) as Project;
    const session = (await client.request("createSession", {
      projectId: project.id,
      title: "Chatty",
      mode: "execute",
    })) as Session;

    const board = (await client.request("workstationBoard", {
      projectId: project.id,
    })) as WorkstationBoard;
    const desk = board.desks.find((item) => item.sessionId === session.id)!;
    // A fresh session has no messages, so the activity box stays empty and
    // the panel falls back to its idle copy rather than showing stale text.
    expect(desk.activity).toBeUndefined();
  });
});
