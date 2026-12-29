import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Language } from "../../shared/contracts.js";
import type { SciPlotSpec } from "../../shared/sci-contracts.js";
import {
  cleanPlotLabel,
  LATEX_SYMBOL_MAP,
  normalizeSciPlotSpec,
} from "../../shared/sci-plot-normalize.js";

export { cleanPlotLabel, normalizeSciPlotSpec };

import type {
  SciReportChannelAItem,
  SciReportChannelBItem,
  SciReportChannelMItem,
  SciReportConvention,
  SciReportFigure,
  SciReportFollowUp,
  SciReportHydratedRun,
  SciReportStep,
  SciSolveReport,
  SciSolveReportListItem,
  SciSolveReportMode,
  SciSolveReportStatus,
} from "../../shared/sci-report-contracts.js";

const SAFE_REPORT_ID_RE = /^[a-zA-Z0-9_-]{3,96}$/;
const SAFE_RUN_ID_RE = /^[a-zA-Z0-9._-]{3,120}$/;

function assertInsideRoot(projectRoot: string, targetPath: string): string {
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(root, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes project root: ${targetPath}`);
  }
  return resolved;
}

export function sanitizeReportId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
  if (!SAFE_REPORT_ID_RE.test(cleaned)) {
    throw new Error(`Invalid report ID: ${raw}`);
  }
  return cleaned;
}

export function generateReportId(): string {
  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "")
    .replace("T", "T");
  const suffix = crypto.randomBytes(4).toString("hex");
  return `rep_${stamp}_${suffix}`;
}

export function reportsRoot(projectRoot: string): string {
  return assertInsideRoot(
    projectRoot,
    path.join(projectRoot, "runs", "reports"),
  );
}

export function reportDir(projectRoot: string, reportId: string): string {
  const safeId = sanitizeReportId(reportId);
  return assertInsideRoot(
    projectRoot,
    path.join(reportsRoot(projectRoot), safeId),
  );
}

export function reportJsonPath(projectRoot: string, reportId: string): string {
  return path.join(reportDir(projectRoot, reportId), "report.sci-report.json");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
}

const INTERNAL_CONVENTION_KEYS = new Set([
  "schema_version",
  "document_id",
  "status",
  "anchor_block_ids",
  "work_id",
  "file_id",
  "block_id",
  "created_at",
  "updated_at",
]);

function normalizeConventionValue(
  name: string,
  raw: unknown,
): string | undefined {
  if (INTERNAL_CONVENTION_KEYS.has(name.trim().toLowerCase())) return undefined;
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "boolean") {
    if (name === "natural_units" && raw === false) return undefined;
    return raw ? "true" : "false";
  }
  if (Array.isArray(raw)) {
    const items = raw
      .map((item) => (typeof item === "string" ? item.trim() : String(item)))
      .filter(Boolean);
    return items.length > 0 ? items.join(", ") : undefined;
  }
  const text = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
  if (
    !text ||
    text === "null" ||
    text === "[]" ||
    text === "{}" ||
    (name === "natural_units" && text === "false")
  ) {
    return undefined;
  }
  if (text.startsWith("[") && text.endsWith("]")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const items = parsed
          .map((item) =>
            typeof item === "string" ? item.trim() : String(item),
          )
          .filter(Boolean);
        return items.length > 0 ? items.join(", ") : undefined;
      }
    } catch {
      // Keep raw text when not valid JSON
    }
  }
  return text;
}

export function filterDisplayConventions(
  conventions: SciReportConvention[],
): SciReportConvention[] {
  const result: SciReportConvention[] = [];
  const seen = new Set<string>();
  for (const conv of conventions) {
    const cleanVal = normalizeConventionValue(conv.name, conv.value);
    if (!cleanVal) continue;
    const key = `${conv.name.trim().toLowerCase()}:${cleanVal}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...conv, value: cleanVal });
  }
  return result;
}

/**
 * Cleans raw source block text (which may start with `$$ \begin{aligned} ...`)
 * into a concise single-line readable preview without cutting mid-LaTeX command.
 */
export function formatKbExcerpt(raw: string | undefined, maxLen = 190): string {
  if (!raw) return "";
  let text = raw
    .replace(/\$\$/g, " ")
    .replace(/\\\[|\\\]/g, " ")
    .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, " ")
    .replace(/\\tag\{([^}]+)\}/g, " ($1) ")
    .replace(/\\\\/g, " ; ")
    .replace(/&=/g, " = ")
    .replace(/&/g, " ");
  for (const [re, rep] of LATEX_SYMBOL_MAP) {
    text = text.replace(re, rep);
  }
  text = text
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\quad|\\qquad/g, " ")
    .replace(/\$/g, "")
    .replace(/\{([^{}]{1,24})\}/g, "$1")
    .replace(/\\[A-Za-z]+/g, "")
    .replace(/([a-zA-Zκσδγθω])_⊥/g, "$1⊥")
    .replace(/([a-zA-Zκσδγθω])_γ/g, "$1γ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen).replace(/[\s\\,;_^({]+$/, "");
  return `${cut}…`;
}

const MAX_EXEC_OPEN_SCRIPT_BYTES = 1 * 1024 * 1024;

function resolveExecOpenScript(projectRoot: string, code: string): string {
  const m = code
    .trim()
    .match(
      /^exec\s*\(\s*open\(\s*['"]([^'"]+)['"][^)]*\)\.read\(\s*\)\s*\)\s*$/,
    );
  const rel = m?.[1];
  if (!rel || rel.includes("\0")) return code;
  try {
    const abs = assertInsideRoot(projectRoot, path.resolve(projectRoot, rel));
    const realRoot = fs.realpathSync(projectRoot);
    const realTarget = fs.realpathSync(abs);
    const inside = path.relative(realRoot, realTarget);
    if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) {
      return code;
    }
    const stat = fs.statSync(realTarget);
    if (stat.isFile() && stat.size <= MAX_EXEC_OPEN_SCRIPT_BYTES) {
      const content = fs.readFileSync(realTarget, "utf8");
      return `# Source: ${rel}\n${content}`;
    }
  } catch {
    return code;
  }
  return code;
}

export function loadHydratedRun(
  projectRoot: string,
  runId: string,
): SciReportHydratedRun | undefined {
  if (!SAFE_RUN_ID_RE.test(runId.trim())) return undefined;
  let runFile: string;
  try {
    runFile = assertInsideRoot(
      projectRoot,
      path.join(projectRoot, "runs", `${runId.trim()}.json`),
    );
  } catch {
    return undefined;
  }
  if (!fs.existsSync(runFile)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(runFile, "utf8")) as Record<
      string,
      unknown
    >;
    const task = asRecord(raw.task) ?? {};
    const result = asRecord(raw.result) ?? {};
    const rawCode = str(task.code);
    const code = rawCode
      ? resolveExecOpenScript(projectRoot, rawCode)
      : undefined;
    // A script has its figures beside its status, a computation has them in its result.
    const places = [result, asRecord(result.result) ?? {}];
    const plotSpecs: SciPlotSpec[] = [];
    const emptyPlots: string[] = [];
    for (const raw of places.flatMap((place) => [
      ...(Array.isArray(place.plot_specs) ? place.plot_specs : []),
      ...(place.plot_spec ? [place.plot_spec] : []),
    ])) {
      const title =
        str(asRecord(raw)?.title) ??
        str(task.title) ??
        `Figure ${plotSpecs.length + emptyPlots.length + 1}`;
      const norm = normalizeSciPlotSpec(raw, title);
      if (norm) {
        plotSpecs.push({
          ...norm,
          metadata: { ...(norm.metadata ?? {}), runId: runId.trim() },
        });
      } else {
        emptyPlots.push(title);
      }
    }
    const imageArtifacts = places.flatMap((place) =>
      strArray(place.image_artifacts),
    );
    // Also scan result.artifacts for images if image_artifacts was empty
    if (imageArtifacts.length === 0 && Array.isArray(result.artifacts)) {
      for (const art of result.artifacts) {
        const rec = asRecord(art);
        const rel = str(rec?.relative_path);
        if (rel && /\.(png|svg|jpg|jpeg|webp)$/i.test(rel)) {
          imageArtifacts.push(rel);
        }
      }
    }
    return {
      runId: runId.trim(),
      title: str(result.title) ?? str(task.title) ?? runId.trim(),
      operation: str(result.operation) ?? str(task.operation) ?? "compute",
      status: str(result.status) ?? "unknown",
      code,
      stdout:
        typeof result.stdout === "string" && result.stdout.trim()
          ? result.stdout.slice(0, 8000)
          : undefined,
      stderr:
        typeof result.stderr === "string" && result.stderr.trim()
          ? result.stderr.slice(0, 4000)
          : undefined,
      error:
        result.status === "error"
          ? (str(asRecord(result.error)?.message) ??
            (str(result.stderr)?.slice(-1500) || undefined))
          : undefined,
      scientificStatus: str(raw.scientific_status),
      imageArtifacts,
      plotSpecs,
      ...(emptyPlots.length > 0 ? { emptyPlots } : {}),
    };
  } catch {
    return undefined;
  }
}

