import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  hostArguments,
  isAlive,
  launchHostProcess,
} from "../src/desktop/host-process.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { InteractionService } from "../src/runtime/interactions.js";
import type { RunEvent } from "../src/shared/contracts.js";
import {
  callOf,
  hostWithModel,
  localModel,
  providerAt,
} from "./host-with-model.js";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("a tool server that does not answer", () => {
  /** A Host that starts while such a server is in its settings. */
  async function startWithDeadServer(connectTimeoutMs: number) {
    const before = await hostWithModel(cleanups);
    const mark = `dead-${crypto.randomUUID()}`;
    await before.client
      .request("configureMcp", {
        action: "add",
        config: {
          id: "dead",
          name: "Dead",
          transport: "stdio",
          command: process.execPath,
          args: ["-e", "setInterval(() => {}, 1e6)", mark],
          enabled: true,
          connectTimeoutMs,
        },
      })
      .catch(() => undefined);
    before.client.close();
    await before.host.stop();
    const host = new RuntimeHost(path.join(before.root, "data"), 3_600_000);
    const starting = host.start().catch(() => undefined);
    cleanups.push(async () => {
      await starting;
      await host.stop();
    });
    const client = new HostClient(host.dataDir);
    cleanups.push(async () => client.close());
    const events: RunEvent[] = [];
    client.onEvent((event) => events.push(event));
    await vi.waitFor(() => client.request("hostStatus"), {
      timeout: 10_000,
      interval: 50,
    });
    const servers = () => {
      if (process.platform === "win32") {
        const out = execFileSync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
          ],
          { encoding: "utf8", windowsHide: true },
        );
        return out
          .split(/\r?\n/)
          .filter(
            (line) => line.includes(mark) && !line.includes("powershell"),
          );
      }
      return execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" })
        .split("\n")
        .filter((line) => line.includes(mark));
    };
    return { ...before, host, client, events, starting, servers };
  }

  it("does not hold up a message", async () => {
    const { client, projectId, events } = await startWithDeadServer(9_000);
    const { id: sessionId } = (await client.request("createSession", {
      projectId,
    })) as { id: string };
    const sent = Date.now();
    await client.request("enqueueMessage", {
      id: "m1",
      sessionId,
      projectId,
      prompt: "Hello",
      mode: "execute",
      permissionMode: "yolo",
      providerId: "fixture",
    });
    await vi.waitFor(
      () => expect(events.map(({ type }) => type)).toContain("run.started"),
      20_000,
    );
    expect(Date.now() - sent).toBeLessThan(5_000);
  });

  it("does not hold up the end of the Host, and ends with it", async () => {
    const { host, starting, servers } = await startWithDeadServer(20_000);
    await starting;
    await vi.waitFor(() => expect(servers()).toHaveLength(1), 5_000);
    const began = Date.now();
    await host.stop();
    expect(Date.now() - began).toBeLessThan(6_000);
    await vi.waitFor(() => expect(servers()).toEqual([]), 5_000);
  });

  it("does not make a batch run twice that is started meanwhile", async () => {
    const { client, projectId } = await startWithDeadServer(1_500);
    const done: string[] = [];
    const baseUrl = await localModel(cleanups, async (said) => {
      const task = /Task (one|two|three|four)/.exec(said.join(" "))?.[1] ?? "?";
      done.push(task);
      if (task === "one" || task === "two")
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      return { content: "Done." };
    });
    await client.request("saveProvider", providerAt(baseUrl));
    const names = ["one", "two", "three", "four"];
    await client.request("runMultiAgent", {
      projectId,
      providerId: "fixture",
      limits: { tokens: 5_000_000, steps: 40, timeMs: 900_000, concurrency: 2 },
      tasks: names.map((name) => ({ prompt: `Task ${name}` })),
    });
    await vi.waitFor(() => expect(done).toContain("four"), 30_000);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect([...done].sort()).toEqual([...names].sort());
  });
});

it("a sub-agent that goes on after its Host was lost can be stopped", async () => {
  const order = "Ask an agent to write.";
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let asked = 0;
  const baseUrl = await localModel(cleanups, async (said) => {
    if (said.includes(order))
      return callOf("agent", {
        description: "writer",
        prompt: "Write the file.",
        subagent_type: "deriver",
      });
    asked += 1;
    if (asked === 1) return undefined;
    if (asked === 2) {
      await gate;
      return callOf("write", { path: "late.txt", content: "too late" });
    }
    return { content: "All written." };
  });
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-lost-agent-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 10 }),
  );
  const [dataDir, rootPath] = [
    path.join(root, "data"),
    path.join(root, "project"),
  ];
  await fs.mkdir(dataDir);
  await fs.mkdir(rootPath);
  const start = async () => {
    const { pid } = await launchHostProcess(
      process.execPath,
      [
        "--import",
        "tsx",
        path.resolve("tests/host-recovery.fixture.ts"),
        ...hostArguments(dataDir),
      ],
      { detached: false, log: () => undefined },
    );
    const client = new HostClient(dataDir);
    const events: RunEvent[] = [];
    client.onEvent((event) => events.push(event));
    const lose = async () => {
      client.close();
      if (pid && isAlive(pid)) process.kill(pid, "SIGKILL");
      await vi.waitFor(() => expect(isAlive(pid ?? 0)).toBe(false), 10_000);
    };
    cleanups.push(lose);
    await vi.waitFor(() => client.request("hostStatus"), {
      timeout: 30_000,
      interval: 100,
    });
    return { client, events, lose };
  };
  const first = await start();
  const { id: projectId } = (await first.client.request("createProject", {
    rootPath,
    permissionMode: "yolo",
  })) as { id: string };
  await first.client.request("setSetting", {
    key: "sciAutoGroundAllModes",
    value: "0",
  });
  await first.client.request("saveProvider", providerAt(baseUrl));
  const { id: sessionId } = (await first.client.request("createSession", {
    projectId,
  })) as { id: string };
  await first.client.request("sendMessage", {
    sessionId,
    prompt: order,
    permissionMode: "yolo",
    providerId: "fixture",
  });
  await vi.waitFor(() => expect(asked).toBe(1), 45_000);
  await first.lose();
  const next = await start();
  await vi.waitFor(() => expect(asked).toBe(2), 45_000);
  const { runId } = next.events.find(
    (event) => event.type === "run.started" && event.sessionId !== sessionId,
  )!;
  await next.client.request("abortRun", { runId });
  release();
  await new Promise((resolve) => setTimeout(resolve, 4_000));
  expect(await fs.readdir(rootPath)).not.toContain("late.txt");
});

it("an approved plan is not used up by a start that fails", async () => {
  const { host, client, projectId } = await hostWithModel(cleanups);
  const { id: sessionId } = (await client.request("createSession", {
    projectId,
  })) as { id: string };
  const plan = (
    host as unknown as { interactions: InteractionService }
  ).interactions.proposePlan(sessionId, "1. Expand the phase. 2. Integrate.");
  await client.request("decidePlan", {
    planId: plan.id,
    version: plan.version,
    digest: plan.digest,
    approved: true,
    actor: "desktop-user",
  });
  const execute = (providerId: string) =>
    client.request("sendMessage", {
      sessionId,
      projectId,
      prompt: plan.text,
      mode: "execute",
      permissionMode: "yolo",
      providerId,
      planId: plan.id,
      planVersion: plan.version,
      planDigest: plan.digest,
    });
  await expect(execute("removed-model")).rejects.toThrow("unavailable");
  await expect(execute("fixture")).resolves.toHaveProperty("runId");
  // It is good for one run.
  await expect(execute("fixture")).rejects.toThrow();
});
