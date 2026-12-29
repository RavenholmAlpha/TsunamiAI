import type { Language, RunEvent } from "../shared/contracts.js";
import type { SciLibraryTaskKind } from "../shared/sci-contracts.js";
import type { DockPanelId } from "./rightDockState";
import { taskKindTitle } from "./sci/libraryTaskText";

export type PanelActivityKind = "running" | "updated" | "attention";

export interface PanelActivityState {
  kind: PanelActivityKind;
  label: string;
  updatedAt: number;
}

export interface DockFocusHint {
  runId?: string;
  blockId?: string;
  browserUrl?: string;
  seq: number;
}

export interface DockRevealDecision {
  /** Panel associated with this event (for auto-open and/or rail badge). */
  panel: DockPanelId;
  /** Whether this event should proactively open the panel when auto-follow is enabled. */
  autoOpen: boolean;
  /** Visual activity indicator placed on the panel's rail icon. */
  activityKind: PanelActivityKind;
  /** Preferred comfortable width when auto-opening on desktop viewports. */
  preferredWidth?: number;
  /** Focus target inside the opened panel (e.g. newly produced compute run or block). */
  focusRunId?: string;
  focusBlockId?: string;
  browserUrl?: string;
  /** Human-readable toast/status description of what the agent just triggered. */
  reasonZh: string;
  reasonEn: string;
}

const REPORT_AUTO_OPEN_TOOLS = new Set([
  "sci_report_init",
  "sci_report_upsert_step",
  "sci_report_finalize",
]);

const COMPUTE_AUTO_OPEN_TOOLS = new Set([
  "sci_plot",
  "sci_compute",
  "sci_run_script",
  "sci_run_read",
]);

const COMPUTE_PULSE_TOOLS = new Set(["sci_runs_list", "sci_job_status"]);

const LITERATURE_AUTO_OPEN_TOOLS = new Set([
  "sci_route",
  "sci_show",
  "sci_ingest",
  "sci_radar_scan",
]);

const LITERATURE_PULSE_TOOLS = new Set([
  "sci_search",
  "sci_sections",
  "sci_cards",
  "sci_card_extract",
  "sci_card_add",
  "sci_radar_list",
  "sci_project_status",
]);

const REVIEW_TOOLS = new Set(["sci_review_propose"]);

const BROWSER_TOOL_RE =
  /(^|[._:-])(browser|playwright|puppeteer|chromium|chrome[_-]?devtools|web[_-]?browse|webpage|navigate[_-]?page|open[_-]?url|take[_-]?screenshot)([._:-]|$)/i;

const TERMINAL_TOOL_RE =
  /^(run_command|bash|powershell|shell|exec|terminal([._:-].*)?)$/i;

const FILE_WRITE_TOOL_RE = /^(write_file|edit_file|patch_file|apply_patch)$/i;
const FILE_READ_TOOL_RE = /^(read_file|list_files|search_files)$/i;
const SUBAGENT_TOOL_RE = /(^|[._:-])(subagent|multi_agent|spawn_agent)/i;

