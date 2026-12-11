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
  skipped: Array<{
    source: string;
    document_id: string;
    reason: string;
  }>;
  failed: Array<{
    source: string;
    error: string;
  }>;
  ingested_count: number;
  skipped_count: number;
  failed_count: number;
  blocks_added: number;
  cards_created: number;
  embedded_blocks?: number;
  embedded_cards?: number;
  stats?: SciKbStats;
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

export interface SciJobRecord {
  job_id: string;
  kind: "compute" | "plot" | "run_script";
  project_root: string;
  title?: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  started_at: string;
  finished_at?: string;
  elapsed_ms: number;
  result?: Record<string, unknown>;
  error?: string;
}

export interface SciSourceFilePayload {
  relative_path: string;
  kb_scope?: SciKbScope;
  mime_type: string;
  bytes: number;
  base64?: string;
  text?: string;
}
