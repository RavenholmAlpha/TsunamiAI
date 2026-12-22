import { chmodSync, existsSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import {
  continueSolveReport,
  createGroundedSolveReport,
  readSciReport,
  saveSciReport,
  upsertSciReportStep,
} from "../src/runtime/sci/sci-report-store.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type {
  AppSnapshot,
  PermissionMode,
  PlanVersion,
  QueuedMessage,
  RunEvent,
} from "../src/shared/contracts.js";
import type {
  SciSolveReport,
  SciSolveReportExportResult,
  SciSolveReportListItem,
} from "../src/shared/sci-report-contracts.js";
import { reportStatusLabel } from "../src/shared/sci-report-labels.js";
import { writeFakeKernel } from "./sci-kernel-fixture.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A Host with a project and a model that answers with what answer returns for a request. */
async function fixture(
  answer: (projectRoot: string) => unknown = () => ({
    delta: { content: "Solved" },
    finish_reason: "stop",
  }),
) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-solve-mode-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const requests: string[] = [];
  let refusal: number | undefined;
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", async () => {
      requests.push(body);
      if (refusal) {
        response.writeHead(refusal, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "refused" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({
          choices: [await answer(projectRoot)],
        })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("No model port");

  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const project = (await client.request("createProject", {
    rootPath: projectRoot,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "solve-fixture",
    name: "Solve fixture",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    modelId: "fixture",
    contextWindow: 32_768,
    apiKey: "fixture",
    tools: true,
    enabled: true,
  });
  const events: RunEvent[] = [];
  client.onEvent((event) => events.push(event));
  const solve = async (
    permissionMode: PermissionMode = "ask",
    prompt = "Derive the emission probability of a twisted photon",
    sessionId?: string,
  ) => {
    sessionId ??= (
      (await client.request("createSession", {
        projectId: project.id,
        mode: "solve",
      })) as { id: string }
    ).id;
    await client.request("enqueueMessage", {
      id: `solve-${crypto.randomUUID()}`,
      sessionId,
      prompt,
      mode: "solve",
      permissionMode,
      providerId: "solve-fixture",
    });
  };
  const event = (type: string) =>
    expect
      .poll(() => events.find((item) => item.type === type), {
        timeout: 45_000,
      })
      .toBeDefined()
      .then(() => events.find((item) => item.type === type) as RunEvent);
  const refuse = (status: number) => {
    refusal = status;
  };
  /** What the window has been told about the status of reports; it reads them again then. */
  const told = () =>
    events
      .filter(({ type }) => type === "sci.report.updated")
      .map(({ payload }) => payload.status);
  return {
    client,
    project,
    projectRoot,
    requests,
    events,
    event,
    solve,
    refuse,
    told,
    root,
  };
}

/** The answer of a model that calls tools, all in one message. */
function toolCalls(...calls: Array<[name: string, args: object]>) {
  return {
    delta: {
      tool_calls: calls.map(([name, args], index) => ({
        index,
        id: `call-${crypto.randomUUID()}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      })),
    },
    finish_reason: "tool_calls",
  };
}

function toolCall(name: string, args: object) {
  return toolCalls([name, args]);
}

it("runs a solve-mode message queued through the Host", async () => {
  const { client, project, requests } = await fixture();
  const session = (await client.request("createSession", {
    projectId: project.id,
    mode: "execute",
  })) as { id: string };

  const queued = (await client.request("enqueueMessage", {
    id: "solve-1",
    sessionId: session.id,
    prompt: "/solve Derive the emission probability of a twisted photon",
    mode: "solve",
    permissionMode: "ask",
    providerId: "solve-fixture",
  })) as QueuedMessage;
  expect(queued).toMatchObject({ id: "solve-1", mode: "solve" });

  await expect.poll(() => requests.length, { timeout: 45_000 }).toBe(1);
  expect(requests[0]).toContain("Solve Report mode is active");
  const { sessions } = (await client.request("snapshot")) as AppSnapshot;
  expect(sessions).toMatchObject([{ id: session.id, mode: "solve" }]);
}, 60_000);

describe("a solve-mode run", () => {
  it("answers even if its report cannot be written, and says that there is none", async () => {
    const { client, project, projectRoot, requests, events, solve } =
      await fixture();
    await fs.writeFile(path.join(projectRoot, "runs"), "not a directory");
    const said = async (runs: number) => {
      await expect
        .poll(() => events.filter((e) => e.type === "run.finished").length, {
          timeout: 45_000,
        })
        .toBe(runs);
      const { sessionId } = events.find((e) => e.type === "run.finished")!;
      const { items } = (await client.request("listSessionMessages", {
        projectId: project.id,
        sessionId,
      })) as { items: AppSnapshot["messages"] };
      return items.filter(({ role }) => role === "assistant");
    };
    await solve();
    expect(await said(1)).toMatchObject([
      { text: expect.stringMatching(/没有生成求解报告.*ENOTDIR/s) },
      { text: "Solved" },
    ]);
    expect(requests).toHaveLength(1);
    expect(events.some((item) => item.type === "run.failed")).toBe(false);

    await client.request("setSetting", { key: "language", value: "en-US" });
    const { sessionId } = events.find((e) => e.type === "run.finished")!;
    await solve("ask", "And for a linearly polarized field?", sessionId);
    expect(await said(2)).toMatchObject([
      {},
      {},
      { text: expect.stringMatching(/no solve report.*ENOTDIR/s) },
      { text: "Solved" },
    ]);
  }, 60_000);

  it("keeps its answer if the report cannot be completed", async () => {
    const { projectRoot, event, solve, told } = await fixture((projectRoot) => {
      const reports = path.join(projectRoot, "runs", "reports");
      for (const report of readdirSync(reports))
        chmodSync(path.join(reports, report), 0o500);
      return { delta: { content: "Solved" }, finish_reason: "stop" };
    });
    const reports = path.join(projectRoot, "runs", "reports");
    cleanups.push(async () => {
      for (const report of readdirSync(reports))
        chmodSync(path.join(reports, report), 0o700);
    });
    await solve();
    await event("run.finished");
    expect(told()).toEqual(["grounding", "unfinished"]);
  }, 60_000);

  it("leaves a report that says how the run ended", async () => {
    const { client, project, event, solve, refuse } = await fixture();
    refuse(401);
    await solve();
    await event("run.failed");
    const { reports } = (await client.request("sciReportsList", {
      projectId: project.id,
    })) as { reports: SciSolveReportListItem[] };
    expect(reports).toMatchObject([{ status: "failed", stepCount: 0 }]);
  }, 60_000);

  it("tells the window how its report ended when the user stops it", async () => {
    const { client, project, events, event, solve } = await fixture(() =>
      toolCall("write", { path: "notes.md", content: "W" }),
    );
    await solve();
    // The call waits for the user's leave, so the run is at work.
    const { runId, sessionId } = await event("approval.created");
    await client.request("abortRun", { runId });
    const told = () =>
      events
        .filter(({ type }) => type === "sci.report.updated")
        .map(({ projectId, sessionId, payload: { reportId, status } }) => ({
          projectId,
          sessionId,
          reportId,
          status,
        }));
    await expect
      .poll(() => told().at(-1)?.status, { timeout: 10_000 })
      .toBe("unfinished");
    const { reports } = (await client.request("sciReportsList", {
      projectId: project.id,
    })) as { reports: SciSolveReportListItem[] };
    expect(reports).toMatchObject([{ status: "unfinished" }]);
    // The window lists the report again and opens it in the conversation of the run only.
    expect(told().at(-1)).toEqual({
      projectId: project.id,
      sessionId,
      reportId: reports[0]?.reportId,
      status: "unfinished",
    });
    expect(events.map(({ type }) => type)).toContain("run.cancelled");
  }, 60_000);

  it.skipIf(process.platform === "win32")(
    "works on its report only until it ends, also if the project folder is away then",
    async () => {
      let running: unknown;
      const answers: Array<() => unknown> = [
        () =>
          toolCall("sci_report_upsert_step", {
            step_id: "step-001",
            title: "Phase integral",
            method_choice_reason: "r",
            derivation_markdown: "d",
          }),
        async () => {
          running = await shown();
          await fs.rename(projectRoot, `${projectRoot} away`);
          return { delta: { content: "Solved" }, finish_reason: "stop" };
        },
      ];
      const { client, project, projectRoot, event, solve, told } =
        await fixture(() => answers.shift()?.());
      /** The status in the list and in the report, and whether the exported file says the same. */
      const shown = async () => {
        const projectId = project.id;
        const { reports } = (await client.request("sciReportsList", {
          projectId,
        })) as { reports: SciSolveReportListItem[] };
        const { reportId, status } = reports[0]!;
        const { report } = (await client.request("sciReportRead", {
          projectId,
          reportId,
        })) as { report: SciSolveReport };
        const { absolutePath } = (await client.request("sciReportExportHtml", {
          projectId,
          reportId,
        })) as SciSolveReportExportResult;
        const html = await fs.readFile(absolutePath, "utf8");
        return [
          status,
          report.status,
          html.includes(reportStatusLabel(status, true)),
        ];
      };
      await solve("full");
      await event("run.finished");
      expect(told()).toEqual(["grounding", "deriving", "unfinished"]);
      await fs.rename(`${projectRoot} away`, projectRoot);
      expect(running).toEqual(["deriving", "deriving", true]);
      expect(await shown()).toEqual(["unfinished", "unfinished", true]);
    },
    60_000,
  );

  it("has a failed tool call as a failure in the conversation", async () => {
    const calls: Array<[string, object]> = [
      ["sci_compute", { task: { operation: "integrate" } }],
      ["sci_report_finalize", { summary: "W" }],
    ];
    let call = 0;
    const { client, project, requests, root, events, event, solve } =
      await fixture(() => {
        const next = calls[call++];
        return next
          ? toolCall(...next)
          : { delta: { content: "Solved" }, finish_reason: "stop" };
      });
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        `if (method === "compute") reply({ status: "error", run_id: "r", error: { message: "x is not declared" } });
         else reply({ channels: {} })`,
      ),
    });
    await solve("full");
    const { sessionId } = await event("run.finished");
    expect(
      events
        .filter(({ type }) => /^tool\.(failed|succeeded)$/.test(type))
        .map(({ type, payload }) => [type, payload.tool]),
    ).toEqual(calls.map(([name]) => ["tool.failed", name]));
    const { items } = (await client.request("listSessionMessages", {
      projectId: project.id,
      sessionId,
    })) as { items: AppSnapshot["messages"] };
    const answers = items.filter(({ role }) => role === "tool");
    expect(answers).toMatchObject([
      {
        toolState: "failed",
        text: expect.stringMatching(/^\{.*not declared/s),
      },
      { toolState: "failed", text: expect.stringMatching(/unknown: summary/) },
    ]);
    expect(requests.at(-1)).toContain("unknown: summary");
  }, 60_000);

  it("continues the report of its conversation", async () => {
    let next: Array<[string, object]> = [];
    const { client, project, projectRoot, requests, root, events, solve } =
      await fixture(() => {
        const call = next.shift();
        return call
          ? toolCall(...call)
          : { delta: { content: "In the chat" }, finish_reason: "stop" };
      });
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        `if (method === "route") write("query", params.query);
         reply({ channels: { channel_a_relevance: method === "route" && count === 1 ? [{ block_id: "blk-1", title: "Twisted photons", text: "W" }] : [] } })`,
      ),
    });
    const ended = async (runs: number) => {
      await expect
        .poll(() => events.filter((e) => e.type === "run.finished").length, {
          timeout: 45_000,
        })
        .toBe(runs);
      const { reports } = (await client.request("sciReportsList", {
        projectId: project.id,
      })) as { reports: SciSolveReportListItem[] };
      return reports.map(
        ({ reportId }) => readSciReport(projectRoot, reportId)!,
      );
    };
    const step = (step_id: string, title: string): [string, object] => [
      "sci_report_upsert_step",
      { step_id, title, method_choice_reason: "r", derivation_markdown: "d" },
    ];
    const finalize: [string, object] = [
      "sci_report_finalize",
      { final_answer_bullets: ["W = 1"] },
    ];

    next = [step("step-001", "Phase integral"), finalize];
    await solve("full");
    const [first] = await ended(1);
    expect(first).toMatchObject({ status: "completed", steps: [{}] });

    // A question about the report leaves it completed, with the answer.
    const { sessionId } = events.find((e) => e.type === "run.finished")!;
    const asked = requests.length;
    await solve("full", "And for xi = 5?", sessionId);
    const second = await ended(2);
    expect(second).toMatchObject([
      {
        reportId: first!.reportId,
        status: "completed",
        title: first!.title,
        goal: first!.goal,
        knowledgeRoute: { channelA: [{ blockId: "blk-1" }] },
        followUps: [{ question: "And for xi = 5?", answer: "In the chat" }],
      },
    ]);
    expect(second).toHaveLength(1);
    for (const known of [first!.reportId, "Phase integral", "step-001"])
      expect(requests[asked]).toContain(known);
    expect(
      await fs.readFile(path.join(root, "kernel", "query"), "utf8"),
    ).toMatch(/twisted photon.*xi = 5/);

    // Work that was not finalized is not completed.
    next = [step("step-002", "Strong field")];
    await solve("full", "Work it out", sessionId);
    const [third] = await ended(3);
    expect(third).toMatchObject({
      status: "unfinished",
      steps: [{ stepId: "step-001" }, { stepId: "step-002" }],
      followUps: [{}, { question: "Work it out", answer: "In the chat" }],
    });

    // Another problem gets its own report, and the old one stays as it was.
    next = [
      ["sci_report_init", { title: "Pair creation", new_report: true }],
      step("step-001", "Another problem"),
      finalize,
    ];
    await solve("full", "Now derive pair creation", sessionId);
    const fourth = await ended(4);
    expect(fourth).toHaveLength(2);
    expect(fourth).toMatchObject([
      {
        title: "Pair creation",
        status: "completed",
        steps: [{ title: "Another problem" }],
        goal: { question: "Now derive pair creation" },
      },
      { ...third, updatedAt: expect.any(String) },
    ]);

    await solve("full", "Derive it for another conversation");
    expect(await ended(5)).toHaveLength(3);
  }, 90_000);

  it("goes on in a branch from the report as it was before the messages that the branch leaves out", async () => {
    let next: Array<[string, object]> = [];
    const { client, project, projectRoot, requests, events, solve } =
      await fixture(() => {
        const call = next.shift();
        return call
          ? toolCall(...call)
          : { delta: { content: "In the chat" }, finish_reason: "stop" };
      });
    /** The reports of a conversation after so many runs. */
    const reports = async (runs: number, sessionId: string) => {
      await expect
        .poll(() => events.filter((e) => e.type === "run.finished").length, {
          timeout: 45_000,
        })
        .toBe(runs);
      const { reports } = (await client.request("sciReportsList", {
        projectId: project.id,
        sessionId,
      })) as { reports: SciSolveReportListItem[] };
      return reports
        .map(({ reportId }) => readSciReport(projectRoot, reportId)!)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    };
    const step = (step_id: string, title: string): [string, object] => [
      "sci_report_upsert_step",
      { step_id, title, method_choice_reason: "r", derivation_markdown: title },
    ];
    const answer = (bullet: string): [string, object] => [
      "sci_report_finalize",
      { final_answer_bullets: [bullet] },
    ];
    const branch = async (sessionId: string, keepUserTurns: number) =>
      (
        (await client.request("forkSession", {
          sessionId,
          keepUserTurns,
        })) as { id: string }
      ).id;

    next = [step("step-001", "Phase integral"), answer("W = 1")];
    await solve("full");
    await expect
      .poll(() => events.some((e) => e.type === "run.finished"), {
        timeout: 45_000,
      })
      .toBe(true);
    const { sessionId } = events.find((e) => e.type === "run.finished")!;
    const [first] = await reports(1, sessionId!);
    // The second message changes the report, the third one opens another.
    next = [
      step("step-001", "Corrected integral"),
      step("step-002", "Numbers"),
      answer("W = 2"),
    ];
    await solve("full", "And for xi = 5?", sessionId);
    await reports(2, sessionId!);
    next = [
      ["sci_report_init", { title: "Pair creation", new_report: true }],
      step("step-001", "Vacuum"),
      answer("It decays."),
    ];
    await solve("full", "Now derive pair creation", sessionId);
    const ofConversation = await reports(3, sessionId!);
    expect(ofConversation).toMatchObject([
      { steps: [{ title: "Corrected integral" }, { title: "Numbers" }] },
      { title: "Pair creation" },
    ]);

    // The branch keeps the first message and asks another second one.
    const asInTheFirst = {
      status: "completed",
      title: first!.title,
      goal: first!.goal,
      steps: [{ title: "Phase integral" }],
      summary: { finalAnswerBullets: ["W = 1"] },
    };
    const branched = await branch(sessionId!, 1);
    const asked = requests.length;
    await solve("full", "And for xi = 2?", branched);
    expect(await reports(4, branched)).toMatchObject([
      {
        ...asInTheFirst,
        followUps: [{ question: "And for xi = 2?", answer: "In the chat" }],
      },
    ]);
    expect(requests[asked]).toContain("This message continues the report");
    for (const leftOut of ["Corrected integral", "Numbers", "Pair creation"])
      expect(requests[asked]).not.toContain(leftOut);
    // The report is in the first conversation also for a branch of a branch without runs.
    const twig = await branch(await branch(sessionId!, 2), 1);
    await solve("full", "And for xi = 3?", twig);
    expect(await reports(5, twig)).toMatchObject([
      {
        ...asInTheFirst,
        followUps: [{ question: "And for xi = 3?", answer: "In the chat" }],
      },
    ]);
    expect(await reports(5, sessionId!)).toEqual(ofConversation);

    // A branch that keeps nothing of the conversation asks a question of its own.
    const fresh = await branch(sessionId!, 0);
    await solve("full", "Derive pair creation", fresh);
    expect(await reports(6, fresh)).toMatchObject([
      {
        goal: { question: "Derive pair creation" },
        steps: [{ title: "Final answer of the model" }],
      },
    ]);
  }, 120_000);

  it("writes the report calls of one message in the order of the message", async () => {
    let next: Array<[string, object]> = [];
    const { client, project, projectRoot, root, events, solve } = await fixture(
      () => {
        const calls = next;
        next = [];
        return calls.length > 0
          ? toolCalls(...calls)
          : { delta: { content: "In the chat" }, finish_reason: "stop" };
      },
    );
    // Looking up a cited block takes the library a moment.
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        `if (method === "show") setTimeout(() => reply({ block_id: params.block_id }), 300);
         else reply({ channels: {} })`,
      ),
    });
    const reports = async (runs: number) => {
      await expect
        .poll(() => events.filter((e) => e.type === "run.finished").length, {
          timeout: 45_000,
        })
        .toBe(runs);
      const { reports } = (await client.request("sciReportsList", {
        projectId: project.id,
      })) as { reports: SciSolveReportListItem[] };
      return reports
        .map(({ reportId }) => readSciReport(projectRoot, reportId)!)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    };
    const init = (args: object): [string, object] => [
      "sci_report_init",
      {
        conventions: [{ name: "units", value: "ħ = 1", source_block_id: "b" }],
        ...args,
      },
    ];
    const step = (step_id: string, title: string, cited: string[] = []) =>
      [
        "sci_report_upsert_step",
        {
          step_id,
          title,
          method_choice_reason: "r",
          derivation_markdown: "d",
          source_block_ids: cited,
        },
      ] satisfies [string, object];
    const finalize = (answer: string): [string, object] => [
      "sci_report_finalize",
      { final_answer_bullets: [answer] },
    ];

    next = [
      init({ title: "Twisted photon" }),
      step("step-001", "Volkov state", ["b"]),
      step("step-002", "Matrix element"),
      step("step-003", "Probability"),
      finalize("W = 1"),
    ];
    await solve("full");
    const [first] = await reports(1);
    expect(first).toMatchObject({ status: "completed" });
    expect(first!.steps.map(({ stepId }) => stepId)).toEqual([
      "step-001",
      "step-002",
      "step-003",
    ]);

    // Another problem: what follows its sci_report_init belongs to its report.
    next = [
      init({ title: "Oscillator", question: "E_0?", new_report: true }),
      step("step-001", "Hamiltonian"),
      step("step-002", "Ground state"),
      finalize("E_0 = ω/2"),
    ];
    const { sessionId } = events.find((e) => e.type === "run.finished")!;
    await solve("full", "Another problem: the oscillator", sessionId);
    expect(await reports(2)).toMatchObject([
      {
        title: "Twisted photon",
        status: "completed",
        steps: first!.steps.map(({ title }) => ({ title })),
        summary: { finalAnswerBullets: ["W = 1"] },
      },
      {
        title: "Oscillator",
        status: "completed",
        steps: [{ title: "Hamiltonian" }, { title: "Ground state" }],
        summary: { finalAnswerBullets: ["E_0 = ω/2"] },
      },
    ]);
  }, 90_000);

  it("gives every problem of a message a report of its own", async () => {
    let next: Array<[string, object]> = [];
    const { client, project, projectRoot, requests, root, events, solve } =
      await fixture(() => {
        const call = next.shift();
        return call
          ? toolCall(...call)
          : { delta: { content: "In the chat" }, finish_reason: "stop" };
      });
    // The model does not cite its computations.
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        `const run_id = "run-" + count;
         if (method === "compute") fs.writeFileSync(
           path.join(params.project_root, "runs", run_id + ".json"),
           JSON.stringify({ result: { status: "success" } }),
         );
         reply({ status: "success", run_id, channels: {} })`,
      ),
    });
    const ended = async (runs: number, sessionId?: string) => {
      await expect
        .poll(() => events.filter((e) => e.type === "run.finished").length, {
          timeout: 45_000,
        })
        .toBe(runs);
      const { reports } = (await client.request("sciReportsList", {
        projectId: project.id,
        sessionId,
      })) as { reports: SciSolveReportListItem[] };
      return reports
        .map(({ reportId }) => readSciReport(projectRoot, reportId)!)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    };
    const init = (title: string, more = {}): [string, object] => [
      "sci_report_init",
      { title, question: `${title}?`, ...more },
    ];
    const work = (title: string, step_id = "step-001"): typeof next => [
      ["sci_compute", { task: { operation: "simplify", expression: "x" } }],
      [
        "sci_report_upsert_step",
        { step_id, title, method_choice_reason: "r", derivation_markdown: "d" },
      ],
    ];
    const finalize = (answer: string): [string, object] => [
      "sci_report_finalize",
      { final_answer_bullets: [answer] },
    ];
    const another = { new_report: true };

    next = [
      init("Photon"),
      ...work("Volkov state"),
      finalize("W = 1"),
      init("Pairs", another),
      ...work("Vacuum"),
      init("Oscillator", another),
      ...work("Hamiltonian"),
      finalize("E_0 = 1/2"),
    ];
    await solve("full");
    const first = await ended(1);
    expect(first).toMatchObject([
      {
        title: "Photon",
        goal: { question: "Photon?" },
        status: "completed",
        steps: [{ title: "Volkov state", runIds: ["run-1"] }],
        summary: { finalAnswerBullets: ["W = 1"] },
      },
      {
        title: "Pairs",
        status: "unfinished",
        steps: [{ title: "Vacuum", runIds: ["run-2"] }],
        summary: { finalAnswerBullets: [] },
      },
      {
        title: "Oscillator",
        status: "completed",
        steps: [{ title: "Hamiltonian", runIds: ["run-3"] }],
        summary: { finalAnswerBullets: ["E_0 = 1/2"] },
      },
    ]);

    // Of a later message, the first problem belongs to the report that was opened last.
    const { sessionId } = events.find((e) => e.type === "run.finished")!;
    next = [
      ...work("Levels", "step-002"),
      finalize("E_n = n + 1/2"),
      init("Rotor", another),
      ...work("Angular momentum"),
      finalize("l (l + 1)"),
    ];
    const asked = requests.length;
    await solve("full", "All levels? And a rotor?", sessionId);
    const second = await ended(2);
    expect(requests[asked]).toContain('continues the report \\"Oscillator\\"');
    expect(second.slice(0, 2)).toEqual(first.slice(0, 2));
    expect(second.slice(2)).toMatchObject([
      {
        title: "Oscillator",
        status: "completed",
        steps: [
          { title: "Hamiltonian", runIds: ["run-3"] },
          { title: "Levels", runIds: ["run-4"] },
        ],
        summary: { finalAnswerBullets: ["E_n = n + 1/2"] },
        followUps: [
          {
            question: "All levels? And a rotor?",
            before: { summary: { finalAnswerBullets: ["E_0 = 1/2"] } },
          },
        ],
      },
      {
        title: "Rotor",
        status: "completed",
        steps: [{ title: "Angular momentum", runIds: ["run-5"] }],
        summary: { finalAnswerBullets: ["l (l + 1)"] },
      },
    ]);

    // The conversation goes on with the last one, a branch with the last one that it has seen.
    await solve("full", "And its degeneracy?", sessionId);
    expect(await ended(3)).toMatchObject([
      {},
      {},
      { followUps: [{}] },
      { title: "Rotor", followUps: [{ question: "And its degeneracy?" }] },
    ]);
    const branch = (await client.request("forkSession", {
      sessionId,
      keepUserTurns: 1,
    })) as { id: string };
    await solve("full", "All levels?", branch.id);
    expect(await ended(4, branch.id)).toMatchObject([
      {
        title: "Oscillator",
        steps: [{ title: "Hamiltonian" }],
        followUps: [{ question: "All levels?" }],
      },
    ]);
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "ends the scripts that it started when the user stops it",
    async () => {
      // With the real kernel: one script inside the tool call, one as a background job.
      const script = (name: string) =>
        [
          "import os, pathlib, time",
          `pathlib.Path(${JSON.stringify(`${name}.pid`)}).write_text(str(os.getpid()))`,
          "time.sleep(40)",
          `pathlib.Path(${JSON.stringify(`${name}.late`)}).write_text("written after the stop")`,
        ].join("\n");
      const { client, root, event, solve } = await fixture(() =>
        toolCalls(
          ["sci_run_script", { code: script(path.join(root, "waited")) }],
          [
            "sci_run_script",
            { code: script(path.join(root, "background")), async: true },
          ],
        ),
      );
      client.onEvent(({ type, payload }) => {
        if (type === "approval.created")
          void client.request("approve", {
            approvalId: payload.id,
            allowed: true,
          });
      });
      await solve();
      const { runId } = await event("run.started");
      const pids = new Map<string, number>();
      for (const name of ["waited", "background"])
        await expect
          .poll(
            async () => {
              const pid = await fs
                .readFile(path.join(root, `${name}.pid`), "utf8")
                .catch(() => "");
              if (pid) pids.set(name, Number(pid));
              return pid;
            },
            { timeout: 45_000 },
          )
          .not.toBe("");
      const running = () =>
        [...pids].flatMap(([name, pid]) => {
          try {
            process.kill(pid, 0);
            return [name];
          } catch {
            return [];
          }
        });
      cleanups.push(async () => {
        for (const name of running()) process.kill(pids.get(name)!, "SIGKILL");
      });

      await client.request("abortRun", { runId });

      await expect.poll(running, { timeout: 10_000 }).toEqual([]);
      expect(readdirSync(root).filter((name) => /late$/.test(name))).toEqual(
        [],
      );
    },
    90_000,
  );

  it("tells the model when the library did not answer", async () => {
    const { client, requests, root, event, solve } = await fixture();
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        "process.exit(3)",
      ),
    });
    await solve();
    await event("run.finished");
    expect(requests[0]).toContain("The literature libraries did not answer");
    expect(requests[0]).not.toContain("has already been executed");
  }, 60_000);

  it("scans a folder of the user and announces the end even after it was stopped", async () => {
    const papers = path.resolve("/papers");
    const { client, projectRoot, root, event, solve } = await fixture(() =>
      toolCall("sci_radar_scan", { source: papers }),
    );
    await client.request("setSetting", {
      key: "sciPythonPath",
      value: await writeFakeKernel(
        path.join(root, "kernel"),
        `globalThis.status = method === "job_cancel" ? "cancelled" : globalThis.status ?? "running";
         if (method === "job_submit") write("submitted", JSON.stringify(params));
         if (method === "route") reply({ channels: {} });
         else reply({ job_id: "scijob_1", kind: "radar_scan", status, started_at: "" })`,
      ),
    });
    await client.request("sciUpdateExternalRoots", { roots: [papers] });
    client.onEvent(({ type, payload }) => {
      if (type === "approval.created")
        void client.request("approve", {
          approvalId: payload.id,
          allowed: true,
        });
    });
    await solve();
    const submitted = path.join(root, "kernel", "submitted");
    await expect
      .poll(() => existsSync(submitted), { timeout: 45_000 })
      .toBe(true);
    expect(JSON.parse(await fs.readFile(submitted, "utf8"))).toMatchObject({
      allowed_external_roots: [projectRoot, papers],
    });
    const { runId } = await event("run.started");
    await client.request("abortRun", { runId });
    const ended = await event("sci.task.finished");
    expect(ended.payload).toEqual({
      jobId: "scijob_1",
      kind: "radar_scan",
      status: "cancelled",
    });
    // The run is over; the conversation must not react to it any more.
    expect(ended).not.toHaveProperty("runId");
  }, 60_000);

  it.each<PermissionMode>(["ask", "auto"])(
    "asks once before the library is changed, in %s mode",
    async (permissionMode) => {
      let answered = false;
      const { client, root, requests, events, event, solve } = await fixture(
        () => {
          if (answered)
            return { delta: { content: "Solved" }, finish_reason: "stop" };
          answered = true;
          return toolCall("sci_radar_scan", { source: "/papers" });
        },
      );
      await client.request("setSetting", {
        key: "sciPythonPath",
        value: await writeFakeKernel(
          path.join(root, "kernel"),
          `if (method === "route") reply({ channels: {} });
           else reply({ job_id: "scijob_1", kind: "radar_scan", status: "succeeded", started_at: "", result: { scanned_files: 7 } })`,
        ),
      });
      let status: unknown;
      client.onEvent(async ({ type, sessionId, payload }) => {
        if (type !== "approval.created") return;
        const { sessions } = (await client.request("snapshot")) as AppSnapshot;
        status = sessions.find(({ id }) => id === sessionId)?.status;
        await client.request("approve", {
          approvalId: payload.id,
          allowed: true,
        });
      });
      await solve(permissionMode);
      await event("run.finished");
      expect(status).toBe("waiting");
      expect(requests.at(-1)).toContain("scanned_files");
      expect(
        events
          .filter(({ type }) => type === "approval.created")
          .map(({ payload: { tool, risk } }) => ({ tool, risk })),
      ).toEqual([
        {
          tool: "sci_radar_scan",
          risk: "Scans files in read-only mode to update L0 discovery radar.",
        },
      ]);
    },
    60_000,
  );
});

it("does not attribute a method card without sources to the papers that the routing found", async () => {
  const { client, project, projectRoot, root } = await fixture();
  await client.request("setSetting", {
    key: "sciPythonPath",
    value: await writeFakeKernel(
      path.join(root, "kernel"),
      `if (method === "card_add") write("card", JSON.stringify(params.card));
       reply({ card_id: "card-1" })`,
    ),
  });
  const report = createGroundedSolveReport({
    projectRoot,
    projectId: project.id,
    sessionId: "session",
    prompt: "W?",
    routeResult: {
      channels: { channel_a_relevance: [{ block_id: "blk-a", text: "W" }] },
    },
  });
  const candidateMethodCard = {
    mathematicalForm: "f",
    coreObstacle: "o",
    transformationEffect: "e",
    validityRegime: "v",
  };
  const promote = async (anchorBlockIds?: string[]) => {
    saveSciReport(projectRoot, {
      ...report,
      summary: {
        ...report.summary,
        candidateMethodCard: { ...candidateMethodCard, anchorBlockIds },
      },
    });
    await client.request("sciReportPromoteCard", {
      projectId: project.id,
      reportId: report.reportId,
    });
    const card = await fs.readFile(path.join(root, "kernel", "card"), "utf8");
    return JSON.parse(card).anchor_block_ids;
  };
  expect(await promote()).toEqual([]);
  expect(await promote(["blk-b"])).toEqual(["blk-b"]);
}, 60_000);

it("keeps what is written into a report while its method card is stored", async () => {
  const { client, project, projectRoot, root } = await fixture();
  const kernel = path.join(root, "kernel");
  await client.request("setSetting", {
    key: "sciPythonPath",
    value: await writeFakeKernel(
      kernel,
      `if (method === "card_add") {
         write("asked", "");
         const stored = setInterval(() => {
           if (!fs.existsSync(path.join(__dirname, "stored"))) return;
           clearInterval(stored);
           reply({ card_id: "card-1" });
         }, 20);
       } else reply({})`,
    ),
  });
  const { reportId, ...report } = createGroundedSolveReport({
    projectRoot,
    projectId: project.id,
    sessionId: "session",
    prompt: "W?",
  });
  saveSciReport(projectRoot, {
    ...report,
    reportId,
    summary: {
      ...report.summary,
      candidateMethodCard: {
        mathematicalForm: "f",
        coreObstacle: "o",
        transformationEffect: "e",
        validityRegime: "v",
      },
    },
  });
  const promoted = client.request("sciReportPromoteCard", {
    projectId: project.id,
    reportId,
  });
  await expect
    .poll(() => existsSync(path.join(kernel, "asked")), { timeout: 20_000 })
    .toBe(true);
  // The next message of the conversation is being worked on.
  upsertSciReportStep(projectRoot, reportId, {
    stepId: "step-001",
    title: "Phase",
    originKind: "ai_draft",
    derivationStatus: "not_assessed",
    methodChoiceReason: "",
    derivationMarkdown: "W = 1",
    equations: [],
  });
  await fs.writeFile(path.join(kernel, "stored"), "");
  await promoted;
  const after = readSciReport(projectRoot, reportId);
  expect(after?.summary.promotedCardId).toBe("card-1");
  expect(after?.steps.map(({ stepId }) => stepId)).toEqual(["step-001"]);
}, 60_000);

it("ends the report of a run that the Host finds interrupted", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-solve-mode-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  const store = new RuntimeStore(path.join(root, "data"));
  const project = store.createProject({ rootPath: projectRoot, name: "p" });
  const lostRun = (prompt: string) => {
    const session = store.createSession(project.id, prompt);
    const run = store.createRun(session.id);
    store.updateRun(run.id, "running");
    return { projectRoot, sessionId: session.id, runId: run.id, prompt };
  };
  const working = createGroundedSolveReport({
    projectId: project.id,
    ...lostRun("Derive W"),
  });
  // A question about a finished report, whose run had not written anything yet.
  const asking = lostRun("Why?");
  const finished = saveSciReport(projectRoot, {
    ...createGroundedSolveReport({
      projectId: project.id,
      ...asking,
      runId: "an earlier run",
      prompt: "Derive W",
    }),
    status: "completed",
  });
  continueSolveReport(finished, {
    ...asking,
    queries: { rawQuery: "Why?", abstractQuery: "" },
  });
  store.close();

  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  expect(readSciReport(projectRoot, working.reportId)).toMatchObject({
    status: "unfinished",
  });
  expect(readSciReport(projectRoot, finished.reportId)).toMatchObject({
    status: "completed",
    followUps: [{ question: "Why?" }],
  });

  // A window that stayed open lists the reports again when it hears of one.
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const told: unknown[] = [];
  client.onEvent(({ type, projectId, sessionId, payload }) => {
    if (type === "sci.report.updated")
      told.push({ projectId, sessionId, ...payload });
  });
  await client.request("listActiveRuns", {});
  const ended = ({ reportId, sessionId }: typeof working, status: string) => ({
    projectId: project.id,
    sessionId,
    reportId,
    status,
  });
  await expect
    .poll(() => told)
    .toEqual([ended(working, "unfinished"), ended(finished, "completed")]);
}, 60_000);

it("shows a report in progress for a run that goes on, not for one that was lost while the project folder was away", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-solve-mode-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  const store = new RuntimeStore(path.join(root, "data"));
  const project = store.createProject({ rootPath: projectRoot, name: "p" });
  const session = store.createSession(project.id, "Derive W");
  const run = store.createRun(session.id);
  store.updateRun(run.id, "running");
  createGroundedSolveReport({
    projectRoot,
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    prompt: "Derive W",
  });
  store.close();

  await fs.rename(projectRoot, `${projectRoot} away`);
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  await fs.rename(`${projectRoot} away`, projectRoot);
  const reports = () =>
    client.request("sciReportsList", { projectId: project.id });
  expect(await reports()).toMatchObject({
    reports: [{ status: "unfinished" }],
  });
  // The user lets the run go on: it is queued first.
  host.store.reopenRun(run.id, true);
  expect(await reports()).toMatchObject({ reports: [{ status: "grounding" }] });
}, 60_000);

it("lets a model that plans read the library, not change it", async () => {
  let answered = false;
  const { client, project, requests, events, event, root } = await fixture(
    () => {
      if (answered)
        return { delta: { content: "Planned" }, finish_reason: "stop" };
      answered = true;
      return toolCall("sci_search", { query: "vortex photon" });
    },
  );
  await client.request("setSetting", {
    key: "sciPythonPath",
    value: await writeFakeKernel(
      path.join(root, "kernel"),
      `if (method === "search") reply({ results: [{ block_id: "found-block" }] });
       else reply({ query_plan: { kb_scopes_searched: ["global"] }, channels: {} })`,
    ),
  });
  const session = (await client.request("createSession", {
    projectId: project.id,
    mode: "plan",
  })) as { id: string };
  await client.request("enqueueMessage", {
    id: "plan-1",
    sessionId: session.id,
    prompt: "规划涡旋光子辐射概率的推导",
    mode: "plan",
    permissionMode: "ask",
    providerId: "solve-fixture",
  });
  await event("run.finished");
  const offered = JSON.parse(String(requests[0])).tools.map(
    (tool: { function: { name: string } }) => tool.function.name,
  );
  expect(offered).toEqual(expect.arrayContaining(["sci_route", "sci_show"]));
  for (const name of ["sci_ingest", "sci_run_script", "write", "bash", "agent"])
    expect(offered).not.toContain(name);
  expect(requests[0]).toContain("key terms in English");
  expect(events.some(({ type }) => type === "sci.kb.grounded")).toBe(false);
  expect(requests[1]).toContain("found-block");
  expect(events.some(({ type }) => type === "approval.created")).toBe(false);
}, 60_000);

it("works on in a session once the user has decided about its plan", async () => {
  const { client, project, event } = await fixture();
  const session = (await client.request("createSession", {
    projectId: project.id,
    mode: "plan",
  })) as { id: string };
  const send = (id: string, mode: "plan" | "solve") =>
    client.request("enqueueMessage", {
      id,
      sessionId: session.id,
      prompt: "Derive the emission probability",
      mode,
      permissionMode: "ask",
      providerId: "solve-fixture",
    });
  const message = async () =>
    (await client.request("getQueuedMessage", {
      id: "solve-1",
    })) as QueuedMessage;
  await send("plan-1", "plan");
  await event("run.finished");
  await send("solve-1", "solve");
  await expect.poll(message, { timeout: 45_000 }).toMatchObject({
    status: "failed",
    error: expect.stringContaining("PLAN_APPROVAL_REQUIRED"),
  });

  const plan = (await client.request("getPlan", {
    planId: `plan_${session.id}`,
  })) as PlanVersion;
  const decide = (approved: boolean) =>
    client.request("decidePlan", {
      planId: plan.id,
      version: plan.version,
      digest: plan.digest,
      approved,
      actor: "user",
    });
  await decide(true);
  // An approval can be taken back until the plan is carried out, a refusal cannot.
  expect(await decide(false)).toMatchObject({ status: "rejected" });
  await expect(decide(true)).rejects.toThrow("PLAN_CONFLICT");
  await client.request("retryQueuedMessage", { id: "solve-1" });
  await expect
    .poll(message, { timeout: 45_000 })
    .toMatchObject({ status: "sent" });
}, 60_000);
