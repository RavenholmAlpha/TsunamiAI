import type {
  SciReportIndependentCheck,
  SciReportStep,
  SciSolveDerivationStatus,
  SciSolveOriginKind,
  SciSolveReport,
  SciSolveReportListItem,
  SciSolveReportStatus,
} from "./sci-report-contracts.js";

/** The status words of a solve report, each in Chinese and in English. */
type Labels<Key extends string> = Record<Key, readonly [string, string]>;

const REPORT_STATUS: Labels<SciSolveReportStatus> = {
  grounding: ["准备中", "Preparing"],
  deriving: ["推导中", "Deriving"],
  computing: ["计算中", "Computing"],
  completed: ["已完成", "Completed"],
  unfinished: ["模型未定稿", "Not finalized"],
  failed: ["运行失败", "Run failed"],
};

const DERIVATION_STATUS: Labels<SciSolveDerivationStatus> = {
  not_assessed: ["未评估", "Not assessed"],
  partially_checked: ["部分核验", "Partially checked"],
  supported_under_assumptions: ["假设下成立", "Holds under its assumptions"],
  disputed: ["存在争议", "Disputed"],
};

const CHECK_STATUS: Labels<SciReportIndependentCheck["status"]> = {
  pass: ["通过", "Passed"],
  warning: ["需注意", "Warning"],
  fail: ["未通过", "Failed"],
  not_run: ["未执行", "Not run"],
};

const ORIGIN_KIND: Labels<SciSolveOriginKind> = {
  literature: ["文献", "Literature"],
  user_derivation: ["用户推导", "User derivation"],
  ai_draft: ["AI 草稿", "AI draft"],
};

const ROUTE_STATUS: Labels<SciSolveReport["knowledgeRoute"]["status"]> = {
  idle: ["未检索", "Not searched"],
  grounded: ["有命中", "Sources found"],
  empty: ["无命中", "No hits"],
  unavailable: ["文献库未响应", "Library did not answer"],
};

const RUN_STATUS: Labels<string> = {
  success: ["成功", "succeeded"],
  error: ["失败", "failed"],
  failed: ["失败", "failed"],
  missing: ["记录缺失", "record missing"],
};

const METHOD_FIELD: Labels<
  | "mathematicalForm"
  | "coreObstacle"
  | "transformationEffect"
  | "validityRegime"
> = {
  mathematicalForm: ["数学形式：", "Mathematical Form:"],
  coreObstacle: ["核心卡点：", "Core Obstacle:"],
  transformationEffect: ["化简效果：", "Transformation Effect:"],
  validityRegime: ["适用范围：", "Validity Regime:"],
};

const HEADING: Labels<
  "failedRoutes" | "answer" | "candidateCard" | "storedCard"
> = {
  failedRoutes: ["失败路线与适用边界", "FAILED ROUTES & VALIDITY BOUNDARIES"],
  answer: ["最终解答摘要", "EXECUTIVE SOLUTION SUMMARY"],
  candidateCard: [
    "候选四元方法卡（尚未写入知识库）",
    "CANDIDATE 4-TUPLE METHODCARD",
  ],
  storedCard: ["四元方法卡", "4-TUPLE METHODCARD"],
};

const labelOf =
  <Key extends string>(labels: Labels<Key>) =>
  (key: Key, zh: boolean): string =>
    labels[key]?.[zh ? 0 : 1] ?? key;

export const reportStatusLabel = labelOf(REPORT_STATUS);
export const derivationStatusLabel = labelOf(DERIVATION_STATUS);
export const checkStatusLabel = labelOf(CHECK_STATUS);
export const originKindLabel = labelOf(ORIGIN_KIND);
export const routeStatusLabel = labelOf(ROUTE_STATUS);
export const runStatusLabel = labelOf(RUN_STATUS);
export const methodFieldLabel = labelOf(METHOD_FIELD);
export const reportHeading = labelOf(HEADING);

/** The mark beside a report in a list: a run still works on it, or how its last run ended. */
export function reportStatusMark(
  status: SciSolveReportStatus,
): "live" | "done" | "open" | "failed" {
  if (status === "completed") return "done";
  if (status === "unfinished") return "open";
  return status === "failed" ? "failed" : "live";
}

/** The report that a conversation works on: the one that it opened last, as for the Host. */
export function reportOfSession(
  reports: SciSolveReportListItem[],
  sessionId: string | undefined,
): SciSolveReportListItem | undefined {
  return reports
    .filter((report) => report.sessionId === sessionId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

/** The status of a run that a step cites. */
export function citedRunStatus(step: SciReportStep, runId: string): string {
  return (
    step.hydratedRuns?.find((run) => run.runId === runId)?.status ?? "missing"
  );
}

/** A cited run, with its status unless it succeeded. */
export function citedRunLabel(
  runId: string,
  status: string | undefined,
  zh: boolean,
): string {
  return !status || status === "success"
    ? runId
    : `${runId} · ${runStatusLabel(status, zh)}`;
}

/** Why a search of the library, or the routing section of a report, has no sources. */
export function emptyRouteText(
  route: Pick<
    SciSolveReport["knowledgeRoute"],
    "status" | "note" | "translatedTerms"
  >,
  zh: boolean,
): string {
  switch (route.status) {
    case "unavailable":
      return [
        zh
          ? "文献库没有及时响应，本报告未使用自动检索。"
          : "The library did not answer in time; this report uses no automatic search.",
        route.note,
      ]
        .filter(Boolean)
        .join(" ");
    case "idle":
      return zh
        ? "没有自动检索文献库。"
        : "The library was not searched automatically.";
    default: {
      const terms = route.translatedTerms
        ?.map(({ source, target }) => `${source} = ${target}`)
        .join(zh ? "；" : "; ");
      return zh
        ? `文献库中没有找到相关条目${terms ? `（已同时用英文检索：${terms}）` : ""}。`
        : `Nothing was found in the library${terms ? ` (also searched in English: ${terms})` : ""}.`;
    }
  }
}
