import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { GitService } from "../src/runtime/git.js";
import { goalCriteria } from "../src/runtime/goal-quality.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { RuntimeStore } from "../src/runtime/store.js";

const execute = promisify(execFile);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

it("real command completion binds immutable args/time/output/version and rejects re-labeling through Host", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-trusted-verification-"),
  );
  const repo = path.join(root, "repo");
  await fs.mkdir(repo);
  for (const args of [
    ["init", "-q"],
    ["config", "user.name", "Fixture"],
    ["config", "user.email", "fixture@example.invalid"],
  ])
    await execute("git", args, { cwd: repo });
  await fs.writeFile(path.join(repo, "source.txt"), "old version");
  await execute("git", ["add", "."], { cwd: repo });
  await execute("git", ["commit", "-qm", "initial"], { cwd: repo });
  const command = "echo trusted-command-fixture";
  const args = { command };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const messages = JSON.parse(body).messages as { role: string }[];
      const called = messages.some((message) => message.role === "tool");
      const delta = called
        ? { content: "command completed" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "trusted_echo",
                type: "function",
                function: {
                  name: "run_command",
                  arguments: JSON.stringify(args),
                },
              },
            ],
          };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        "data: " +
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta,
                finish_reason: called ? "stop" : "tool_calls",
              },
            ],
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  await host.start();
  cleanup.push(async () => {
    client.close();
    await host.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const project = host.store.createProject({
    rootPath: repo,
    permissionMode: "yolo",
  });
  const session = host.store.createSession(project.id, "command");
  await client.request("saveProvider", {
    id: "local",
    name: "Local",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    modelId: "fixture",
    apiKey: "synthetic",
    contextWindow: 8192,
    tools: true,
  });
  const started = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "execute echo",
    providerId: "local",
    permissionMode: "yolo",
  })) as { runId: string };
  await expect
    .poll(() => host.store.getRun(started.runId)?.status, { timeout: 12000 })
    .toBe("succeeded");
  const event = host.store
    .listEvents(0, 1000)
    .find(
      (event) =>
        event.runId === started.runId &&
        event.type === "engine.tool_execution_end",
    )!;
  expect(event).toBeTruthy();

  const trusted = host.store.getTrustedToolExecution(event.eventId)!;
  await expect(
    client.request("getRun", {
      runId: started.runId,
      toolOutputRef: event.eventId,
    }),
  ).resolves.toMatchObject({ executionEvidence: trusted });
  expect(trusted).toMatchObject({
    runId: started.runId,
    toolCallId: "trusted_echo",
    tool: "run_command",
    command,
    args,
    versionStatus: "known",
    exitCode: 0,
    outputRef: event.eventId,
  });
  const digest = await new GitService().worktreeTree(repo);
  expect(trusted.worktreeDigest).toBe(digest);
  const goal = host.store.createGoal(project.id, "verify", ["command output"]);
  await client.request("startGoal", { goalId: goal.id });
  const criteria = goalCriteria(goal);
  const record = {
    id: "verified",
    criterionId: criteria.criteria[0]!.id,
    criteriaRevision: criteria.criteriaRevision,
    result: "pass",
    runId: trusted.runId,
    toolCallId: trusted.toolCallId,
    command: trusted.command,
    args: trusted.args,
    exitCode: trusted.exitCode,
    startedAt: trusted.startedAt,
    endedAt: trusted.endedAt,
    outputRef: trusted.outputRef,
    summary: "actual echo",
    worktreeDigest: trusted.worktreeDigest,
    source: "runtime-tool-event",
  };
  for (const patch of [
    { command: "npm test" },
    { runId: "unrelated-run" },
    { source: "caller-assertion" },
    { args: { command: "npm test" } },
    { startedAt: new Date(0).toISOString() },
    { endedAt: new Date(1).toISOString() },
    { toolCallId: "other" },
    { outputRef: "missing" },
  ])
    await expect(
      client.request("recordGoalVerification", {
        goalId: goal.id,
        record: { ...record, ...patch },
      }),
    ).rejects.toThrow(/VERIFICATION_EVIDENCE_MISMATCH/);
  const accepted = (await client.request("recordGoalVerification", {
    goalId: goal.id,
    record,
  })) as { verifications: unknown[] };
  expect(accepted.verifications).toHaveLength(1);
  const reopenedEvidenceStore = new RuntimeStore(host.dataDir);
  try {
    expect(
      reopenedEvidenceStore.getTrustedToolExecution(event.eventId),
    ).toEqual(trusted);
  } finally {
    reopenedEvidenceStore.close();
  }
  expect(() =>
    host.store.saveTrustedToolExecution({ ...trusted, command: "renamed" }),
  ).toThrow(/Immutable/);
  await fs.writeFile(path.join(repo, "source.txt"), "new version");
  const newer = await new GitService().worktreeTree(repo);
  expect(newer).not.toBe(digest);
  await expect(
    client.request("recordGoalVerification", {
      goalId: goal.id,
      record: { ...record, id: "relabel-tree", worktreeDigest: newer },
    }),
  ).rejects.toThrow(/VERIFICATION_EVIDENCE_MISMATCH/);
  await expect(
    client.request("recordGoalVerification", { goalId: goal.id, record }),
  ).rejects.toThrow(/current worktree/);
  const legacy = host.store.emit({
    type: "engine.tool_execution_end",
    projectId: project.id,
    sessionId: session.id,
    runId: trusted.runId,
    payload: {
      toolCallId: "legacy",
      tool: "run_command",
      args,
      result: { details: { exitCode: 0 } },
    },
  });
  await expect(
    client.request("recordGoalVerification", {
      goalId: goal.id,
      record: {
        ...record,
        id: "legacy",
        outputRef: legacy.eventId,
        worktreeDigest: newer,
      },
    }),
  ).rejects.toThrow(/VERIFICATION_EVIDENCE_MISMATCH/);
  await expect(
    client.request("acceptGoalUnverified", {
      goalId: goal.id,
      actor: "fixture human",
      reason: "accept without current verification",
    }),
  ).resolves.toMatchObject({
    status: "completed",
    quality: { completionKind: "accepted_unverified" },
  });
  args.command =
    process.platform === "win32"
      ? "Set-Content source.txt altered-during-command; echo changed"
      : "echo altered-during-command > source.txt; echo changed";
  const mutatingSession = host.store.createSession(
    project.id,
    "mutating verification candidate",
  );
  const mutatingRun = (await client.request("sendMessage", {
    sessionId: mutatingSession.id,
    prompt: "change source in command",
    providerId: "local",
    permissionMode: "yolo",
  })) as { runId: string };
  await expect
    .poll(() => host.store.getRun(mutatingRun.runId)?.status, {
      timeout: 12000,
    })
    .toBe("succeeded");
  const mutatingEvent = host.store
    .listEvents(0, 1000)
    .find(
      (event) =>
        event.runId === mutatingRun.runId &&
        event.type === "engine.tool_execution_end",
    )!;
  expect(
    host.store.getTrustedToolExecution(mutatingEvent.eventId),
  ).toMatchObject({
    versionStatus: "unverified",
    command: args.command,
    exitCode: 0,
  });
}, 35000);