function selectDistinctStaticImages(artifacts: string[] | undefined): string[] {
  if (!artifacts || artifacts.length === 0) return [];
  const byStem = new Map<string, string>();
  for (const rel of artifacts) {
    if (!/\.(png|svg|jpg|jpeg|webp)$/i.test(rel)) continue;
    const stem = rel.replace(/\.[^.]+$/, "").toLowerCase();
    const existing = byStem.get(stem);
    // Prefer raster PNG over SVG sibling when both were generated by save_figure
    if (!existing || (/\.png$/i.test(rel) && !/\.png$/i.test(existing))) {
      byStem.set(stem, rel);
    }
  }
  return Array.from(byStem.values());
}

function titleFromImagePath(relPath: string, fallback: string): string {
  const base = path.basename(relPath).replace(/\.[^.]+$/, "");
  const readable = base.replace(/[_-]+/g, " ").trim();
  return readable
    ? readable.charAt(0).toUpperCase() + readable.slice(1)
    : fallback;
}

/** Whether a step says more than its title and why its method was chosen. */
function hasContent(step: SciReportStep): boolean {
  return Boolean(
    step.derivationMarkdown?.trim() ||
      step.equations?.length ||
      step.inputPremise ||
      step.newAssumptions ||
      step.checksPerformed ||
      step.sourceBlockIds?.length ||
      step.runIds?.length ||
      step.figures?.length ||
      step.tables?.length ||
      step.reviewDiff,
  );
}

function isChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

export function hydrateReportRuns(
  projectRoot: string,
  report: SciSolveReport,
): SciSolveReport {
  const shownRuns = new Set<string>();

  const steps = report.steps.filter(hasContent).map((step) => {
    const runIds = Array.from(new Set(step.runIds ?? []));
    const hydratedRuns = runIds.flatMap(
      (runId) => loadHydratedRun(projectRoot, runId) ?? [],
    );
    // The figures of a run are taken from its archive each time; those of the model stay.
    const figures = (step.figures ?? [])
      .filter(
        (figure) => !hydratedRuns.some((run) => run.runId === figure.runId),
      )
      .map((figure) => ({ ...figure }));

    for (const run of hydratedRuns) {
      if (shownRuns.has(run.runId)) continue;
      shownRuns.add(run.runId);
      const add = (figure: Omit<SciReportFigure, "figureId" | "runId">) =>
        figures.push({
          figureId: `${step.stepId}-fig-${figures.length + 1}`,
          runId: run.runId,
          ...figure,
        });
      const images = selectDistinctStaticImages(run.imageArtifacts);
      const specs = run.plotSpecs ?? [];
      for (let i = 0; i < Math.max(images.length, specs.length); i += 1) {
        const spec = specs[i];
        const image = images[i];
        const given = figures.find(
          (figure) =>
            !figure.runId &&
            ((image && figure.staticImagePath === image) ||
              (spec && figure.plotSpec?.title === spec.title)),
        );
        if (given) {
          given.plotSpec ??= spec;
          given.staticImagePath ??= image;
          continue;
        }
        add({
          title:
            spec?.title ??
            (images.length > 1
              ? titleFromImagePath(image!, run.title)
              : run.title),
          caption: spec?.caption,
          plotSpec: spec,
          staticImagePath: image,
        });
      }
      for (const title of run.emptyPlots ?? []) add({ title });
    }

    return {
      ...step,
      runIds,
      hydratedRuns,
      figures,
    };
  });

  const cleanConventions = filterDisplayConventions(report.goal.conventions);
  const cleanChannelA = report.knowledgeRoute.channelA.map((item) => ({
    ...item,
    excerpt: formatKbExcerpt(item.excerpt),
  }));

  return {
    ...report,
    goal: {
      ...report.goal,
      conventions: cleanConventions,
    },
    knowledgeRoute: {
      ...report.knowledgeRoute,
      channelA: cleanChannelA,
    },
    steps,
    summary: {
      ...report.summary,
      independentChecks: report.summary.independentChecks.map((check) =>
        check.runId
          ? {
              ...check,
              runStatus:
                loadHydratedRun(projectRoot, check.runId)?.status ?? "missing",
            }
          : check,
      ),
    },
  };
}

/**
 * The answers to later messages that belong to the report and are not in its own answer yet: a run
 * has changed the report but not finalized it, or an earlier version has stored them so.
 */
export function answersApart(report: SciSolveReport): SciReportFollowUp[] {
  const followUps = report.followUps ?? [];
  const since = followUps.map(({ finalized }) => finalized).lastIndexOf(true);
  return followUps
    .slice(since + 1)
    .filter(({ answer, inChat }) => answer && !inChat);
}

/** How much of the plots goes out with a report. */
const PLOTS_IN_REPORT = 1024 * 1024;

/**
 * A report as the window reads it. The answers of the Host are limited, so each plot is in it
 * once, or not at all if there are too many; nor is what a step or an answer was before.
 */
export function reportForWindow(report: SciSolveReport): SciSolveReport {
  let room = PLOTS_IN_REPORT;
  return {
    ...report,
    followUps: answersApart(report).map(({ question, answer, startedAt }) => ({
      question,
      answer,
      startedAt,
    })),
    steps: report.steps.map((step) => ({
      ...step,
      hydratedRuns: step.hydratedRuns?.map((run) => ({
        ...run,
        plotSpecs: undefined,
      })),
      figures: step.figures?.map((figure) => {
        const size = JSON.stringify(figure.plotSpec ?? "").length;
        if (size > room)
          return { ...figure, plotSpec: undefined, plotOmitted: true };
        room -= size;
        return figure;
      }),
    })),
  };
}

