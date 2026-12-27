/**
 * Structured problem-solving report contracts for TSUNAMI Sci (Solve Mode).
 * Aligned with MATHSKILL's research-goal, three-channel routing, and
 * step-by-step derivation record schema.
 */

import type { SciPlotSpec } from "./sci-contracts.js";

export type SciSolveReportMode = "solve" | "review";

export type SciSolveReportStatus =
  | "grounding"
  | "deriving"
  | "computing"
  | "completed"
  /** The run ended, but the model did not finalize the report. */
  | "unfinished"
  /** The run failed. */
  | "failed";

export type SciSolveDerivationStatus =
  | "not_assessed"
  | "partially_checked"
  | "supported_under_assumptions"
  | "disputed";

export type SciSolveOriginKind = "literature" | "user_derivation" | "ai_draft";

export interface SciReportConvention {
  name: string;
  value: string;
  sourceBlockId?: string;
}

export interface SciReportChannelAItem {
  blockId: string;
  documentId: string;
  title: string;
  page?: number | null;
  lineStart?: number | null;
  excerpt: string;
  originKind?: string;
  /** Those of the source. They can differ from those of other sources and of the report. */
  conventions?: string;
  score?: number;
  kbScope?: "global" | "project";
}

export interface SciReportChannelMItem {
  cardId?: string;
  blockId?: string;
  documentId?: string;
  title: string;
  validityRegime: string;
  conventions?: string;
  page?: number | null;
  kbScope?: "global" | "project";
}

export interface SciReportChannelBItem {
  cardId: string;
  documentId?: string | null;
  title: string;
  mathematicalForm: string;
  coreObstacle: string;
  transformationEffect: string;
  validityRegime?: string | null;
  techniques?: string[];
  anchorBlockIds?: string[];
  kbScope?: "global" | "project";
}

export interface SciReportEquation {
  label?: string;
  /**
   * How many later messages the report had when the number that the display gave the equation
   * became its label. Before that, its place counted.
   */
  numberedAt?: number;
  latex: string;
  note?: string;
  sourceBlockId?: string;
}

export interface SciReportTable {
  title: string;
  headers: string[];
  rows: string[][];
}

export interface SciReportFigure {
  figureId: string;
  title: string;
  caption?: string;
  runId?: string;
  plotSpec?: SciPlotSpec;
  /** The plot did not fit into the answer of the Host; sciReportFigure brings it. */
  plotOmitted?: boolean;
  staticImagePath?: string;
}

export interface SciReportHydratedRun {
  runId: string;
  title: string;
  operation: string;
  status: string;
  code?: string;
  stdout?: string;
  stderr?: string;
  /** Why the run failed. */
  error?: string;
  scientificStatus?: string;
  imageArtifacts?: string[];
  plotSpecs?: SciPlotSpec[];
  /** Titles of plots without data that can be drawn. */
  emptyPlots?: string[];
}

export interface SciReportReviewDiff {
  label?: string;
  originalLatex: string;
  correctedLatex: string;
  note: string;
  sourceBlockId?: string;
}

export interface SciReportStep {
  stepId: string;
  title: string;
  originKind: SciSolveOriginKind;
  derivationStatus: SciSolveDerivationStatus;
  /** Whether the run added the step at its end, for an answer that was given only in the chat. */
  isChatAnswer?: boolean;
  inputPremise?: string;
  methodChoiceReason: string;
  derivationMarkdown: string;
  equations: SciReportEquation[];
  newAssumptions?: string;
  checksPerformed?: string;
  sourceBlockIds?: string[];
  runIds?: string[];
  hydratedRuns?: SciReportHydratedRun[];
  figures?: SciReportFigure[];
  tables?: SciReportTable[];
  /** Optional diff block used only when mode === "review" or auditing an existing draft. */
  reviewDiff?: SciReportReviewDiff;
}

export interface SciReportIndependentCheck {
  kind: string;
  status: "pass" | "warning" | "fail" | "not_run";
  detail: string;
  runId?: string;
  /** The status of that run; "missing" if its archive cannot be read. */
  runStatus?: string;
}