const scenarios = [
  {
    name: "A-start B-start B-end with unrelated tail",
    events: [
      ["engine.tool_execution_start", "A"],
      ["engine.tool_execution_start", "B"],
      ["engine.tool_execution_end", "B"],
      ["assistant.delta", ""],
    ],
    unknown: true,
  },
  {
    name: "legacy anonymous start and end",
    events: [
      ["tool.running", ""],
      ["tool.succeeded", ""],
    ],
    unknown: true,
  },
  {
    name: "end before matching start",
    events: [
      ["engine.tool_execution_end", "A"],
      ["engine.tool_execution_start", "A"],
    ],
    unknown: true,
  },
  {
    name: "duplicate settled aliases",
    events: [
      ["tool.prepared", "A"],
      ["tool.running", "A"],
      ["engine.tool_execution_start", "A"],
      ["tool.succeeded", "A"],
      ["engine.tool_execution_end", "A"],
      ["engine.tool_execution_end", "A"],
    ],
    unknown: false,
  },
  {
    name: "all interleaved side effects settled",
    events: [
      ["engine.tool_execution_start", "mcp-A"],
      ["engine.tool_execution_start", "extension-B"],
      ["engine.tool_execution_end", "extension-B"],
      ["engine.tool_execution_end", "mcp-A"],
      ["assistant.delta", ""],
    ],
    unknown: false,
  },
  { name: "missing complete history", events: [], unknown: true },
  {
    name: "legacy missing integrity marker",
    events: [
      ["engine.tool_execution_start", "A"],
      ["engine.tool_execution_end", "A"],
    ],
    unknown: true,
  },
  {
    name: "deleted side effect history",
    events: [
      ["engine.tool_execution_start", "A"],
      ["engine.tool_execution_end", "A"],
      ["assistant.delta", ""],
    ],
    unknown: true,
  },
  {
    name: "truncated relevant payload",
    events: [
      ["engine.tool_execution_start", "A"],
      ["engine.tool_execution_end", "A"],
    ],
    truncated: true,
    unknown: true,
  },
] as const;
it.each(scenarios)(
  "SQLite reopen reconstructs $name without unsafe resume",
  async (scenario) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-call-recovery-"),
    );
    let store = new RuntimeStore(root);
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id, "crash");
    const run = store.createRun(session.id);
    store.updateRun(run.id, "running");
    store.setRunConfig(run.id, { mode: "execute", permissionMode: "ask" });
    for (const [type, id] of scenario.events)
      store.emit({
        type,
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        payload: {
          ...(id ? { toolCallId: id } : {}),
          ...(scenario.name === "truncated relevant payload" &&
          type === "engine.tool_execution_end"
            ? { truncated: true }
            : {}),
          tool: id.startsWith("mcp") ? "mcp_fixture_write" : "run_command",
        },
      });
    if (scenario.name === "deleted side effect history")
      store.db
        .prepare(
          "DELETE FROM app_events WHERE run_id=? AND type LIKE 'engine.tool_execution_%'",
        )
        .run(run.id);
    if (scenario.name === "legacy missing integrity marker")
      store.db
        .prepare("DELETE FROM run_event_integrity WHERE run_id=?")
        .run(run.id);
    store.close();
    store = new RuntimeStore(root);
    try {
      const recovered = store.recoverStaleRunsDetailed();
      expect(recovered).toEqual([
        { runId: run.id, status: scenario.unknown ? "unknown" : "interrupted" },
      ]);
      if (scenario.unknown) expect(store.reopenRun(run.id)).toBe(false);
      else expect(store.reopenRun(run.id)).toBe(true);
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
it("real Host automatically continues a fully settled crashed worker through the local model", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-safe-worker-reopen-"),
  );
  let calls = 0;
  const server = http.createServer((request, response) => {
    request.resume();
    calls++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      "data: " +
        JSON.stringify({
          choices: [
            {
              index: 0,
              delta: { content: "recovered safely" },
              finish_reason: "stop",
            },
          ],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const store = new RuntimeStore(root);
  const project = store.createProject({ rootPath: root });
  const session = store.createSession(project.id, "safe crashed worker");
  await new SecretStore(root).set("provider:recovery-local", "synthetic");
  store.saveProvider({
    credentialRef: "provider:recovery-local",
    id: "recovery-local",
    name: "Recovery",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    modelId: "fixture",
    enabled: true,
    capabilities: {
      tools: false,
      images: false,
      reasoning: false,
      parallelTools: false,
    },
  });
  const run = store.createRun(session.id, "recovery-local", "fixture");
  store.updateRun(run.id, "running");
  store.setRunConfig(run.id, {
    mode: "execute",
    permissionMode: "ask",
    providerId: "recovery-local",
  });
  for (const [type, id] of [
    ["engine.tool_execution_start", "A"],
    ["engine.tool_execution_start", "B"],
    ["engine.tool_execution_end", "B"],
    ["engine.tool_execution_end", "A"],
  ] as const)
    store.emit({
      type,
      sessionId: session.id,
      runId: run.id,
      payload: { toolCallId: id, tool: "mcp_fixture_effect" },
    });
  store.saveAgentGroup({
    id: "safe-batch",
    projectId: project.id,
    permissionMode: "ask",
    status: "running",
    depth: 0,
    tasks: [{ id: "safe", prompt: "continue only after settled" }],
  });
  store.saveAgentGroupTask("safe-batch", "safe", "running", {
    taskId: "safe",
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    worktreePath: root,
  });
  store.close();
  const host = new RuntimeHost(root);
  await host.start();
  try {
    await expect
      .poll(() => host.store.getRun(run.id)?.status, { timeout: 12000 })
      .toBe("succeeded");
    expect(calls).toBe(1);
    expect(
      host.store
        .listEvents(0, 1000)
        .some(
          (event) => event.type === "run.resumed" && event.runId === run.id,
        ),
    ).toBe(true);
    expect(
      host.store.db.prepare("SELECT attempt FROM runs WHERE id=?").get(run.id),
    ).toMatchObject({ attempt: 2 });
  } finally {
    await host.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20000);
it("real Host restart never auto-resumes an unresolved A side effect hidden by B completion", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-call-reopen-"),
  );
  const store = new RuntimeStore(root);
  const project = store.createProject({ rootPath: root });
  const session = store.createSession(project.id, "crashed worker");
  const run = store.createRun(session.id);
  store.updateRun(run.id, "running");
  store.setRunConfig(run.id, { mode: "execute", permissionMode: "yolo" });
  for (const [type, id] of [
    ["engine.tool_execution_start", "A"],
    ["engine.tool_execution_start", "B"],
    ["engine.tool_execution_end", "B"],
    ["assistant.delta", ""],
  ] as const)
    store.emit({
      type,
      sessionId: session.id,
      runId: run.id,
      payload: { toolCallId: id, tool: "mcp_effect" },
    });
  store.saveAgentGroup({
    id: "crashed-batch",
    projectId: project.id,
    permissionMode: "yolo",
    status: "running",
    depth: 0,
    tasks: [{ id: "task", prompt: "do not repeat" }],
  });
  store.saveAgentGroupTask("crashed-batch", "task", "running", {
    taskId: "task",
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    worktreePath: root,
  });
  store.close();
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  await host.start();
  try {
    expect(host.store.getRun(run.id)?.status).toBe("unknown");
    await expect(
      client.request("resumeRun", { runId: run.id }),
    ).rejects.toThrow(/cannot be resumed|unknown/);
    expect(host.store.getRun(run.id)?.status).toBe("unknown");
    expect(host.store.listRuns()).toHaveLength(1);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