export function saveSciReport(
  projectRoot: string,
  report: SciSolveReport,
): SciSolveReport {
  const dir = reportDir(projectRoot, report.reportId);
  fs.mkdirSync(dir, { recursive: true });
  const stamped: SciSolveReport = {
    ...report,
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
  };
  const filePath = reportJsonPath(projectRoot, stamped.reportId);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(stamped, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
  return stamped;
}

const IN_PROGRESS: SciSolveReportStatus[] = [
  "grounding",
  "deriving",
  "computing",
];

/** Whether a run goes on or is about to. */
type IsRunActive = (runId: string) => boolean;

/**
 * Reads a report. The end of a run is missing in its report if the project folder was away then,
 * so with isRunActive a report in progress whose run is not active counts as ended.
 */
export function readSciReport(
  projectRoot: string,
  reportId: string,
  options: { hydrate?: boolean; isRunActive?: IsRunActive } = {},
): SciSolveReport | undefined {
  let filePath: string;
  try {
    filePath = reportJsonPath(projectRoot, reportId);
  } catch {
    return undefined;
  }
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, "utf8"),
    ) as SciSolveReport;
    if (
      !parsed.goal ||
      !parsed.summary ||
      !parsed.knowledgeRoute ||
      !Array.isArray(parsed.steps)
    )
      return undefined;
    const { isRunActive } = options;
    if (
      isRunActive &&
      IN_PROGRESS.includes(parsed.status) &&
      !(parsed.runId && isRunActive(parsed.runId))
    )
      parsed.status =
        parsed.status === "grounding" && parsed.statusBeforeRun === "completed"
          ? "completed"
          : "unfinished";
    if (options.hydrate !== false) {
      return hydrateReportRuns(projectRoot, parsed);
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function listSciReports(
  projectRoot: string,
  sessionId?: string,
  isRunActive?: IsRunActive,
): SciSolveReportListItem[] {
  let root: string;
  try {
    root = reportsRoot(projectRoot);
  } catch {
    return [];
  }
  if (!fs.existsSync(root)) return [];
  const items: SciSolveReportListItem[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const report = readSciReport(projectRoot, entry.name, {
      hydrate: false,
      isRunActive,
    });
    if (!report) continue;
    if (sessionId && report.sessionId !== sessionId) continue;
    const steps = report.steps.filter(hasContent);
    const figureCount = steps.reduce(
      (acc, step) => acc + (step.figures?.length ?? 0),
      0,
    );
    const kbHits =
      report.knowledgeRoute.channelA.length +
      report.knowledgeRoute.channelM.length +
      report.knowledgeRoute.channelB.length;
    items.push({
      reportId: report.reportId,
      sessionId: report.sessionId,
      projectId: report.projectId,
      title: report.title,
      mode: report.mode,
      status: report.status,
      stepCount: steps.length,
      figureCount,
      kbHits,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      exportedHtmlPath: report.exportedHtmlPath,
      exportedPdfPath: report.exportedPdfPath,
    });
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const ABSTRACT_PATTERNS: Array<[RegExp, string]> = [
  [/积分|integral|quadrature|integrate/i, "oscillatory or singular integral"],
  [
    /奇点|singular|发散|diverge|正则化|regulariz/i,
    "integrable singularity removal coordinate transform",
  ],
  [
    /贝塞尔|bessel|hankel|laguerre|hermite|legendre|特殊函数/i,
    "special function orthogonality and asymptotic expansion",
  ],
  [
    /微分方程|ode|pde|floquet|mathieu|duffing|特征值|eigenvalue/i,
    "differential equation eigenvalue stability analysis",
  ],
  [
    /微分散射|截面|cross.?section|矩阵元|amplitude|dirac|spinor|旋量/i,
    "phase space Jacobian and spinor contraction",
  ],
  [
    /傅里叶|fourier|拉普拉斯|laplace|变换|transform/i,
    "integral transform and convolution",
  ],
  [
    /级数|微扰|perturbation|渐近|asymptotic|展开/i,
    "perturbation series and asymptotic expansion",
  ],
  [
    /涡旋|vortex|oam|角动量|方位角|azimuth/i,
    "azimuthal phase integration angular momentum conservation",
  ],
  [
    /混沌|chaos|lyapunov|分岔|bifurcation|滞后|hysteresis/i,
    "nonlinear dynamical system stability and Lyapunov spectrum",
  ],
];

/** What the kernel gets of a message as its concrete query. */
const MAX_QUERY_CHARS = 260;

/**
 * Formulates MATHSKILL's dual query views (concrete domain query + de-jargonized
 * structural/obstacle query) directly from a user problem prompt. A follow-up is too short to
 * be found by itself, so it is searched together with the question of its conversation.
 */
export function extractSolveQueries(
  prompt: string,
  question = "",
): {
  rawQuery: string;
  abstractQuery: string;
  titleHint: string;
  inferredMode: SciSolveReportMode;
} {
  const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
  const message = oneLine(prompt);
  const context = oneLine(question).slice(
    0,
    MAX_QUERY_CHARS - Math.min(message.length, MAX_QUERY_CHARS / 2) - 1,
  );
  const compact = [context, message].filter(Boolean).join(" ");
  const rawQuery = compact.slice(0, MAX_QUERY_CHARS);
  const matchedAbstract: string[] = [];
  for (const [re, desc] of ABSTRACT_PATTERNS) {
    if (re.test(compact)) matchedAbstract.push(desc);
  }
  const abstractQuery =
    matchedAbstract.length > 0
      ? matchedAbstract.slice(0, 4).join("; ")
      : "mathematical derivation analytic reduction numerical quadrature verification";
  const firstSentence =
    compact
      .split(/[。！？!?\n]/)[0]
      ?.trim()
      .slice(0, 72) || "Scientific Problem Solution";
  const isReviewIntent =
    /(勘误|审稿|核查错误|检查推导.*错|audit.*errata|review.*derivation)/i.test(
      compact,
    ) && !/(求解|推导.*并计算|derive.*solve)/i.test(compact);
  return {
    rawQuery,
    abstractQuery,
    titleHint: firstSentence,
    inferredMode: isReviewIntent ? "review" : "solve",
  };
}

function summarizeConventions(value: unknown): string | undefined {
  const rec = asRecord(value);
  if (!rec) return str(value);
  const parts = Object.entries(rec)
    .map(([k, v]) => {
      const clean = normalizeConventionValue(k, v);
      return clean ? `${k}: ${clean}` : undefined;
    })
    .filter((x): x is string => Boolean(x));
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/** What the kernel answered to the automatic routing, and how long that took. */
export interface SciRouteOutcome {
  routeResult?: unknown;
  durationMs?: number;
  routeError?: string;
}

function readRoute(
  input: SciRouteOutcome,
  rawQuery: string,
  abstractQuery: string,
): SciSolveReport["knowledgeRoute"] {
  const channelA: SciReportChannelAItem[] = [];
  const channelM: SciReportChannelMItem[] = [];
  const channelB: SciReportChannelBItem[] = [];

  const routeRec = asRecord(input.routeResult);
  const channels = asRecord(routeRec?.channels);

  if (channels && Array.isArray(channels.channel_a_relevance)) {
    for (const rawItem of channels.channel_a_relevance) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const blockId = str(item.block_id);
      if (!blockId) continue;
      channelA.push({
        blockId,
        documentId: str(item.document_id) ?? "unknown",
        title: str(item.title) ?? str(item.document_id) ?? blockId,
        page:
          typeof item.page_index_1based === "number"
            ? item.page_index_1based
            : null,
        lineStart: typeof item.line_start === "number" ? item.line_start : null,
        excerpt: formatKbExcerpt(str(item.text)),
        originKind: str(item.origin_kind),
        conventions: summarizeConventions(item.conventions),
        score:
          typeof item.rrf_score === "number"
            ? item.rrf_score
            : typeof item.bm25_score === "number"
              ? item.bm25_score
              : undefined,
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
    }
  }

  if (channels && Array.isArray(channels.channel_m_framework)) {
    for (const rawItem of channels.channel_m_framework) {
      const item = asRecord(rawItem);
      if (!item) continue;
      channelM.push({
        cardId: str(item.card_id),
        blockId: str(item.block_id) ?? strArray(item.anchor_block_ids)[0],
        documentId: str(item.document_id),
        title:
          str(item.section_title) ??
          str(item.title) ??
          str(item.document_id) ??
          "Framework & Conventions",
        validityRegime:
          str(item.validity_regime) ??
          str(item.transformation_effect) ??
          "Check domain validity and normalization conventions.",
        conventions: summarizeConventions(item.conventions),
        page:
          typeof item.page_index_1based === "number"
            ? item.page_index_1based
            : null,
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
    }
  }

  if (channels && Array.isArray(channels.channel_b_inspiration)) {
    for (const rawItem of channels.channel_b_inspiration) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const cardId = str(item.card_id) ?? str(item.radar_id);
      if (!cardId) continue;
      channelB.push({
        cardId,
        documentId: str(item.document_id) ?? null,
        title: str(item.title) ?? str(item.section_title) ?? cardId,
        mathematicalForm: str(item.mathematical_form) ?? "",
        coreObstacle: str(item.core_obstacle) ?? "",
        transformationEffect: str(item.transformation_effect) ?? "",
        validityRegime: str(item.validity_regime) ?? null,
        techniques: strArray(item.techniques),
        anchorBlockIds: strArray(item.anchor_block_ids),
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
    }
  }

  const totalHits = channelA.length + channelM.length + channelB.length;
  const routeStatus = input.routeError
    ? "unavailable"
    : !input.routeResult
      ? "idle"
      : totalHits > 0
        ? "grounded"
        : "empty";

  return {
    status: routeStatus,
    rawQuery,
    abstractQuery,
    durationMs: input.durationMs,
    note: input.routeError,
    translatedTerms: readTranslatedTerms(routeRec),
    channelA,
    channelM,
    channelB,
  };
}

export function createGroundedSolveReport(
  input: {
    projectRoot: string;
    projectId: string;
    sessionId: string;
    runId?: string;
    prompt: string;
    /** The message of the user, where the prompt is not in its words. */
    openedBy?: string;
  } & SciRouteOutcome,
): SciSolveReport {
  const { rawQuery, abstractQuery, titleHint, inferredMode } =
    extractSolveQueries(input.prompt);
  const now = new Date().toISOString();

  const report: SciSolveReport = {
    schemaVersion: 1,
    reportId: generateReportId(),
    sessionId: input.sessionId,
    projectId: input.projectId,
    runId: input.runId,
    mode: inferredMode,
    title: titleHint,
    status: "grounding",
    createdAt: now,
    updatedAt: now,
    goal: {
      question: input.prompt.trim(),
      openedBy: (input.openedBy ?? input.prompt).trim(),
      knownConditions: [],
      conventions: [],
      assumptionsAndScope: [],
    },
    knowledgeRoute: readRoute(input, rawQuery, abstractQuery),
    steps: [],
    summary: {
      finalAnswerBullets: [],
      independentChecks: [],
      failedRoutes: [],
      openQuestions: [],
    },
  };

  return saveSciReport(input.projectRoot, report);
}

/** What the conversation says if a solve run has no report, in the place of the report. */
export function formatNoReportNote(language: Language, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return language === "zh-CN"
    ? `（这次没有生成求解报告：报告无法保存到项目文件夹（${reason}）。回答只保留在对话里。请检查项目文件夹里的 runs/reports 是否可以写入，然后重新发送。）`
    : `(This run has no solve report: it could not be saved in the project folder (${reason}). The answer stays in the conversation only. Check that runs/reports in the project folder can be written, then send the message again.)`;
}

/** What a run knows of the report that it continues. */
export interface ContinuedSolveReport {
  /** The report as it was before the run. */
  before: SciSolveReport;
  message: string;
  /** What the routing found for the message. */
  knowledgeRoute: SciSolveReport["knowledgeRoute"];
  /** The steps that the run has written to it already, before it was resumed. */
  written?: string[];
  /** The steps that it has taken out of it by then. */
  removed?: string[];
}

/**
 * The report that a conversation works on, or worked on at a time: the one that it opened last,
 * as its last run has left it.
 */
export function latestSessionReport(
  projectRoot: string,
  sessionId: string,
  at?: string,
): SciSolveReport | undefined {
  const [latest] = listSciReports(projectRoot, sessionId)
    .filter(({ createdAt }) => !at || createdAt < at)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    latest &&
    readSciReport(projectRoot, latest.reportId, {
      hydrate: false,
      isRunActive: () => false,
    })
  );
}

/**
 * The report that a branch of a conversation starts with: a copy of the one that the
 * conversation worked on before the first message that the branch has left out, as it was then.
 * It keeps the time when it was opened, for a branch of the branch.
 */
export function branchSessionReport(
  input: BranchCut & {
    projectRoot: string;
    parentSessionId: string;
    sessionId: string;
  },
): SciSolveReport | undefined {
  const parent = latestSessionReport(
    input.projectRoot,
    input.parentSessionId,
    input.leftOutAt,
  );
  return parent && input.asked.length > 0
    ? copyForBranch(parent, input)
    : undefined;
}

/** What a branch has of the conversation that it comes from. */
interface BranchCut {
  /** The messages of the user that the branch has from the conversation. */
  asked: string[];
  /** When the first message was sent that the branch has left out. */
  leftOutAt?: string;
}

type AskedIn = (
  sessionId: string,
) => Array<{ createdAt: string; text: string }>;

/** A branch has copies of the messages that it keeps, with the time of each. */
function branchCut(
  sessionId: string,
  parentSessionId: string,
  askedIn: AskedIn,
): BranchCut {
  const times = new Set(askedIn(sessionId).map(({ createdAt }) => createdAt));
  const messages = askedIn(parentSessionId);
  return {
    asked: messages
      .filter(({ createdAt }) => times.has(createdAt))
      .map(({ text }) => text),
    leftOutAt: messages.find(({ createdAt }) => !times.has(createdAt))
      ?.createdAt,
  };
}

/**
 * The copy that a branch has of a report of the conversation that it comes from; it is made if
 * the branch has none yet. Nothing for a report of messages that the branch has left out.
 */
export function branchCopyOf(
  original: SciSolveReport,
  {
    projectRoot,
    sessionId,
    askedIn,
  }: { projectRoot: string; sessionId: string; askedIn: AskedIn },
): SciSolveReport | undefined {
  const cut = branchCut(sessionId, original.sessionId, askedIn);
  if (cut.leftOutAt && original.createdAt >= cut.leftOutAt) return undefined;
  // A copy keeps the time when the original was opened, also a copy of a copy.
  const copy = listSciReports(projectRoot, sessionId).find(
    ({ createdAt }) => createdAt === original.createdAt,
  );
  return (
    (copy && readSciReport(projectRoot, copy.reportId, { hydrate: false })) ??
    copyForBranch(original, { ...cut, projectRoot, sessionId })
  );
}

function copyForBranch(
  parent: SciSolveReport,
  input: BranchCut & { projectRoot: string; sessionId: string },
): SciSolveReport {
  const { projectRoot, leftOutAt } = input;
  const asked = input.asked.map((message) => message.trim());
  // Earlier versions recorded only the words of a message, and not what its run changed.
  const isKept = ({ question, startedAt }: SciReportFollowUp) =>
    startedAt ? !leftOutAt || startedAt < leftOutAt : asked.includes(question);
  return saveSciReport(projectRoot, {
    ...withoutFollowUps(parent, isKept),
    reportId: generateReportId(),
    sessionId: input.sessionId,
    exportedHtmlPath: undefined,
    exportedPdfPath: undefined,
  });
}

/**
 * The report that a conversation works on: its last one, or in a branch that has none yet a copy
 * of the one that the conversation it comes from had worked on.
 */
export function conversationReport(input: {
  projectRoot: string;
  sessionId: string;
  parentOf: (sessionId: string) => string | undefined;
  /** The messages of the user in a conversation. */
  askedIn: AskedIn;
}): SciSolveReport | undefined {
  const { projectRoot, sessionId, parentOf, askedIn } = input;
  let latest = latestSessionReport(projectRoot, sessionId);
  let parentSessionId = parentOf(sessionId);
  while (!latest && parentSessionId) {
    latest = branchSessionReport({
      projectRoot,
      parentSessionId,
      sessionId,
      ...branchCut(sessionId, parentSessionId, askedIn),
    });
    parentSessionId = parentOf(parentSessionId);
  }
  return latest;
}

/** A report without the follow-ups that isKept refuses, and without what their runs wrote. */
function withoutFollowUps(
  report: SciSolveReport,
  isKept: (item: SciReportFollowUp) => boolean,
): SciSolveReport {
  const kept = report.followUps?.filter(isKept);
  const leftOut = (report.followUps ?? []).filter((item) => !isKept(item));
  const written = leftOut.flatMap(({ steps = [] }) => steps);
  let steps = report.steps.flatMap((step) => {
    const first = written.find(({ stepId }) => stepId === step.stepId);
    return first ? (first.before ?? []) : step;
  });
  // What they have removed comes back in its place, the last removal first.
  for (const { stepId, removed, after } of [...written].reverse()) {
    // What the first message that left it out has found: an older version, or no step at all.
    const before = written.find((one) => one.stepId === stepId)?.before;
    if (!removed || !before) continue;
    steps = steps.filter((step) => step.stepId !== stepId);
    const at = after ? steps.findIndex((step) => step.stepId === after) + 1 : 0;
    steps.splice(at || (after ? placeOf(stepId, steps) : 0), 0, before);
  }
  return {
    ...report,
    ...leftOut.find(({ before }) => before)?.before,
    followUps: kept,
    steps: steps.map((step) => ({
      ...step,
      equations: step.equations.map((equation) =>
        (equation.numberedAt ?? 0) > (kept?.length ?? 0)
          ? { ...equation, label: undefined, numberedAt: undefined }
          : equation,
      ),
    })),
  };
}

/**
 * What a run continues in the report of its conversation; nothing if it has opened the report.
 * A run that is resumed has its message there already, and may have written steps for it.
 */
export function reportBeforeRun(
  report: SciSolveReport,
  runId: string,
): Pick<ContinuedSolveReport, "before" | "written" | "removed"> | undefined {
  if (report.runId !== runId) return { before: report };
  const own = report.followUps?.at(-1);
  return (
    own && {
      before: withoutFollowUps(report, (item) => item !== own),
      written: own.steps
        ?.filter(({ removed }) => !removed)
        .map(({ stepId }) => stepId),
      removed: own.steps
        ?.filter(({ removed }) => removed)
        .map(({ stepId }) => stepId),
    }
  );
}

/**
 * A report that a run has gone on in, as it is if the run has only taken steps out of it: what it
 * has written there goes with the problem that gets a report of its own.
 */
export function withOnlyRemovals(report: SciSolveReport): SciSolveReport {
  const last = report.followUps?.at(-1);
  if (!last) return report;
  const written = (last.steps ?? []).filter(({ removed }) => !removed);
  return {
    ...report,
    ...last.before,
    followUps: [
      ...report.followUps!.slice(0, -1),
      {
        ...last,
        answer: undefined,
        finalized: undefined,
        steps: (last.steps ?? []).filter(({ removed }) => removed),
      },
    ],
    steps: report.steps.flatMap((step) => {
      const own = written.find(({ stepId }) => stepId === step.stepId);
      return own ? (own.before ?? []) : step;
    }),
  };
}

/** Records for the last message that its run writes a step, and what the step was before. */
function recordStep(
  followUps: SciReportFollowUp[],
  stepId: string,
  before?: SciReportStep,
): SciReportFollowUp[] {
  const last = followUps.at(-1);
  const known = last?.steps?.find((step) => step.stepId === stepId);
  if (!last || (known && !known.removed)) return followUps;
  const steps = known
    ? // It was taken out and is written again, which changes it.
      last.steps!.map((step) =>
        step === known ? { stepId, before: known.before } : step,
      )
    : [
        ...(last.steps ?? []),
        { stepId, before: before && { ...before, hydratedRuns: undefined } },
      ];
  return [...followUps.slice(0, -1), { ...last, steps }];
}

/** Whether a report says something else about its problem than before, such as a convention. */
export function hasOtherGoal(
  projectRoot: string,
  {
    reportId,
    title,
    mode,
    goal,
  }: Pick<SciSolveReport, "reportId" | "title" | "mode" | "goal">,
): boolean {
  const now = readSciReport(projectRoot, reportId, { hydrate: false });
  return (
    JSON.stringify([now?.title, now?.mode, now?.goal]) !==
    JSON.stringify([title, mode, goal])
  );
}

/** Whether a report still has the answer that it had before. */
export function hasSameAnswer(
  report: Pick<SciSolveReport, "summary">,
  before: Pick<SciSolveReport, "summary">,
): boolean {
  return (
    JSON.stringify(report.summary.finalAnswerBullets) ===
    JSON.stringify(before.summary.finalAnswerBullets)
  );
}

/**
 * Continues a report with a later message of its conversation. What the routing found this time
 * comes first in the report, and is also returned on its own.
 */
export function continueSolveReport(
  before: SciSolveReport,
  input: {
    projectRoot: string;
    runId: string;
    prompt: string;
  } & (
    | ({
        queries: { rawQuery: string; abstractQuery: string };
      } & SciRouteOutcome)
    // A run that goes on in another report than it started in has routed its message already.
    | { knowledgeRoute: SciSolveReport["knowledgeRoute"] }
  ),
): {
  report: SciSolveReport;
  knowledgeRoute: SciSolveReport["knowledgeRoute"];
} {
  const knowledgeRoute =
    "knowledgeRoute" in input
      ? input.knowledgeRoute
      : readRoute(input, input.queries.rawQuery, input.queries.abstractQuery);
  const old = before.knowledgeRoute;
  const merge = <T>(found: T[], kept: T[], id: (item: T) => unknown) => [
    ...found,
    ...kept.filter((item) => !found.some((other) => id(other) === id(item))),
  ];
  const question = input.prompt.trim();
  const followUps = before.followUps ?? [];
  const asked = followUps.at(-1);
  const isOwn = ({ stepId }: SciReportStep) =>
    !asked || asked.steps?.some((step) => step.stepId === stepId);
  // The answer can also stand in a step, or have replaced that of the report.
  const unanswered =
    !before.steps.some((step) => step.isChatAnswer && isOwn(step)) &&
    (asked
      ? !asked.finalized &&
        asked.answer === undefined &&
        (!asked.before || hasSameAnswer(before, asked.before))
      : before.summary.finalAnswerBullets.length === 0);
  const changed: Partial<SciSolveReport> = {};
  // A run that is resumed asks nothing new.
  if (before.runId !== input.runId) {
    const { mode, title, status, goal, summary } = before;
    const startedAt = new Date().toISOString();
    changed.statusBeforeRun = status;
    // A message that is sent again because it got no answer takes the place of the first try.
    // The same words after an answer are another message, such as "go on".
    if (
      !unanswered ||
      question !== (asked?.question ?? goal.openedBy ?? goal.question)
    )
      changed.followUps = [
        ...followUps,
        {
          question,
          startedAt,
          before: { mode, title, status, goal, summary },
        },
      ];
    else if (asked)
      changed.followUps = [...followUps.slice(0, -1), { ...asked, startedAt }];
    else changed.createdAt = startedAt;
  }
  let equations = 0;
  const report = saveSciReport(input.projectRoot, {
    ...before,
    ...changed,
    // The message may put an equation between those of an earlier version, which have no label but
    // are referred to by the number that is shown.
    steps: before.steps.map((step) => ({
      ...step,
      equations: step.equations.map((equation) => {
        equations += 1;
        return equation.label?.trim()
          ? equation
          : {
              ...equation,
              label: `(${equations})`,
              numberedAt: followUps.length,
            };
      }),
    })),
    runId: input.runId,
    // What a run has finalized stays so when it is resumed.
    status:
      before.runId === input.runId && !unanswered ? before.status : "grounding",
    knowledgeRoute: {
      ...(knowledgeRoute.status === "grounded" || old.status !== "grounded"
        ? knowledgeRoute
        : old),
      channelA: merge(knowledgeRoute.channelA, old.channelA, (a) => a.blockId),
      channelM: merge(
        knowledgeRoute.channelM,
        old.channelM,
        (m) => m.cardId ?? m.blockId,
      ),
      channelB: merge(knowledgeRoute.channelB, old.channelB, (b) => b.cardId),
    },
  });
  return { report, knowledgeRoute };
}

/** The number of a step in its step_id, and what follows it: 8 and "a" for step-008a. */
function numberOf(stepId: string): [number, string] | undefined {
  const [, number, rest = ""] = /^step-(\d+)(.*)$/.exec(stepId) ?? [];
  return number === undefined ? undefined : [Number(number), rest];
}

/** Where a new step belongs: step-008a stands after step-008 and before step-009. */
function placeOf(stepId: string, steps: SciReportStep[]): number {
  const own = numberOf(stepId);
  if (!own) return steps.length;
  const isEarlier = steps.map((step) => {
    const other = numberOf(step.stepId);
    return (
      other !== undefined &&
      (other[0] === own[0] ? other[1] < own[1] : other[0] < own[0])
    );
  });
  const at = isEarlier.lastIndexOf(true) + 1;
  // One without a number belongs to the step before it.
  const next = steps.slice(at).findIndex((step) => numberOf(step.stepId));
  return next < 0 ? steps.length : at + next;
}

export function upsertSciReportStep(
  projectRoot: string,
  reportId: string,
  step: SciReportStep,
  more: Pick<SciSolveReport, "runId" | "uncheckedBlockIds"> = {},
): SciSolveReport {
  const existing = readSciReport(projectRoot, reportId, { hydrate: false });
  if (!existing) {
    throw new Error(`Solve report not found: ${reportId}`);
  }
  const stepId = step.stepId.trim() || nextStepId(existing.steps);
  const equations = Array.isArray(step.equations) ? step.equations : [];
  const labels = new Set(equations.map(({ label }) => label?.trim()));
  // Numbered within the step, so that a change of one step leaves the numbers of the others.
  const freeLabel = (number: number): string => {
    const label = `(${stepId.replace(/^step-0*/, "")}.${number})`;
    if (labels.has(label)) return freeLabel(number + 1);
    labels.add(label);
    return label;
  };
  const normalizedStep: SciReportStep = {
    ...step,
    stepId,
    title: step.title.trim() || "Derivation Step",
    originKind: step.originKind ?? "ai_draft",
    derivationStatus: step.derivationStatus ?? "partially_checked",
    methodChoiceReason: step.methodChoiceReason ?? "",
    derivationMarkdown: step.derivationMarkdown ?? "",
    equations: equations.map((equation, index) =>
      equation.label?.trim()
        ? equation
        : { ...equation, label: freeLabel(index + 1) },
    ),
    sourceBlockIds: strArray(step.sourceBlockIds),
    runIds: strArray(step.runIds),
    figures: Array.isArray(step.figures) ? step.figures : [],
    tables: Array.isArray(step.tables) ? step.tables : [],
  };
  if (!hasContent(normalizedStep))
    throw new Error(
      `Nothing was stored. Step ${normalizedStep.stepId} has no content yet: give at least one of derivation_markdown, equations, checks_performed, run_ids, tables, figures.`,
    );

  const nextSteps = [...existing.steps];
  const idx = nextSteps.findIndex((s) => s.stepId === normalizedStep.stepId);
  // A step that this message has taken out goes back to its place.
  const removed = existing.followUps
    ?.at(-1)
    ?.steps?.find(
      (step) => step.stepId === normalizedStep.stepId && step.removed,
    );
  const after = removed?.after
    ? nextSteps.findIndex((s) => s.stepId === removed.after)
    : -1;
  if (idx >= 0) nextSteps[idx] = normalizedStep;
  else if (removed && (after >= 0 || !removed.after))
    nextSteps.splice(after + 1, 0, normalizedStep);
  else
    nextSteps.splice(
      placeOf(normalizedStep.stepId, nextSteps),
      0,
      normalizedStep,
    );

  const hydrated = hydrateReportRuns(projectRoot, {
    ...existing,
    status: existing.status === "completed" ? "completed" : "deriving",
    steps: nextSteps,
    followUps:
      existing.followUps &&
      recordStep(
        existing.followUps,
        normalizedStep.stepId,
        existing.steps[idx],
      ),
    ...more,
  });
  return saveSciReport(projectRoot, hydrated);
}

/**
 * Takes a step out of a report. The message whose run does this keeps what the step was and where
 * it stood, for a branch without that message.
 */
export function removeSciReportStep(
  projectRoot: string,
  reportId: string,
  stepId: string,
  runId?: string,
): { report: SciSolveReport; mentionedIn: string[] } {
  const existing = readSciReport(projectRoot, reportId, { hydrate: false });
  if (!existing) throw new Error(`Solve report not found: ${reportId}`);
  const at = existing.steps.findIndex((step) => step.stepId === stepId);
  const step = existing.steps[at];
  if (!step)
    throw new Error(
      `Nothing was removed. The report has no ${stepId || "step without a step_id"}; it has ${existing.steps.map((one) => one.stepId).join(", ") || "no steps"}.`,
    );
  const steps = existing.steps.filter((_, index) => index !== at);
  const last = existing.followUps?.at(-1);
  const own = last?.steps?.find((one) => one.stepId === stepId);
  const others = last?.steps?.filter((one) => one !== own) ?? [];
  const followUps = last && [
    ...existing.followUps!.slice(0, -1),
    {
      ...last,
      // A step that the message itself has written leaves nothing behind.
      steps:
        own && !own.before
          ? others
          : [
              ...others,
              {
                stepId,
                before: own?.before ?? { ...step, hydratedRuns: undefined },
                removed: true as const,
                after: existing.steps[at - 1]?.stepId,
              },
            ],
    },
  ];
  const mentionedIn = mentionsOf({ ...existing, steps }, [
    stepId,
    ...step.equations.map(({ label }) => label ?? ""),
  ]);
  const report = saveSciReport(projectRoot, {
    ...existing,
    ...(runId && { runId }),
    status: existing.status === "completed" ? "completed" : "deriving",
    steps,
    ...(step.runIds?.length && {
      removedRunIds: [
        ...new Set([...(existing.removedRunIds ?? []), ...step.runIds]),
      ],
    }),
    ...(followUps && { followUps }),
  });
  return { report, mentionedIn };
}

/** Where a report speaks of a step, as step-008, 第 8 步 or step 8, or of an equation by its label. */
export function mentionsOf(
  { steps, summary }: Pick<SciSolveReport, "steps" | "summary">,
  names: string[],
): string[] {
  const patterns = names.filter(Boolean).flatMap((name) => {
    const [number, rest = ""] = numberOf(name) ?? [];
    const said = `\\s*${number}${escapeRegExp(rest)}`;
    return [
      `(?<![\\w\\\\-])${escapeRegExp(name)}(?![\\w-])`,
      ...(number === undefined
        ? []
        : [`第${said}\\s*步`, `(?:步骤|[Ss]teps?)${said}(?!\\w)`]),
    ];
  });
  if (patterns.length === 0) return [];
  const mention = new RegExp(patterns.join("|"));
  return [
    ...steps
      .filter((step) =>
        mention.test(
          [
            step.title,
            step.inputPremise,
            step.methodChoiceReason,
            step.derivationMarkdown,
            step.newAssumptions,
            step.checksPerformed,
          ].join("\n"),
        ),
      )
      .map((step) => step.stepId),
    ...(mention.test(textsIn(summary).join("\n")) ? ["the summary"] : []),
  ];
}

const textsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Object.values(value ?? {}).flatMap(textsIn);

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The step_id for a step after all those of a report. */
function nextStepId(steps: SciReportStep[]): string {
  const numbers = steps.map(({ stepId }) => numberOf(stepId)?.[0] ?? 0);
  return `step-${String(Math.max(steps.length, ...numbers) + 1).padStart(3, "0")}`;
}

/**
 * Brings the report in line with a run that has ended: it gets the final answer and the
 * computations that the model has not put there itself, and is "completed" only if the model
 * has finalized it. A run that goes on with another problem has no final answer yet.
 */
export function reconcileSolveReportAfterRun(
  projectRoot: string,
  reportId: string,
  input: {
    finalText?: string;
    executedRunIds: string[];
    /** The report that the run continued, as it was before. */
    before?: SciSolveReport;
  },
): SciSolveReport | undefined {
  const existing = readSciReport(projectRoot, reportId, { hydrate: true });
  if (!existing) return undefined;

  const finalized = existing.status === "completed";
  const before = input.before?.reportId === reportId ? input.before : undefined;
  let followUps = [...(existing.followUps ?? [])];
  const steps = [...existing.steps];
  const linked = new Set([
    ...steps.flatMap((step) => step.runIds ?? []),
    ...(existing.removedRunIds ?? []),
  ]);
  const runIds = [...new Set(input.executedRunIds)].filter(
    (runId) =>
      !linked.has(runId) &&
      loadHydratedRun(projectRoot, runId)?.status === "success",
  );
  const summary = { ...existing.summary };

  const last = steps.at(-1);
  const answerStep = (title: string, derivationMarkdown: string) => {
    const stepId = nextStepId(steps);
    followUps = recordStep(followUps, stepId);
    steps.push({
      stepId,
      title,
      originKind: "ai_draft",
      derivationStatus: "not_assessed",
      isChatAnswer: true,
      methodChoiceReason: "",
      // Its formulas stand in it where the model wrote them; as equations of the step
      // they would be shown a second time below it.
      derivationMarkdown,
      equations: [],
      runIds,
    });
  };
  const followUp = followUps.at(-1);
  /** The last step that was written for a later message. */
  const own = steps
    .filter(({ stepId }) =>
      followUp?.steps?.some((step) => step.stepId === stepId && !step.removed),
    )
    .at(-1);
  const zh = isChinese(existing.goal.question);
  const answer = finalized ? undefined : input.finalText;
  if (!last) {
    if (input.finalText)
      answerStep(
        zh ? "模型的最终回答" : "Final answer of the model",
        input.finalText,
      );
  } else if (followUp && runIds.length > 0 && before && !own) {
    // The computations do not belong to a step of an earlier message.
    answerStep(
      `${zh ? "追问：" : "Follow-up: "}${followUp.question.slice(0, 60)}`,
      answer ?? "",
    );
  } else {
    const step = own ?? last;
    if (runIds.length > 0)
      steps[steps.indexOf(step)] = {
        ...step,
        runIds: [...(step.runIds ?? []), ...runIds],
      };
    if (answer && followUp)
      followUps[followUps.length - 1] = {
        ...followUp,
        answer,
        ...(followUp.before &&
          !followUp.steps?.length &&
          !hasOtherGoal(projectRoot, { ...followUp.before, reportId }) && {
            inChat: true,
          }),
      };
    else if (answer)
      summary.finalAnswerBullets = [...summary.finalAnswerBullets, answer];
  }

  return saveSciReport(
    projectRoot,
    hydrateReportRuns(projectRoot, {
      ...existing,
      status:
        finalized || (runIds.length === 0 && staysCompleted(existing, before))
          ? "completed"
          : "unfinished",
      steps,
      summary,
      ...(followUps.length > 0 ? { followUps } : {}),
    }),
  );
}

/** Marks a report whose run ended without an answer, unless its status says how it ended already. */
export function endSolveReport(
  projectRoot: string,
  reportId: string,
  status: SciSolveReportStatus,
  before?: SciSolveReport,
): SciSolveReport | undefined {
  const existing = readSciReport(projectRoot, reportId, { hydrate: false });
  if (!existing || !IN_PROGRESS.includes(existing.status)) return existing;
  return saveSciReport(projectRoot, {
    ...existing,
    status: staysCompleted(existing, before) ? "completed" : status,
  });
}

/** Ends the report of a run that was lost with its Host: nothing works on it any more. */
export function endReportOfLostRun(
  projectRoot: string,
  sessionId: string,
  runId: string,
): void {
  const report = latestSessionReport(projectRoot, sessionId);
  if (report?.runId === runId)
    endSolveReport(projectRoot, report.reportId, report.status);
}

/** Whether a report was completed before a run and no tool of the run has written to it. */
function staysCompleted(report: SciSolveReport, before?: SciSolveReport) {
  return (
    before?.reportId === report.reportId &&
    before.status === "completed" &&
    report.status === "grounding"
  );
}

/** The report that a message continues, in short. */
function formatReportSoFar(report: SciSolveReport): string[] {
  const short = (text: string | undefined, length: number) => {
    const line = (text ?? "").replace(/\s+/g, " ").trim();
    return line.length > length ? `${line.slice(0, length)}…` : line;
  };
  const { goal, summary } = report;
  return [
    `This message continues the report "${short(report.title, 100)}" of this conversation.`,
    `Goal: ${short(goal.question, 600)}${goal.targetExpression ? ` | target: ${short(goal.targetExpression, 200)}` : ""}`,
    ...goal.conventions.map(
      ({ name, value }) => `Convention: ${short(`${name} = ${value}`, 160)}`,
    ),
    ...report.steps
      .filter(hasContent)
      .map(
        (step) =>
          `  - ${step.stepId} | ${short(step.title, 100)} | ${step.derivationStatus} | ${short(step.equations?.at(-1)?.latex || step.derivationMarkdown, 160)}${step.runIds?.length ? ` | runs: ${step.runIds.join(", ")}` : ""}`,
      ),
    ...(summary.finalAnswerBullets.length > 0
      ? [
          `Answer of the report so far: ${short(summary.finalAnswerBullets.join(" "), 6000)}`,
        ]
      : []),
    ...answersApart(report).map(
      ({ question, answer }) =>
        `Not in it yet, the answer to "${short(question, 100)}": ${short(answer, 3000)}`,
    ),
    "Answer the message on this basis. If it only asks about the report as it is, answer in chat and leave the report unchanged. Otherwise revise the report: it is one document with the solution as it stands now, not a record of the messages. Who reads nothing else must find one consistent derivation and one answer to the whole problem. Only for a clearly different problem open a new one: sci_report_init(title=..., question=..., new_report=true).",
  ];
}

const SOURCE_CONVENTIONS_NOTE =
  "Units, metric and symbols differ between sources: what is given as the conventions of a source holds for its formulas only. Choose the conventions of your own solution and convert into them what you take over.";

function formatSourceConventions(conventions: string | undefined): string {
  return conventions ? ` [conventions of this source: ${conventions}]` : "";
}

/** Fewer direct hits than the routing has room for mean that a question may have missed papers. */
const ENOUGH_DIRECT_HITS = 3;

/** At least as many Chinese characters as words in Latin letters, such as names and symbols. */
function isMostlyChinese(text: string): boolean {
  const count = (pattern: RegExp) => text.match(pattern)?.length ?? 0;
  return isChinese(text) && count(/[\u4e00-\u9fff]/g) >= count(/[A-Za-z]+/g);
}

/** The terms of a question that the kernel knows in English and searched for in both languages. */
function formatSearchedTerms(
  translatedTerms: Array<{ source: string; target: string }> = [],
): string | undefined {
  return translatedTerms.length > 0
    ? `The automatic search translated these terms of the question into English: ${translatedTerms.map(({ source, target }) => `${source} = ${target}`).join(", ")}.`
    : undefined;
}

/**
 * Most papers are in English. A question in Chinese finds them by the terms that the kernel
 * knows in English; without those, hits say only that a paper holds its Latin letters.
 */
function formatEnglishHint(
  question: string,
  directHits: number,
  searchedInEnglish: boolean,
): string | undefined {
  if (
    !isMostlyChinese(question) ||
    (searchedInEnglish && directHits >= ENOUGH_DIRECT_HITS)
  )
    return undefined;
  return [
    "The question is in Chinese and the library mostly in English,",
    searchedInEnglish
      ? `so the automatic search found ${directHits === 0 ? "no" : "only few"} source blocks.`
      : `and the automatic search has no English terms for it${directHits === 0 ? "" : ": the source blocks below may have matched only its Latin letters and numbers"}.`,
    "If the answer depends on the literature, call sci_route with the key terms in English before you conclude that the library has nothing.",
  ].join(" ");
}

function readTranslatedTerms(
  route: Record<string, unknown> | undefined,
): Array<{ source: string; target: string }> | undefined {
  const terms = asRecord(route?.query_plan)?.translated_terms;
  if (!Array.isArray(terms)) return undefined;
  return terms.flatMap((term) => {
    const source = str(asRecord(term)?.source);
    const target = str(asRecord(term)?.target);
    return source && target ? [{ source, target }] : [];
  });
}

/** knowledgeRoute is what the routing found for this message, which a continued report adds to. */
export function formatPhase0RoutePromptContext(
  report: SciSolveReport,
  knowledgeRoute = report.knowledgeRoute,
  continues = false,
): string {
  const lines: string[] = [
    `[TSUNAMI Sci · Solve Mode Active — report_id: ${report.reportId}]`,
    ...(continues ? formatReportSoFar(report) : []),
    knowledgeRoute.status === "unavailable"
      ? "The literature libraries did not answer the automatic routing in time. Call sci_route yourself before you rely on memory."
      : knowledgeRoute.status === "idle"
        ? "The literature libraries have not been searched yet. Call sci_route before you rely on memory."
        : `Phase 0 automatic three-channel knowledge base routing has already been executed (${knowledgeRoute.status}, ${knowledgeRoute.durationMs ?? 0}ms).`,
  ];

  const searchedTerms = formatSearchedTerms(knowledgeRoute.translatedTerms);
  const englishHint = formatEnglishHint(
    knowledgeRoute.rawQuery,
    knowledgeRoute.channelA.length,
    Boolean(searchedTerms),
  );
  if (searchedTerms) lines.push(searchedTerms);
  if (englishHint) lines.push(englishHint);
  if (
    [...knowledgeRoute.channelA, ...knowledgeRoute.channelM].some(
      (item) => item.conventions,
    )
  )
    lines.push(SOURCE_CONVENTIONS_NOTE);
  if (knowledgeRoute.channelA.length > 0) {
    lines.push(
      "Channel A (Direct Source Blocks — call sci_show before citing):",
    );
    for (const a of knowledgeRoute.channelA) {
      const scopeTag = a.kbScope ? `[${a.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}block_id=${a.blockId} | doc=${a.documentId}${a.page ? ` p.${a.page}` : ""} | ${a.excerpt.replace(/\s+/g, " ").slice(0, 140)}${formatSourceConventions(a.conventions)}`,
      );
    }
  }
  if (knowledgeRoute.channelM.length > 0) {
    lines.push("Channel M (Framework, Validity Regime & Conventions):");
    for (const m of knowledgeRoute.channelM) {
      const scopeTag = m.kbScope ? `[${m.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}${m.title}: ${m.validityRegime}${formatSourceConventions(m.conventions)}`,
      );
    }
  }
  if (knowledgeRoute.channelB.length > 0) {
    lines.push(
      "Channel B (Cross-Domain MethodCards — inspiration, verify before applying):",
    );
    for (const b of knowledgeRoute.channelB) {
      const scopeTag = b.kbScope ? `[${b.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}card_id=${b.cardId} | form=${b.mathematicalForm} | obstacle=${b.coreObstacle} | effect=${b.transformationEffect}`,
      );
    }
  }
  if (knowledgeRoute.status === "empty" && !englishHint) {
    lines.push(
      "Knowledge base returned no direct hits for this problem; proceed cleanly from first principles with SymPy/SciPy verification.",
    );
  }

  lines.push(
    "Structured Report Discipline (MUST follow to populate the user's live Solve Report panel):",
    `1. ${continues ? "If the problem, its conditions or its scope change, call" : "Call"} sci_report_init(report_id="${report.reportId}", title=..., question=..., target_expression=..., known_conditions=[...], conventions=[...], assumptions_and_scope=[...])${continues ? "" : " once you frame the problem"}; conventions are the units, metric and symbols of your solution.`,
    "2. Execute symbolic/numerical verification & plotting via sci_run_script / sci_compute / sci_plot (using save_figure and emit_plot_spec for visual curves).",
    `3. ${continues ? "Change the steps that the message affects, wherever they stand: write anew each one that no longer holds as it is, under its own step_id, take out with delete=true what is superseded, and add a step only for what is new. For each" : "For each major derivation/computation step (step-001, step-002, ...)"}, call sci_report_upsert_step(report_id="${report.reportId}", step_id=..., title=..., method_choice_reason=..., derivation_markdown=..., equations=[...], new_assumptions=..., checks_performed=..., source_block_ids=[...], run_ids=[...]); plots and code are taken from the runs in run_ids. An equation without a label is numbered by its step: (2.1) is the first one of step-002.${continues ? ` A new step stands where its step_id puts it: step-002a comes after step-002, and the next free one at the end is ${nextStepId(report.steps)}. With a new derivation_markdown an earlier step keeps its title and method_choice_reason if you leave them out, and loses the equations, sources, runs and checks of the old text, so give again what still holds. Other steps refer to an equation by its label: one that stays keeps it. Read a step with sci_report_read(step_ids=[...]) before you write it anew.` : ""}`,
    `4. Before ending your turn${continues ? " after a change of the report" : ""}, call sci_report_finalize(report_id="${report.reportId}", final_answer_bullets=[...], final_formula_latex=..., independent_checks=[...], failed_routes=[...], open_questions=[...], candidate_method_card=...) and provide a concise executive summary in chat. Without it the report stays unfinished.${continues ? " final_answer_bullets are the answer to the whole problem as it stands now and replace what the report has: take over from the earlier answers above what still holds. Say in chat which steps you have changed." : ""}`,
  );

  return lines.join("\n");
}

export interface AutoGroundContextResult {
  text: string;
  channelA: number;
  channelM: number;
  channelB: number;
  totalHits: number;
  topDocs: string[];
  topCards: string[];
  scopes: string[];
}

/**
 * Formats a compact, high-signal automatic Global + Project KB grounding block
 * for general agent modes (execute / plan / goal). Returns undefined when the
 * KB yields zero hits so non-matching turns suffer zero prompt bloat, unless the
 * question is in Chinese and may find more in English.
 */
export function formatAutoGroundPromptContext(
  routeResult: unknown,
  durationMs: number,
  question = "",
): AutoGroundContextResult | undefined {
  const routeRec = asRecord(routeResult);
  const channels = asRecord(routeRec?.channels);
  const queryPlan = asRecord(routeRec?.query_plan);
  if (!channels) return undefined;

  const rawA = Array.isArray(channels.channel_a_relevance)
    ? channels.channel_a_relevance
    : [];
  const rawM = Array.isArray(channels.channel_m_framework)
    ? channels.channel_m_framework
    : [];
  const rawB = Array.isArray(channels.channel_b_inspiration)
    ? channels.channel_b_inspiration
    : [];

  const totalHits = rawA.length + rawM.length + rawB.length;
  const scopes = strArray(queryPlan?.kb_scopes_searched);
  const searchedTerms = formatSearchedTerms(readTranslatedTerms(routeRec));
  const englishHint =
    scopes.length > 0
      ? formatEnglishHint(question, rawA.length, Boolean(searchedTerms))
      : undefined;
  if (totalHits === 0 && !englishHint) return undefined;

  const topDocs: string[] = [];
  const topCards: string[] = [];
  const lines: string[] = [
    `[TSUNAMI Sci · Global Knowledge Base Auto-Context (${totalHits} hits across ${scopes.join("+") || "global"}, ${durationMs}ms)]`,
    ...(totalHits > 0
      ? [
          "Relevant literature and cross-domain MethodCards were automatically retrieved from the user's persistent Knowledge Base. Use them when helpful, verify any cited equation verbatim via sci_show(block_id), and ignore irrelevant items.",
        ]
      : []),
    ...(searchedTerms ? [searchedTerms] : []),
    ...(englishHint ? [englishHint] : []),
    ...([...rawA, ...rawM].some((item) =>
      summarizeConventions(asRecord(item)?.conventions),
    )
      ? [SOURCE_CONVENTIONS_NOTE]
      : []),
  ];

  if (rawA.length > 0) {
    lines.push(
      "Channel A (Direct Source Blocks — call sci_show before citing):",
    );
    for (const rawItem of rawA.slice(0, 3)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const bid = str(item.block_id);
      const title = str(item.title) ?? str(item.document_id) ?? "source";
      if (title && !topDocs.includes(title)) topDocs.push(title);
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const page =
        typeof item.page_index_1based === "number"
          ? ` p.${item.page_index_1based}`
          : "";
      const snippet = (str(item.text) ?? "").replace(/\s+/g, " ").slice(0, 160);
      lines.push(
        `  - ${scopeTag}block_id=${bid} | ${title}${page} | ${snippet}${formatSourceConventions(summarizeConventions(item.conventions))}`,
      );
    }
  }

  if (rawM.length > 0) {
    lines.push("Channel M (Framework, Conventions & Validity Regimes):");
    for (const rawItem of rawM.slice(0, 2)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const title =
        str(item.section_title) ??
        str(item.title) ??
        str(item.document_id) ??
        "Framework";
      const regime =
        str(item.validity_regime) ?? str(item.transformation_effect) ?? "";
      lines.push(
        `  - ${scopeTag}${title}: ${regime}${formatSourceConventions(summarizeConventions(item.conventions))}`,
      );
    }
  }

  if (rawB.length > 0) {
    lines.push("Channel B (Cross-Domain 4-Tuple MethodCards — inspiration):");
    for (const rawItem of rawB.slice(0, 3)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const cid = str(item.card_id) ?? str(item.radar_id) ?? "card";
      const title = str(item.section_title) ?? str(item.title) ?? cid;
      if (title && !topCards.includes(title)) topCards.push(title);
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const form = str(item.mathematical_form) ?? "";
      const obstacle = str(item.core_obstacle) ?? "";
      const effect = str(item.transformation_effect) ?? "";
      const anchors = strArray(item.anchor_block_ids);
      lines.push(
        `  - ${scopeTag}card_id=${cid}${anchors[0] ? ` (anchor=${anchors[0]})` : ""} | form=${form} | obstacle=${obstacle} | effect=${effect}`,
      );
    }
  }

  return {
    text: lines.join("\n"),
    channelA: rawA.length,
    channelM: rawM.length,
    channelB: rawB.length,
    totalHits,
    topDocs,
    topCards,
    scopes: scopes.length > 0 ? scopes : ["global"],
  };
}
