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
  scientificStatus?: string;
  imageArtifacts?: string[];
  plotSpecs?: SciPlotSpec[];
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

export interface SciSolveReport {
  schemaVersion: 1;
  reportId: string;
  sessionId: string;
  projectId: string;
  runId?: string;
  mode: SciSolveReportMode;
  title: string;
  status: SciSolveReportStatus;
  createdAt: string;
  updatedAt: string;

  /** Mirrors MATHSKILL templates/research-goal.md */
  goal: {
    question: string;
    targetExpression?: string;
    knownConditions: string[];
    conventions: SciReportConvention[];
    assumptionsAndScope: string[];
  };

  /** Automatic Phase 0 three-channel knowledge base routing snapshot */
  knowledgeRoute: {
    status: "idle" | "grounded" | "empty" | "unavailable";
    rawQuery: string;
    abstractQuery: string;
    durationMs?: number;
    note?: string;
    channelA: SciReportChannelAItem[];
    channelM: SciReportChannelMItem[];
    channelB: SciReportChannelBItem[];
  };

  /** Mirrors MATHSKILL templates/derivation-record.md (step-001, step-002...) */
  steps: SciReportStep[];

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
  html?: string;
}