export interface SciReportCandidateMethodCard {
  mathematicalForm: string;
  coreObstacle: string;
  transformationEffect: string;
  validityRegime: string;
  contextDomains?: string[];
  mathBranches?: string[];
  techniques?: string[];
  anchorBlockIds?: string[];
}

export interface SciReportFollowUp {
  question: string;
  /** What the model answered in the chat, unless it put the answer into the report. */
  answer?: string;
  /** Whether that answer is about a report that its run has left as it was, so only the chat shows it. */
  inChat?: true;
  /** Whether the report got a whole answer for it, which also takes in the answers before it. */
  finalized?: true;
  /**
   * When its run took up the report and what the report was then, for a branch of the
   * conversation that leaves the message out. Earlier versions did not record this.
   */
  startedAt?: string;
  before?: Pick<
    SciSolveReport,
    "mode" | "title" | "status" | "goal" | "summary"
  >;
  /**
   * The steps that its run has written, with what they were before if they are older. One that it
   * has removed stood after the step "after", or first.
   */
  steps?: Array<{
    stepId: string;
    before?: SciReportStep;
    removed?: true;
    after?: string;
  }>;
}

export interface SciSolveReport {
  schemaVersion: 1;
  reportId: string;
  sessionId: string;
  projectId: string;
  runId?: string;
  mode: SciSolveReportMode;
  title: string;
  status: SciSolveReportStatus;
  /** The status that a later message found, which holds again if its run writes nothing. */
  statusBeforeRun?: SciSolveReportStatus;
  /** Computations of steps that were taken out; they are not put into another step. */
  removedRunIds?: string[];
  createdAt: string;
  updatedAt: string;

  /** Mirrors MATHSKILL templates/research-goal.md */
  goal: {
    question: string;
    /** The message that opened the report; the model can word the question anew. Not in old reports. */
    openedBy?: string;
    targetExpression?: string;
    knownConditions: string[];
    conventions: SciReportConvention[];
    assumptionsAndScope: string[];
  };

  /** Later messages of the conversation that continued the report. */
  followUps?: SciReportFollowUp[];

  /** Automatic Phase 0 three-channel knowledge base routing snapshot */
  knowledgeRoute: {
    status: "idle" | "grounded" | "empty" | "unavailable";
    rawQuery: string;
    abstractQuery: string;
    durationMs?: number;
    note?: string;
    /** Terms of the query that the kernel also searched for in the language of the library. */
    translatedTerms?: Array<{ source: string; target: string }>;
    channelA: SciReportChannelAItem[];
    channelM: SciReportChannelMItem[];
    channelB: SciReportChannelBItem[];
  };

  /** Mirrors MATHSKILL templates/derivation-record.md (step-001, step-002...) */
  steps: SciReportStep[];

  /** Cited source blocks that no library could be asked about. */
  uncheckedBlockIds?: string[];

  /** Mirrors derivation-record.md Result, Independent Checks, Failed Routes & Open Questions */
  summary: {
    finalAnswerBullets: string[];
    finalFormulaLatex?: string;
    independentChecks: SciReportIndependentCheck[];
    failedRoutes: string[];
    openQuestions: string[];
    candidateMethodCard?: SciReportCandidateMethodCard;
    promotedCardId?: string;
  };

  exportedHtmlPath?: string;
  exportedPdfPath?: string;
}

export interface SciSolveReportListItem {
  reportId: string;
  sessionId: string;
  projectId: string;
  title: string;
  mode: SciSolveReportMode;
  status: SciSolveReportStatus;
  stepCount: number;
  figureCount: number;
  kbHits: number;
  createdAt: string;
  updatedAt: string;
  exportedHtmlPath?: string;
  exportedPdfPath?: string;
}

export interface SciSolveReportExportResult {
  ok: boolean;
  reportId: string;
  format: "html" | "pdf";
  absolutePath: string;
  relativePath: string;
  bytes: number;
}
