/**
 * Shared scientific computing contracts for TSUNAMI Sci.
 * Kept in a dedicated module so core TSUNAMI contracts stay cleanly mergeable.
 */

export type SciPlotChartType =
  | "line"
  | "scatter"
  | "heatmap"
  | "bar"
  | "error_band";

export interface SciPlotSeries {
  name: string;
  type?: SciPlotChartType;
  /** Paired [x, y] points, or [x, y, value] for heatmap, or [x, y, low, high] for error bands. */
  data: Array<Array<number | string | null>>;
  /** Optional error bars per point: [x, low, high]. */
  errorBars?: Array<[number, number, number]>;
  /** Optional shaded confidence envelope: [x, lower, upper]. */
  confidenceBand?: Array<[number, number, number]>;
  unit?: string;
  color?: string;
  smooth?: boolean;
  showSymbol?: boolean;
  lineStyle?: "solid" | "dashed" | "dotted";
}

export interface SciPlotAxis {
  label?: string;
  unit?: string;
  scale?: "value" | "log" | "category";
  min?: number;
  max?: number;
}

export interface SciPlotSpec {
  title: string;
  subtitle?: string;
  chartType?: SciPlotChartType;
  xAxis?: SciPlotAxis;
  yAxis?: SciPlotAxis;
  series: SciPlotSeries[];
  caption?: string;
  metadata?: {
    runId?: string;
    operation?: string;
    formulaLatex?: string;
    sourceBlocks?: string[];
  };
}

export type SciKbScope = "global" | "project";
export type SciKbQueryScope = "federated" | "global" | "project";

/** One file of a library that cannot be used; the library works without it. */
export interface SciLibraryFault {
  /** The paper the file belongs to, if it belongs to one. */
  document_id?: string;
  /** The text block that a damaged review is about, if it still tells. */
  block_id?: string;
  /** The file, relative to the folder of the library. */
  file: string;
  problem: string;
  message: string;
  advice: string;
  /** The system does not let it be opened, so it need not be damaged and a rebuild leaves it as it is. */
  unreadable?: boolean;
  /** How many method cards or radar entries the file has lost. */
  missing?: number;
  /** Why a rebuild could not repair it. */
  not_repaired?: string;
  kb_scope?: SciKbScope;
}

export interface SciKbStats {
  documents: number;
  blocks: number;
  method_cards: number;
  heuristic_cards: number;
  distilled_cards: number;
  radar_entries: number;
  domains: string[];
  math_branches: string[];
  techniques_count: number;
  profiles: string[];
  embedded_blocks: number;
  /** Papers that are out of use because a file of theirs is damaged; the first of them. */
  set_aside?: SciLibraryFault[];
  set_aside_count?: number;
  /** Other files that are left out as a whole or in part; the first of them. */
  problems?: SciLibraryFault[];
  problems_count?: number;
  /** What is wrong with the index, if it cannot be searched; the counts are those of the files. */
  index_damage?: string | null;
}

export interface SciFederatedKbStats {
  combined: SciKbStats;
  global: SciKbStats;
  project: SciKbStats;
  global_kb_root?: string | null;
}

export interface SciBatchIngestResult {
  kb_scope: SciKbScope;
  ingested: Array<{
    document_id: string;
    title: string;
    block_count: number;
    cards_created: number;
    source: string;
  }>;
  /** Files the library held before this import. */
  skipped: Array<{
    source: string;
    document_id: string;
    reason: string;
  }>;
  /** Files with the same content as another file of this import, which alone was imported. */
  duplicates?: Array<{
    source: string;
    document_id: string;
    duplicate_of: string;
  }>;
  failed: Array<{
    source: string;
    error: string;
  }>;
  /** What the imported folders hold besides, by extension; "symlink" stands for links. */
  left_out?: Array<{ kind: string; count: number }>;
  ingested_count: number;
  skipped_count: number;
  duplicate_count?: number;
  failed_count: number;
  left_out_count?: number;
  blocks_added: number;
  cards_created: number;
  /** True when the import was stopped early; what it had finished is in the library. */
  cancelled?: boolean;
  embedded_blocks?: number;
  embedded_cards?: number;
  /** Why the embeddings of the imported papers are missing. */
  embedding_error?: string;
  stats?: SciKbStats;
}