function payloadString(
  payload: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = payload[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return undefined;
}

function payloadArgString(
  payload: Record<string, unknown>,
  ...keys: string[]
): string | undefined {
  const args = payload.args;
  if (!args || typeof args !== "object" || Array.isArray(args))
    return undefined;
  return payloadString(args as Record<string, unknown>, ...keys);
}

/**
 * Pure deterministic mapper from a live host `RunEvent` to a RightDock reaction.
 *
 * Design principles:
 * 1. Interactive visual tools (browser, plotting, computation, literature routing,
 *    review sign-off, sub-agents) proactively auto-open their dedicated panel when
 *    `autoFollowTools` is enabled.
 * 2. Frequent background workspace tools (shell commands, file reads/writes, git diffs)
 *    light up a subtle rail pulse badge without yanking the user away from an open plot
 *    or document.
 * 3. Events belonging to a different project/session never hijack the current view.
 */
export function resolveDockReveal(
  event: RunEvent,
  context: {
    activeProjectId?: string;
    activeSessionId?: string;
  },
): DockRevealDecision | null {
  if (
    event.projectId &&
    context.activeProjectId &&
    event.projectId !== context.activeProjectId
  ) {
    return null;
  }
  const isAitlEvent = event.type.startsWith("aitl.");
  if (
    !isAitlEvent &&
    event.sessionId &&
    context.activeSessionId &&
    event.sessionId !== context.activeSessionId
  ) {
    return null;
  }

  const payload = event.payload ?? {};

  // ── 1. Direct semantic events ──
  if (event.type === "browser.activity") {
    const url = payloadString(payload, "url");
    return {
      panel: "browser",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 500,
      browserUrl: url,
      reasonZh: url ? `浏览器已打开 ${url}` : "代理正在操作内置浏览器",
      reasonEn: url ? `Browser navigated to ${url}` : "Agent is using Browser",
    };
  }

  if (event.type === "sci.report.updated") {
    const status = payloadString(payload, "status");
    // The run has ended and left the report as it is: nothing is being written.
    if (status === "unfinished" || status === "failed") return null;
    const isCompleted = status === "completed";
    return {
      panel: "report",
      autoOpen: true,
      activityKind: isCompleted ? "updated" : "running",
      preferredWidth: 720,
      reasonZh: isCompleted
        ? "结构化解题报告已生成并同步"
        : status === "grounding"
          ? "已完成 Phase 0 知识库自动检索，正在构建解题报告"
          : "正在实时更新结构化解题报告",
      reasonEn: isCompleted
        ? "Structured Solve Report finalized"
        : status === "grounding"
          ? "Phase 0 knowledge routing complete — building Solve Report"
          : "Updating structured Solve Report",
    };
  }

  if (event.type === "sci.plot.completed") {
    const runId = payloadString(payload, "runId", "run_id");
    return {
      panel: "compute",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 480,
      focusRunId: runId,
      reasonZh: "已生成交互式科学图表，打开计算与绘图台",
      reasonEn: "Scientific plot ready — opened Compute & Plot",
    };
  }

  if (event.type === "sci.compute.completed") {
    const runId = payloadString(payload, "runId", "run_id");
    const op = payloadString(payload, "operation");
    return {
      panel: "compute",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 480,
      focusRunId: runId,
      reasonZh: op
        ? `计算完成（${op}），已展开计算与绘图台`
        : "符号/数值计算完成，已展开计算与绘图台",
      reasonEn: op
        ? `Computation (${op}) finished — opened Compute & Plot`
        : "Computation finished — opened Compute & Plot",
    };
  }

  if (event.type === "sci.script.completed") {
    const runId = payloadString(payload, "runId", "run_id");
    return {
      panel: "compute",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 480,
      focusRunId: runId,
      reasonZh: "科学脚本执行完成，已展示运行结果与图像",
      reasonEn: "Scientific script finished — showing outputs & figures",
    };
  }

  if (event.type === "sci.kb.grounded") {
    const a = typeof payload.channelA === "number" ? payload.channelA : 0;
    const m = typeof payload.channelM === "number" ? payload.channelM : 0;
    const b = typeof payload.channelB === "number" ? payload.channelB : 0;
    const total =
      typeof payload.totalHits === "number" ? payload.totalHits : a + m + b;
    return {
      panel: "literature",
      autoOpen: false,
      activityKind: "updated",
      reasonZh: `全局知识库自动辅助：命中 ${total} 条（A:${a} · M:${m} · B:${b}）`,
      reasonEn: `Global KB auto-grounded: ${total} hits (A:${a} · M:${m} · B:${b})`,
    };
  }

  // A library task can end long after the user started it: whoever reads something else by then
  // is only told so.
  if (event.type === "sci.task.finished") {
    const kind = payload.kind as SciLibraryTaskKind;
    const [zh, en] =
      payload.status === "failed"
        ? ["出错停止", "stopped with an error"]
        : payload.status === "cancelled"
          ? ["已停止", "stopped"]
          : ["已完成", "finished"];
    return {
      panel: "literature",
      autoOpen: false,
      activityKind: payload.status === "failed" ? "attention" : "updated",
      reasonZh: `${taskKindTitle(kind, "zh-CN")}：${zh}`,
      reasonEn: `${taskKindTitle(kind, "en-US")}: ${en}`,
    };
  }
  if (
    !event.runId &&
    (event.type === "sci.radar.completed" ||
      (event.type === "sci.ingest.completed" && payload.batch === true))
  )
    return null;

  if (event.type === "sci.ingest.completed") {
    const docId = payloadString(payload, "documentId");
    return {
      panel: "literature",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 480,
      reasonZh: docId
        ? `文献「${docId}」已入库，打开文献与路由台`
        : "新文献已入库，打开文献与路由台",
      reasonEn: docId
        ? `Ingested "${docId}" — opened Literature & Route`
        : "Document ingested — opened Literature & Route",
    };
  }

  if (event.type === "sci.radar.completed") {
    return {
      panel: "literature",
      autoOpen: true,
      activityKind: "updated",
      preferredWidth: 480,
      reasonZh: "外部目录雷达扫描完成，已刷新文献台",
      reasonEn: "Literature radar scan complete",
    };
  }

  if (event.type === "sci.review.proposed") {
    const blockId = payloadString(payload, "blockId");
    return {
      panel: "reviews",
      autoOpen: true,
      activityKind: "attention",
      preferredWidth: 420,
      focusBlockId: blockId,
      reasonZh: "AI 提交了新的核查签核建议，等待人工确认",
      reasonEn: "New AI verification proposal awaits human sign-off",
    };
  }

  if (event.type === "sci.review.signed") {
    return {
      panel: "reviews",
      autoOpen: false,
      activityKind: "updated",
      reasonZh: "核查记录已签核归档",
      reasonEn: "Review sign-off recorded",
    };
  }

  if (event.type === "aitl.run.started") {
    return {
      panel: "swarm",
      autoOpen: true,
      activityKind: "running",
      preferredWidth: 520,
      reasonZh: "已启动 3-Tier AITL 多组编排，展开三层黑板控制台",
      reasonEn: "3-Tier AITL Swarm started — opened Blackboard console",
    };
  }

  if (
    event.type === "aitl.circuit_breaker.tripped" ||
    event.type === "aitl.hitl.required"
  ) {
    return {
      panel: "swarm",
      autoOpen: true,
      activityKind: "attention",
      preferredWidth: 520,
      reasonZh: "AITL 局部熔断器触发，需要查看或人工介入",
      reasonEn: "AITL local circuit breaker tripped — attention required",
    };
  }

  if (
    event.type === "aitl.rfc.proposed" ||
    event.type === "aitl.intervention" ||
    event.type === "aitl.task.completed"
  ) {
    return {
      panel: "swarm",
      autoOpen: event.type === "aitl.rfc.proposed",
      activityKind:
        event.type === "aitl.rfc.proposed" ? "attention" : "updated",
      preferredWidth: 520,
      reasonZh:
        event.type === "aitl.rfc.proposed"
          ? "收到新的契约 CAS-RFC 提案"
          : "AITL 三层黑板状态已更新",
      reasonEn:
        event.type === "aitl.rfc.proposed"
          ? "New contract CAS-RFC proposal received"
          : "AITL Blackboard updated",
    };
  }

  if (event.type === "multi_agent.started") {
    return {
      panel: "agents",
      autoOpen: true,
      activityKind: "running",
      preferredWidth: 420,
      reasonZh: "已启动多代理并行协作，展开子代理视图",
      reasonEn: "Multi-agent run started — opened Sub-agents",
    };
  }

  if (event.type === "run.changes") {
    return {
      panel: "changes",
      autoOpen: false,
      activityKind: "updated",
      reasonZh: "工作区文件已更新",
      reasonEn: "Workspace files changed",
    };
  }

  if (event.type === "terminal.output") {
    return {
      panel: "terminal",
      autoOpen: false,
      activityKind: "running",
      reasonZh: "终端有新输出",
      reasonEn: "New terminal output",
    };
  }

  // ── 2. Generic Agent Tool Execution Lifecycle Events ──
  if (
    event.type === "tool.prepared" ||
    event.type === "tool.running" ||
    event.type === "tool.succeeded"
  ) {
    const tool = payloadString(payload, "tool");
    if (!tool) return null;
    const isStart = event.type === "tool.prepared";
    const isDone = event.type === "tool.succeeded";
    const kind: PanelActivityKind = isDone ? "updated" : "running";

    if (BROWSER_TOOL_RE.test(tool)) {
      const url = payloadArgString(payload, "url", "href", "uri");
      return {
        panel: "browser",
        autoOpen: isStart || event.type === "tool.running",
        activityKind: kind,
        preferredWidth: 500,
        browserUrl: url,
        reasonZh: url
          ? `正在浏览器中访问 ${url}`
          : `代理正在调用浏览器（${tool}）`,
        reasonEn: url
          ? `Opening ${url} in Browser`
          : `Agent invoked browser tool (${tool})`,
      };
    }

    if (REPORT_AUTO_OPEN_TOOLS.has(tool)) {
      return {
        panel: "report",
        autoOpen: isStart || isDone,
        activityKind: kind,
        preferredWidth: 720,
        reasonZh: isDone ? "解题报告章节已更新" : "正在写入结构化解题报告",
        reasonEn: isDone
          ? "Solve Report section updated"
          : "Writing structured Solve Report",
      };
    }

    if (COMPUTE_AUTO_OPEN_TOOLS.has(tool)) {
      const runId = payloadArgString(payload, "run_id", "runId");
      return {
        panel: "compute",
        autoOpen: isStart || isDone,
        activityKind: kind,
        preferredWidth: 480,
        focusRunId: runId,
        reasonZh:
          tool === "sci_plot"
            ? isDone
              ? "科学绘图已完成"
              : "正在生成交互式科学图表…"
            : tool === "sci_run_script"
              ? isDone
                ? "科学脚本已执行完成"
                : "正在独立进程中运行 Python 科学脚本…"
              : isDone
                ? "科学计算已完成"
                : "正在执行符号/数值计算…",
        reasonEn:
          tool === "sci_plot"
            ? isDone
              ? "Scientific plot finished"
              : "Generating interactive scientific plot…"
            : tool === "sci_run_script"
              ? isDone
                ? "Scientific script finished"
                : "Running Python scientific script in its own process…"
              : isDone
                ? "Scientific computation finished"
                : "Running symbolic/numeric computation…",
      };
    }

    if (COMPUTE_PULSE_TOOLS.has(tool)) {
      return {
        panel: "compute",
        autoOpen: false,
        activityKind: kind,
        reasonZh: "正在查询计算留档",
        reasonEn: "Inspecting compute runs",
      };
    }

    if (LITERATURE_AUTO_OPEN_TOOLS.has(tool)) {
      const blockId = payloadArgString(payload, "block_id", "blockId");
      return {
        panel: "literature",
        autoOpen: isStart || isDone,
        activityKind: kind,
        preferredWidth: 480,
        focusBlockId: blockId,
        reasonZh:
          tool === "sci_show"
            ? "正在定位原文证据锚点"
            : tool === "sci_ingest"
              ? "正在入库并解析文献…"
              : "正在执行三通道科学文献路由…",
        reasonEn:
          tool === "sci_show"
            ? "Opening verbatim literature block"
            : tool === "sci_ingest"
              ? "Ingesting literature document…"
              : "Running 3-channel literature routing…",
      };
    }

    if (LITERATURE_PULSE_TOOLS.has(tool)) {
      return {
        panel: "literature",
        autoOpen: false,
        activityKind: kind,
        reasonZh: "正在检索文献库",
        reasonEn: "Searching literature catalog",
      };
    }

    if (REVIEW_TOOLS.has(tool)) {
      const blockId = payloadArgString(payload, "block_id", "blockId");
      return {
        panel: "reviews",
        autoOpen: true,
        activityKind: "attention",
        preferredWidth: 420,
        focusBlockId: blockId,
        reasonZh: "代理提交了待人工签核的核查建议",
        reasonEn: "Agent proposed a verification review for sign-off",
      };
    }

    if (SUBAGENT_TOOL_RE.test(tool)) {
      return {
        panel: "agents",
        autoOpen: isStart,
        activityKind: kind,
        preferredWidth: 420,
        reasonZh: "代理正在调度子代理协同工作",
        reasonEn: "Agent dispatched sub-agents",
      };
    }

    if (TERMINAL_TOOL_RE.test(tool)) {
      return {
        panel: "terminal",
        autoOpen: false,
        activityKind: kind,
        reasonZh: "正在执行终端命令",
        reasonEn: "Running shell command",
      };
    }

    if (FILE_WRITE_TOOL_RE.test(tool)) {
      return {
        panel: "changes",
        autoOpen: false,
        activityKind: kind,
        reasonZh: "正在修改工作区文件",
        reasonEn: "Updating workspace files",
      };
    }

    if (FILE_READ_TOOL_RE.test(tool)) {
      return {
        panel: "files",
        autoOpen: false,
        activityKind: kind,
        reasonZh: "正在读取项目文件",
        reasonEn: "Reading project files",
      };
    }
  }

  return null;
}

export const DOCK_MANUAL_INTERACTION_COOLDOWN_MS = 30_000;

/**
 * Decide whether an automated tool event should proactively switch/open the
 * RightDock panel or stay non-disruptive (rail badge pulse + clickable toast).
 *
 * - Always opens when the dock is closed (and `autoFollowTools` is on).
 * - Always updates focus hints when the matching panel is already open.
 * - While the user is actively viewing/interacting with another panel (within
 *   the interaction cooldown), never yanks focus away; the caller pulses the
 *   rail badge and shows a non-disruptive toast with a View button instead.
 */
export function shouldAutoSwitchDockPanel({
  decision,
  autoFollowTools,
  currentPanel,
  lastManualInteractionAt,
  now = Date.now(),
  cooldownMs = DOCK_MANUAL_INTERACTION_COOLDOWN_MS,
}: {
  decision: DockRevealDecision;
  autoFollowTools: boolean;
  currentPanel: DockPanelId | undefined;
  lastManualInteractionAt: number;
  now?: number;
  cooldownMs?: number;
}): boolean {
  if (!decision.autoOpen || !autoFollowTools) return false;
  if (!currentPanel) return true;
  if (currentPanel === decision.panel) return true;
  if (
    lastManualInteractionAt > 0 &&
    now - lastManualInteractionAt < cooldownMs
  ) {
    return false;
  }
  return true;
}

export function formatRevealReason(
  decision: DockRevealDecision,
  language: Language,
): string {
  return language === "zh-CN" ? decision.reasonZh : decision.reasonEn;
}

const AUTO_FOLLOW_KEY = "tsunami.dockAutoFollow.v1";

export function readAutoFollowPreference(): boolean {
  try {
    const raw = window.localStorage.getItem(AUTO_FOLLOW_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function writeAutoFollowPreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_FOLLOW_KEY, enabled ? "true" : "false");
  } catch {
    // ignore storage quota errors
  }
}
