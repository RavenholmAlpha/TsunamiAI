/** Safe to repeat, so a request needs no record of whether it was carried out. */
const READ_METHODS = new Set([
  "snapshot",
  "sessionContext",
  "getApproval",
  "getOperation",
  "getRun",
  "getSession",
  "listSessionMessages",
  "readMessageContent",
  "listActiveRuns",
  "executionCapabilities",
  "hostStatus",
  "runtimeStats",
  "getQueuedMessage",
  "listGoalRuns",
  "listSchedules",
  "listModels",
  "gitStatus",
  "gitDiff",
  "gitLog",
  "gitShowCommit",
  "gitBranches",
  "gitStashList",
  "gitStashShow",
  "listFiles",
  "listProjectFiles",
  "listProjectTree",
  "readProjectFile",
  "listAttachments",
  "readAttachment",
  "readAttachmentImage",
  "sciDoctor",
  "sciKbStats",
  "sciDocuments",
  "sciSections",
  "sciRadarList",
  "sciCards",
  "sciSearch",
  "sciRoute",
  "sciShow",
  "sciRuns",
  "sciReadRun",
  "sciJobStatus",
  "sciReadSourceFile",
  "sciExternalRoots",
  "sciReviewList",
  "sciProfiles",
  "sciReportsList",
  "sciReportRead",
  "sciReportFigure",
  "listPlugins",
  "memorySnapshot",
  "recallMemory",
  "searchMemory",
  "listInteractions",
  "getPlan",
  "getGoalBudget",
  "oauthStatus",
  "workstationBoard",
  "vaultProjectGraph",
  "aitlListRuns",
  "aitlSnapshot",
  "aitlTaskDiff",
]);
export function isReadOnlyRequest(method: string): boolean {
  return READ_METHODS.has(method);
}
/** The kernel works on these until they are done; longer tasks run in the background instead. */
const LONG_SCI_METHODS = new Set([
  "sciCompute",
  "sciPlot",
  "sciRunScript",
  "sciIngest",
  "sciPromoteDocToGlobal",
]);
export function requestTimeoutMs(method: string): number {
  // Hundreds of megabytes to fetch, or a whole library to copy.
  if (method === "downloadUpdate" || method === "backupData") return 300_000;
  if (LONG_SCI_METHODS.has(method)) return 300_000;
  // The kernel may have to start first, or to finish a short step that needs the library alone.
  if (method.startsWith("sci")) return 60_000;
  return isReadOnlyRequest(method) || method === "abortRun" ? 15_000 : 30_000;
}
export interface HostRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  requestId?: string;
  operationId?: string;
}
export function parseHostRequestFailure(
  error: unknown,
): { code: string; outcome: string; operationId?: string } | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const marker = message.indexOf("[TSUNAMI_REQUEST:");
  const start =
    marker >= 0
      ? marker + "[TSUNAMI_REQUEST:".length
      : message.indexOf('{"code":');
  if (start < 0) return undefined;
  const end =
    marker >= 0 ? message.lastIndexOf("]") : message.lastIndexOf("}") + 1;
  try {
    const parsed = JSON.parse(message.slice(start, end));
    return typeof parsed.code === "string" && typeof parsed.outcome === "string"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}
export class HostRequestError extends Error {
  constructor(
    readonly code: string,
    readonly outcome: "not_started" | "unknown" | "cancelled",
    readonly operationId?: string,
  ) {
    super(
      (code === "REQUEST_DISCONNECTED" ? "Runtime Host disconnected: " : "") +
        JSON.stringify({ code, outcome, operationId }),
    );
    this.name = "HostRequestError";
  }
}