/** The part of a long list to return, and the words its items must contain. */
export interface SciListPage {
  limit?: number;
  offset?: number;
  query?: string;
}

export interface SciDocumentPage {
  documents: SciDocumentSummary[];
  /** How many documents match, on this page or not. */
  total: number;
}

export interface SciCardPage {
  cards: SciMethodCard[];
  total: number;
}

export interface SciRadarPage {
  entries: SciRadarEntry[];
  total: number;
}

export interface SciDocumentSummary {
  document_id: string;
  work_id: string;
  title: string;
  version_label?: string | null;
  origin_kind: "literature" | "user_derivation" | "ai_draft";
  doc_role?: string;
  block_count: number;
  registered_at: string;
  kb_scope?: SciKbScope;
  synced_to_global?: boolean;
  files?: Array<{
    file_id: string;
    relative_path: string;
    sha256: string;
    bytes: number;
    role: string;
    availability: string;
  }>;
}

export interface SciBlockRecord {
  block_id: string;
  document_id: string;
  work_id?: string;
  title?: string;
  file_id: string;
  file_sha256: string;
  relative_path: string;
  origin_kind: string;
  text: string;
  page_index_1based?: number | null;
  line_start?: number | null;
  line_end?: number | null;
  tex_label?: string | null;
  transcription_status: string;
  derivation_status: string;
  source_locator_status: string;
  match_type?: string;
  rrf_score?: number;
  bm25_score?: number;
  distance?: number;
  section?: {
    section_id: string;
    section_title: string;
    doc_role: string;
    parse_quality: string;
  } | null;
  conventions?: Record<string, unknown> | null;
  review_events?: SciReviewEvent[];
  /** Files of reviews that may be about the block but cannot be read. */
  unreadable_reviews?: string[];
  kb_scope?: SciKbScope;
}

export interface SciMethodCard {
  card_id: string;
  document_id?: string | null;
  work_id?: string | null;
  section_id?: string | null;
  section_title?: string;
  title?: string;
  doc_role?: string;
  origin_kind?: string;
  is_citation_evidence?: boolean;
  mathematical_form: string;
  core_obstacle: string;
  transformation_effect: string;
  validity_regime?: string | null;
  context_domains?: string[];
  math_branches?: string[];
  techniques?: string[];
  anchor_block_ids?: string[];
  channel?: "A" | "M" | "B";
  framework_score?: number;
  contrastive_score?: number;
  sim_method?: number;
  sim_surface?: number;
  conventions?: Record<string, unknown> | null;
  _source_tier?: "ingested_card" | "radar_l0";
  relative_source_path?: string;
  kb_scope?: SciKbScope;
}

export interface SciRadarEntry {
  radar_id: string;
  batch_id: string;
  relative_source_path: string;
  /** The folder that the path is in if this is not the project. */
  source_root?: string | null;
  title: string;
  doc_role: string;
  parse_quality: string;
  ingestion_stage: "radar_only";
  citable_as_evidence: false;
  envelope_excerpt?: string;
  outline_headings?: string[];
  page_count?: number | null;
  bytes?: number;
  sha256?: string;
  techniques?: string[];
  context_domains?: string[];
  kb_scope?: SciKbScope;
}

export interface SciRouteResult {
  query_plan: {
    raw_query: string;
    effective_abstract_query: string;
    active_context_domains: string[];
    lambda_inspire: number;
    mmr_diversity: number;
    slots: { channel_a: number; channel_m: number; channel_b: number };
    kb_scopes_searched?: string[];
    /** Chinese terms of the query and the English names that were searched for as well. */
    translated_terms?: { source: string; target: string }[];
  };
  channels: {
    channel_a_relevance: SciBlockRecord[];
    channel_m_framework: SciMethodCard[];
    channel_b_inspiration: SciMethodCard[];
  };
}

