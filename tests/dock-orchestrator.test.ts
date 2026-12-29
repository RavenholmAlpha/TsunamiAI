import { describe, expect, it } from "vitest";
import {
  DOCK_MANUAL_INTERACTION_COOLDOWN_MS,
  formatRevealReason,
  resolveDockReveal,
  shouldAutoSwitchDockPanel,
} from "../src/renderer/dockOrchestrator.js";
import { parseInlineSciResult } from "../src/renderer/sci/InlineSciToolResult.js";
import type { RunEvent } from "../src/shared/contracts.js";

function makeEvent(
  type: string,
  payload: Record<string, unknown> = {},
  overrides: Partial<RunEvent> = {},
): RunEvent {
  return {
    eventId: `evt-${type}-${Math.random().toString(36).slice(2, 8)}`,
    sequence: 1,
    timestamp: "2026-12-10T00:00:00.000Z",
    schemaVersion: 1,
    projectId: "proj-1",
    sessionId: "sess-1",
    runId: "run-1",
    type,
    payload,
    ...overrides,
  };
}

describe("dockOrchestrator.resolveDockReveal", () => {
  const ctx = { activeProjectId: "proj-1", activeSessionId: "sess-1" };

  it("auto-opens browser panel on browser.activity and browser tool calls", () => {
    const direct = resolveDockReveal(
      makeEvent("browser.activity", {
        action: "open",
        url: "https://arxiv.org/abs/2401.00001",
      }),
      ctx,
    );
    expect(direct).toMatchObject({
      panel: "browser",
      autoOpen: true,
      browserUrl: "https://arxiv.org/abs/2401.00001",
    });

    const toolCall = resolveDockReveal(
      makeEvent("tool.running", {
        tool: "mcp_playwright_navigate",
        args: { url: "https://scipy.org" },
      }),
      ctx,
    );
    expect(toolCall).toMatchObject({
      panel: "browser",
      autoOpen: true,
      activityKind: "running",
      browserUrl: "https://scipy.org",
    });
  });

  it("auto-opens compute panel and focuses runId on sci plot/compute/script events", () => {
    const plotDone = resolveDockReveal(
      makeEvent("sci.plot.completed", { runId: "run_bessel_01" }),
      ctx,
    );
    expect(plotDone).toMatchObject({
      panel: "compute",
      autoOpen: true,
      focusRunId: "run_bessel_01",
    });
    expect(formatRevealReason(plotDone!, "zh-CN")).toContain("计算与绘图台");

    const scriptDone = resolveDockReveal(
      makeEvent("sci.script.completed", { runId: "run_mc_02" }),
      ctx,
    );
    expect(scriptDone).toMatchObject({
      panel: "compute",
      autoOpen: true,
      focusRunId: "run_mc_02",
    });

    const plotStart = resolveDockReveal(
      makeEvent("tool.prepared", { tool: "sci_plot" }),
      ctx,
    );
    expect(plotStart).toMatchObject({
      panel: "compute",
      autoOpen: true,
      activityKind: "running",
    });
  });

  it("does not promise a sandbox for a script that only runs in its own process", () => {
    const running = resolveDockReveal(
      makeEvent("tool.running", { tool: "sci_run_script" }),
      ctx,
    )!;
    expect(formatRevealReason(running, "zh-CN")).not.toMatch(/沙箱|隔离/);
    expect(formatRevealReason(running, "en-US")).not.toMatch(
      /sandbox|isolated/i,
    );
  });

  it("auto-opens literature panel on ingest/radar/route/show and focuses blockId", () => {
    const show = resolveDockReveal(
      makeEvent("tool.prepared", {
        tool: "sci_show",
        args: { block_id: "blk_abc123" },
      }),
      ctx,
    );
    expect(show).toMatchObject({
      panel: "literature",
      autoOpen: true,
      focusBlockId: "blk_abc123",
    });

    const ingest = resolveDockReveal(
      makeEvent("sci.ingest.completed", { documentId: "paper-v1" }),
      ctx,
    );
    expect(ingest).toMatchObject({
      panel: "literature",
      autoOpen: true,
    });
  });

  it("only marks the literature panel when a task of the user ends", () => {
    const byUser = { sessionId: undefined, runId: undefined };
    const finished = (payload: Record<string, unknown>) =>
      resolveDockReveal(makeEvent("sci.task.finished", payload, byUser), ctx);
    expect(
      finished({ jobId: "j1", kind: "batch_ingest", status: "succeeded" }),
    ).toEqual({
      panel: "literature",
      autoOpen: false,
      activityKind: "updated",
      reasonZh: "导入文献：已完成",
      reasonEn: "Import papers: finished",
    });
    expect(
      finished({ jobId: "j2", kind: "radar_scan", status: "cancelled" }),
    ).toMatchObject({
      autoOpen: false,
      activityKind: "updated",
      reasonZh: "扫描雷达目录：已停止",
      reasonEn: "Radar scan: stopped",
    });
    expect(
      finished({
        jobId: "j3",
        kind: "rebuild",
        status: "failed",
        error: "disk full",
      }),
    ).toMatchObject({
      autoOpen: false,
      activityKind: "attention",
      reasonZh: "重建索引：出错停止",
      reasonEn: "Index rebuild: stopped with an error",
    });
    // The events that accompany it add nothing; they must not open the panel either.
    for (const type of ["sci.ingest.completed", "sci.radar.completed"])
      expect(
        resolveDockReveal(
          makeEvent(type, { batch: true, ingestedCount: 0 }, byUser),
          ctx,
        ),
      ).toBeNull();
    expect(
      resolveDockReveal(makeEvent("sci.radar.completed"), ctx),
    ).toMatchObject({ panel: "literature", autoOpen: true });
  });

  it("shows a report as being written only while its run works on it", () => {
    const told = (status: string) =>
      resolveDockReveal(
        makeEvent("sci.report.updated", { reportId: "report-1", status }),
        ctx,
      );
    expect(told("deriving")).toMatchObject({
      panel: "report",
      activityKind: "running",
    });
    expect(told("completed")).toMatchObject({
      panel: "report",
      activityKind: "updated",
    });
    // The run has ended, by itself or by a stop, and left the report as it is.
    expect(told("unfinished")).toBeNull();
    expect(told("failed")).toBeNull();
  });

  it("auto-opens reviews panel with attention tone on sci.review.proposed", () => {
    const proposed = resolveDockReveal(
      makeEvent("sci.review.proposed", {
        proposalId: "revp_1",
        blockId: "blk_xyz",
      }),
      ctx,
    );
    expect(proposed).toMatchObject({
      panel: "reviews",
      autoOpen: true,
      activityKind: "attention",
      focusBlockId: "blk_xyz",
    });
  });

  it("auto-opens agents panel on multi_agent.started and only pulses terminal/files for low-level tools", () => {
    const agents = resolveDockReveal(makeEvent("multi_agent.started"), ctx);
    expect(agents).toMatchObject({ panel: "agents", autoOpen: true });

    const shell = resolveDockReveal(
      makeEvent("tool.running", { tool: "run_command" }),
      ctx,
    );
    expect(shell).toMatchObject({
      panel: "terminal",
      autoOpen: false,
      activityKind: "running",
    });

    const write = resolveDockReveal(
      makeEvent("tool.running", { tool: "write_file" }),
      ctx,
    );
    expect(write).toMatchObject({
      panel: "changes",
      autoOpen: false,
      activityKind: "running",
    });
  });

  it("ignores events from another project or session", () => {
    expect(
      resolveDockReveal(
        makeEvent(
          "sci.plot.completed",
          { runId: "run_other" },
          { projectId: "proj-other" },
        ),
        ctx,
      ),
    ).toBeNull();
    expect(
      resolveDockReveal(
        makeEvent(
          "tool.prepared",
          { tool: "sci_plot" },
          { sessionId: "sess-other" },
        ),
        ctx,
      ),
    ).toBeNull();
  });

  it("exempts aitl.* events from activeSessionId filter while keeping activeProjectId check", () => {
    expect(
      resolveDockReveal(
        makeEvent(
          "aitl.circuit_breaker.tripped",
          { taskId: "t1" },
          { sessionId: "worker-sess-99" },
        ),
        ctx,
      ),
    ).toMatchObject({
      panel: "swarm",
      autoOpen: true,
      activityKind: "attention",
    });
    expect(
      resolveDockReveal(
        makeEvent(
          "aitl.circuit_breaker.tripped",
          { taskId: "t1" },
          { projectId: "proj-other", sessionId: "worker-sess-99" },
        ),
        ctx,
      ),
    ).toBeNull();
  });

  it("respects manual dock interaction cooldown in shouldAutoSwitchDockPanel", () => {
    const decision = resolveDockReveal(
      makeEvent("sci.plot.completed", { runId: "run_1" }),
      ctx,
    )!;
    expect(
      shouldAutoSwitchDockPanel({
        decision,
        autoFollowTools: true,
        currentPanel: undefined,
        lastManualInteractionAt: 1000,
        now: 1500,
      }),
    ).toBe(true);
    expect(
      shouldAutoSwitchDockPanel({
        decision,
        autoFollowTools: true,
        currentPanel: "literature",
        lastManualInteractionAt: 1000,
        now: 1500,
      }),
    ).toBe(false);
    expect(
      shouldAutoSwitchDockPanel({
        decision,
        autoFollowTools: true,
        currentPanel: "literature",
        lastManualInteractionAt: 1000,
        now: 1000 + DOCK_MANUAL_INTERACTION_COOLDOWN_MS + 1,
      }),
    ).toBe(true);
    expect(
      shouldAutoSwitchDockPanel({
        decision,
        autoFollowTools: true,
        currentPanel: "literature",
        lastManualInteractionAt: 0,
        now: 1500,
      }),
    ).toBe(true);
  });
});