export interface SciRunSummary {
  run_id: string;
  run_path: string;
  started_at: string;
  finished_at?: string;
  operation: string;
  domain?: string;
  status: string;
  scientific_status: string;
  task_id?: string;
  result_latex?: string;
  expression?: string;
  warnings?: string[];
  source_blocks?: string[];
  has_plot?: boolean;
  image_artifacts?: string[];
}

export interface SciRunDetail extends SciRunSummary {
  task: Record<string, unknown>;
  result: Record<string, unknown>;
  evidence: SciBlockRecord[];
  environment: Record<string, unknown>;
}

export interface SciReviewEvent {
  review_id: string;
  block_id: string;
  kind: "transcription" | "derivation";
  status: string;
  reviewer: string;
  reviewer_type: "human" | "ai";
  scope: string;
  evidence: string;
  assumptions?: string[];
  limitations?: string;
  recorded_at: string;
  file_sha256: string;
  declaration_not_proof?: boolean;
}

export interface SciReviewProposal {
  id: string;
  projectId: string;
  blockId: string;
  kind: "transcription" | "derivation";
  proposedStatus: string;
  proposer: string;
  scope: string;
  evidence: string;
  assumptions?: string[];
  limitations?: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  reviewEventId?: string;
}

export interface SciEmbeddingProfile {
  profile_id: string;
  provider:
    | "manual"
    | "local_sentence_transformers"
    | "local_onnx"
    | "openai_compatible";
  model: string;
  revision: string;
  dimension: number;
  dtype: "float32";
  metric: "l2" | "cosine" | "dot";
  normalization: "none" | "l2";
  document_prefix: string;
  query_prefix: string;
  preprocessing_version: string;
  model_path?: string;
  base_url?: string;
  credential_ref?: string;
  device?: "auto" | "cpu" | "cuda" | "mps";
  kb_scope?: SciKbScope;
}

export interface SciDoctorReport {
  status: string;
  pythonExecutable?: string;
  pythonSource?: "custom" | "env" | "bundled" | "dev-venv" | "system";
  sidecarReady?: boolean;
  initialized?: boolean;
  versions?: Record<string, string>;
  schema_version?: number;
  runtime_network_policy?: string;
  embedding_profile?: string | null;
  global_kb_root?: string | null;
  global_kb_stats?: SciKbStats | null;
  /** Why the global library cannot be used, although the kernel itself is in order. */
  global_kb_error?: string | null;
  capabilities?: string[];
  limits?: string[];
  error?: string;
}

export interface AttachmentContentPayload {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentHash: string;
  kind: "text" | "image" | "binary";
  text?: string;
  base64?: string;
  truncated?: boolean;
}

/**
 * Tasks whose duration grows with the library. The Host starts them in the background and
 * answers with their job at once; sciJobStatus reports on it and sciJobCancel stops it.
 */
export type SciLibraryTaskKind =
  | "batch_ingest"
  | "radar_scan"
  | "card_extract"
  | "check"
  | "rebuild"
  | "embed";

export interface SciTaskProgress {
  phase?: "scanning" | "extracting" | "checking" | "embedding" | "indexing";
  /** Files, papers or vectors, depending on the phase; absent while unknown. */
  total?: number;
  done?: number;
  ingested?: number;
  skipped?: number;
  failed?: number;
}

export interface SciJobRecord {
  job_id: string;
  kind: "compute" | "plot" | "run_script" | SciLibraryTaskKind;
  project_root: string;
  title?: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  started_at: string;
  finished_at?: string;
  elapsed_ms: number;
  /** A library task ends at its next safe point after this, and reports what it kept. */
  cancel_requested?: boolean;
  progress?: SciTaskProgress;
  /** Only present when a single finished job is requested, not in lists. */
  result?: Record<string, unknown>;
  error?: string;
}

export interface SciSourceFilePayload {
  relative_path: string;
  kb_scope?: SciKbScope;
  mime_type: string;
  bytes: number;
  /** A part of a PDF or an image; ask for the rest with offset: next_offset. */
  base64?: string;
  next_offset?: number;
  text?: string;
}