describe("parseInlineSciResult", () => {
  it("parses sci_plot output with SciPlotSpec and run_id", () => {
    const payload = {
      run_id: "run_plot_42",
      status: "success",
      scientific_status: "computed_not_independently_validated",
      result: {
        result_latex: "J_0(x)",
        plot_spec: {
          title: "Bessel J0",
          chartType: "line",
          series: [
            {
              name: "J0",
              data: [
                [0, 1],
                [1, 0.765],
              ],
            },
          ],
        },
      },
    };
    const summary = parseInlineSciResult("sci_plot", JSON.stringify(payload));
    expect(summary).not.toBeNull();
    expect(summary?.kind).toBe("plot");
    expect(summary?.targetPanel).toBe("compute");
    expect(summary?.runId).toBe("run_plot_42");
    expect(summary?.resultLatex).toBe("J_0(x)");
    expect(summary?.plotSpec?.title).toBe("Bessel J0");
  });

  it("parses sci_route 3-channel output and sci_show verbatim blocks", () => {
    const route = parseInlineSciResult(
      "sci_route",
      JSON.stringify({
        channels: {
          channel_a_relevance: [
            { block_id: "blk_1", title: "Harmonic Oscillator" },
          ],
          channel_m_framework: [
            {
              card_id: "c1",
              title: "Green Function Method",
              anchor_block_ids: ["blk_2"],
            },
          ],
          channel_b_inspiration: [
            { card_id: "c2", title: "Laplace Transform" },
          ],
        },
      }),
    );
    expect(route?.targetPanel).toBe("literature");
    expect(route?.blockId).toBe("blk_1");
    expect(route?.routeSummary).toMatchObject({
      directCount: 1,
      abstractCount: 1,
      inspireCount: 1,
    });

    const shown = parseInlineSciResult(
      "sci_show",
      JSON.stringify({
        block_id: "blk_99",
        relative_path: "papers/wave.pdf",
        page_index_1based: 7,
        text: "Theorem 2.1: Energy is conserved.",
      }),
    );
    expect(shown?.kind).toBe("block");
    expect(shown?.page).toBe(7);
    expect(shown?.verbatimSnippet).toContain("Theorem 2.1");
  });

  it("parses sci_review_propose and ignores non-scientific tools", () => {
    const review = parseInlineSciResult(
      "sci_review_propose",
      JSON.stringify({
        status: "queued_for_human_signoff",
        proposal: {
          blockId: "blk_55",
          kind: "derivation",
          proposedStatus: "partially_checked",
          scope: "Check boundary conditions",
        },
      }),
    );
    expect(review?.targetPanel).toBe("reviews");
    expect(review?.blockId).toBe("blk_55");
    expect(review?.proposalSummary?.proposedStatus).toBe("partially_checked");

    expect(parseInlineSciResult("read_file", '{"a":1}')).toBeNull();
    expect(parseInlineSciResult("sci_compute", "not-json")).toBeNull();
  });
});
