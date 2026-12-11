import { useCallback, useEffect, useState } from "react";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type {
  SciBatchIngestResult,
  SciBlockRecord,
  SciDoctorReport,
  SciDocumentSummary,
  SciEmbeddingProfile,
  SciFederatedKbStats,
  SciKbQueryScope,
  SciKbScope,
  SciMethodCard,
  SciRadarEntry,
  SciRouteResult,
  SciSourceFilePayload,
} from "../../shared/sci-contracts.js";
import type { DockRequest } from "../RightDock";
import { PdfPageViewer } from "./PdfPageViewer";

type SubTab = "route" | "docs" | "radar" | "cards" | "vector";

export interface LiteraturePanelProps {
  projectId?: string;
  language: Language;
  request: DockRequest;
  subscribe?: (listener: (event: RunEvent) => void) => () => void;
  focusBlockId?: string;
  focusSeq?: number;
  onInsertPrompt?: (text: string) => void;
}

export function LiteraturePanel({
  projectId,
  language,
  request,
  subscribe,
  focusBlockId,
  focusSeq,
  onInsertPrompt,
}: LiteraturePanelProps) {
  const zh = language === "zh-CN";
  const [tab, setTab] = useState<SubTab>("route");
  const [queryScope, setQueryScope] = useState<SciKbQueryScope>("federated");
  const [ingestTargetScope, setIngestTargetScope] =
    useState<SciKbScope>("global");
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string>();

  // Route state
  const [rawQuery, setRawQuery] = useState("");
  const [abstractQuery, setAbstractQuery] = useState("");
  const [contextDomain, setContextDomain] = useState("");
  const [lambdaInspire, setLambdaInspire] = useState(0.35);
  const [mmrDiversity, setMmrDiversity] = useState(0.45);
  const [includeRadar, setIncludeRadar] = useState(true);
  const [routeResult, setRouteResult] = useState<SciRouteResult>();

  // Verbatim anchor viewer (sci_show) & exact PDF page preview
  const [inspectedBlock, setInspectedBlock] = useState<SciBlockRecord>();
  const [pdfPreview, setPdfPreview] = useState<{
    base64: string;
    title: string;
    page: number;
    snippet?: string;
  }>();

  // Corpus / stats / radar / cards / doctor / external authorized roots
  const [kbStats, setKbStats] = useState<SciFederatedKbStats>();
  const [documents, setDocuments] = useState<SciDocumentSummary[]>([]);
  const [radarEntries, setRadarEntries] = useState<SciRadarEntry[]>([]);
  const [cards, setCards] = useState<SciMethodCard[]>([]);
  const [profiles, setProfiles] = useState<SciEmbeddingProfile[]>([]);
  const [doctor, setDoctor] = useState<SciDoctorReport>();
  const [externalRoots, setExternalRoots] = useState<string[]>([]);

  // Forms
  const [ingestSource, setIngestSource] = useState("");
  const [ingestId, setIngestId] = useState("");
  const [ingestRole, setIngestRole] = useState("auto");
  const [radarSource, setRadarSource] = useState("");
  const [statusNotice, setStatusNotice] = useState<string>();

  const effectiveScope: SciKbQueryScope = projectId ? queryScope : "global";

  const scopeBaseParams = useCallback(
    (scopeOverride?: SciKbQueryScope): Record<string, unknown> => ({
      ...(projectId ? { projectId } : {}),
      scope: scopeOverride ?? effectiveScope,
    }),
    [projectId, effectiveScope],
  );

  const loadCorpus = useCallback(async () => {
    setError(undefined);
    const params = scopeBaseParams();
    try {
      const [statsRes, docRes, radRes, cardRes, profRes, docHealth, extRes] =
        await Promise.all([
          request("sciKbStats", projectId ? { projectId } : {}).catch(
            () => undefined,
          ),
          request("sciDocuments", params).catch(() => ({
            documents: [],
          })),
          request("sciRadarList", params).catch(() => ({ entries: [] })),
          request("sciCards", params).catch(() => ({ cards: [] })),
          request("sciProfiles", params).catch(() => ({ profiles: [] })),
          request("sciDoctor", projectId ? { projectId } : {}).catch(
            () => undefined,
          ),
          request("sciExternalRoots", projectId ? { projectId } : {}).catch(
            () => ({
              roots: [],
            }),
          ),
        ]);
      if (
        statsRes &&
        typeof statsRes === "object" &&
        "combined" in statsRes &&
        "global" in statsRes &&
        "project" in statsRes
      ) {
        setKbStats(statsRes as SciFederatedKbStats);
      }
      setDocuments(
        (docRes as { documents?: SciDocumentSummary[] })?.documents ?? [],
      );
      setRadarEntries((radRes as { entries?: SciRadarEntry[] })?.entries ?? []);
      setCards((cardRes as { cards?: SciMethodCard[] })?.cards ?? []);
      setProfiles(
        (profRes as { profiles?: SciEmbeddingProfile[] })?.profiles ?? [],
      );
      if (docHealth) setDoctor(docHealth as SciDoctorReport);
      setExternalRoots((extRes as { roots?: string[] })?.roots ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [projectId, request, scopeBaseParams]);

  useEffect(() => {
    void loadCorpus();
  }, [loadCorpus]);

  const runRoute = async () => {
    if (!rawQuery.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const res = (await request("sciRoute", {
        ...scopeBaseParams(),
        query: rawQuery.trim(),
        ...(abstractQuery.trim()
          ? { abstractQuery: abstractQuery.trim() }
          : {}),
        ...(contextDomain.trim()
          ? { contextDomain: contextDomain.trim() }
          : {}),
        lambdaInspire,
        mmrDiversity,
        includeRadar,
      })) as SciRouteResult;
      setRouteResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const inspectBlock = useCallback(
    async (blockId: string, kbScope?: SciKbScope) => {
      setBusy(true);
      setError(undefined);
      try {
        const block = (await request("sciShow", {
          ...(projectId ? { projectId } : {}),
          blockId,
          ...(kbScope ? { kbScope } : {}),
        })) as SciBlockRecord | undefined;
        if (block && typeof block.block_id === "string") {
          setInspectedBlock(block);
          setPdfPreview(undefined);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [projectId, request],
  );

  useEffect(() => {
    if (!focusBlockId) return;
    setTab("route");
    void inspectBlock(focusBlockId);
  }, [focusBlockId, focusSeq, inspectBlock]);

  useEffect(() => {
    if (!subscribe) return;
    return subscribe((event) => {
      if (event.projectId && projectId && event.projectId !== projectId) return;
      if (
        event.type === "sci.ingest.completed" ||
        event.type === "sci.radar.completed"
      ) {
        void loadCorpus();
      }
    });
  }, [subscribe, projectId, loadCorpus]);

  const openBlockPdfPage = async (block: SciBlockRecord) => {
    setBusy(true);
    setError(undefined);
    try {
      const file = (await request("sciReadSourceFile", {
        ...(projectId ? { projectId } : {}),
        relativePath: block.relative_path,
        ...(block.kb_scope ? { kbScope: block.kb_scope } : {}),
      })) as SciSourceFilePayload;
      if (!file.base64) {
        throw new Error(zh ? "该文件不是可预览 PDF" : "File is not a PDF");
      }
      setPdfPreview({
        base64: file.base64,
        title: block.relative_path,
        page: block.page_index_1based ?? 1,
        snippet: block.text.replace(/\s+/g, " ").slice(0, 140),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runBatchFeed = async (
    sources: string[],
    targetScopeOverride?: SciKbScope,
  ) => {
    const cleaned = sources.map((s) => s.trim()).filter(Boolean);
    if (cleaned.length === 0) return;
    const targetScope: SciKbScope =
      targetScopeOverride ?? (projectId ? ingestTargetScope : "global");
    setBusy(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      const res = (await request("sciBatchIngest", {
        ...(projectId ? { projectId } : {}),
        sources: cleaned,
        scope: targetScope,
        docRole: ingestRole,
        autoExtractCards: true,
        autoEmbed: true,
      })) as SciBatchIngestResult;
      const scopeName =
        targetScope === "global"
          ? zh
            ? "全局知识库"
            : "Global KB"
          : zh
            ? "当前项目库"
            : "Project KB";
      if (res.ingested_count > 0) {
        const skipPart =
          res.skipped_count > 0
            ? zh
              ? `（跳过 ${res.skipped_count} 篇重复）`
              : ` (${res.skipped_count} duplicates skipped)`
            : "";
        const failPart =
          res.failed_count > 0
            ? zh
              ? ` · ${res.failed_count} 篇失败`
              : ` · ${res.failed_count} failed`
            : "";
        setStatusNotice(
          zh
            ? `已喂入${scopeName} ${res.ingested_count} 篇文献${skipPart} · 切分 ${res.blocks_added} 知识块 · 自动提炼 ${res.cards_created} 张四元方法卡${failPart}`
            : `Fed ${res.ingested_count} doc(s) into ${scopeName}${skipPart} · ${res.blocks_added} blocks · ${res.cards_created} 4-tuple MethodCards extracted${failPart}`,
        );
      } else if (res.skipped_count > 0) {
        setStatusNotice(
          zh
            ? `所选 ${res.skipped_count} 篇文献已在${scopeName}中（SHA-256 自动去重）`
            : `All ${res.skipped_count} selected file(s) are already in ${scopeName} (SHA-256 deduplicated)`,
        );
      } else if (res.failed_count > 0) {
        setError(
          res.failed
            .slice(0, 2)
            .map((f) => `${f.source}: ${f.error}`)
            .join(" | "),
        );
      }
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickFilesFeed = async () => {
    const picked = await window.tsunami?.pickLiteratureFiles?.();
    if (!picked || picked.length === 0) return;
    setTab("docs");
    await runBatchFeed(picked);
  };

  const handlePickFolderFeed = async () => {
    const picked =
      (await window.tsunami?.pickLiteratureFolder?.()) ??
      (await window.tsunami?.pickProject?.());
    if (!picked) return;
    setTab("docs");
    await runBatchFeed([picked]);
  };

  const handleDropFiles = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const paths: string[] = [];
    for (const f of files) {
      const resolved =
        window.tsunami?.getPathForFile?.(f) ||
        (f as File & { path?: string }).path ||
        "";
      if (resolved) paths.push(resolved);
    }
    if (paths.length === 0) {
      setError(
        zh
          ? "无法从拖放对象获取本机文件路径，请点击「选择文献文件」按钮导入。"
          : "Could not resolve local file path from drop event; please use the file picker button.",
      );
      return;
    }
    await runBatchFeed(paths);
  };

  const handlePromoteDocToGlobal = async (documentId: string) => {
    if (!projectId) return;
    setBusy(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      const res = (await request("sciPromoteDocToGlobal", {
        projectId,
        documentId,
      })) as { cards_created?: number };
      setStatusNotice(
        zh
          ? `已将「${documentId}」升至全局知识库 · 同步 ${res.cards_created ?? 0} 张方法卡，跨所有项目生效`
          : `Promoted "${documentId}" to Global KB · ${res.cards_created ?? 0} MethodCards synced across all projects`,
      );
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addExternalRoot = async () => {
    const picked = await window.tsunami?.pickProject?.();
    if (!picked) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = [...new Set([...externalRoots, picked])];
      const res = (await request("sciUpdateExternalRoots", {
        ...(projectId ? { projectId } : {}),
        roots: next,
      })) as { roots?: string[] };
      setExternalRoots(res.roots ?? next);
      setRadarSource(picked);
      setStatusNotice(
        zh
          ? `已授权全局外部文献目录：${picked}`
          : `Authorized external literature folder: ${picked}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const removeExternalRoot = async (rootToRemove: string) => {
    setBusy(true);
    try {
      const next = externalRoots.filter((r) => r !== rootToRemove);
      const res = (await request("sciUpdateExternalRoots", {
        ...(projectId ? { projectId } : {}),
        roots: next,
      })) as { roots?: string[] };
      setExternalRoots(res.roots ?? next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIngest = async (
    sourceOverride?: string,
    idOverride?: string,
    scopeOverride?: SciKbScope,
  ) => {
    const src = (sourceOverride ?? ingestSource).trim();
    const docId = (idOverride ?? ingestId).trim();
    if (!src) return;
    const targetScope: SciKbScope =
      scopeOverride ?? (projectId ? ingestTargetScope : "global");
    setBusy(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      const res = (await request("sciIngest", {
        ...(projectId ? { projectId } : {}),
        source: src,
        ...(docId ? { documentId: docId } : {}),
        docRole: ingestRole,
        scope: targetScope,
        allowExternalSource: targetScope === "global",
        autoExtractCards: true,
        autoEmbed: true,
      })) as {
        document_id?: string;
        block_count?: number;
        cards_created?: number;
      };
      setStatusNotice(
        zh
          ? `已入库${targetScope === "global" ? "全局知识库" : "当前项目"}：${res.document_id ?? docId}（${res.block_count ?? 0} 块 · ${res.cards_created ?? 0} 张方法卡）`
          : `Ingested into ${targetScope} KB: ${res.document_id ?? docId} (${res.block_count ?? 0} blocks · ${res.cards_created ?? 0} MethodCards)`,
      );
      setIngestSource("");
      setIngestId("");
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRadarScan = async () => {
    if (!radarSource.trim()) return;
    setBusy(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      const res = (await request("sciRadarScan", {
        ...(projectId ? { projectId } : {}),
        source: radarSource.trim(),
        scope: "global",
      })) as { scanned_files?: number; total_radar_entries?: number };
      setStatusNotice(
        zh
          ? `L0 零拷贝扫描完成：本次 ${res.scanned_files ?? 0} 篇，总计 ${res.total_radar_entries ?? 0} 条`
          : `L0 scan complete: ${res.scanned_files ?? 0} scanned, ${res.total_radar_entries ?? 0} total`,
      );
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCardExtract = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const res = (await request("sciCardExtract", scopeBaseParams())) as {
        cards_created?: number;
      };
      setStatusNotice(
        zh
          ? `已提取四元方法论卡片：${res.cards_created ?? 0} 张`
          : `Extracted ${res.cards_created ?? 0} 4-tuple MethodCards`,
      );
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleMaintenance = async (method: "sciCheck" | "sciRebuild") => {
    setBusy(true);
    setError(undefined);
    try {
      const maintenanceScope: SciKbScope =
        effectiveScope === "project" && projectId ? "project" : "global";
      const res = (await request(method, {
        ...(projectId ? { projectId } : {}),
        scope: maintenanceScope,
      })) as Record<string, unknown>;
      setStatusNotice(JSON.stringify(res));
      await loadCorpus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const activeStats =
    effectiveScope === "global"
      ? kbStats?.global
      : effectiveScope === "project"
        ? kbStats?.project
        : kbStats?.combined;

  const renderScopePill = (scope?: SciKbScope) => {
    if (!scope) return null;
    return (
      <span className={`sci-pill ${scope}`}>
        {scope === "global"
          ? zh
            ? "全局"
            : "Global"
          : zh
            ? "项目"
            : "Project"}
      </span>
    );
  };

  return (
    <div className="sci-panel">
      {/* Global Knowledge Base Growth Banner & Scope Controls */}
      <div className="sci-global-banner">
        <div className="sci-global-banner-head">
          <div className="sci-global-banner-title">
            <strong>
              {zh ? "全局科研知识库" : "Global Scientific Library"}
            </strong>
            <span className="sci-pill global">
              {zh ? "Agent 自动辅助" : "Auto-Assist"}
            </span>
          </div>
          <button
            type="button"
            className="sci-mini-btn primary"
            disabled={busy}
            onClick={() => void handlePickFilesFeed()}
          >
            {zh ? "+ 喂入文献" : "+ Feed Papers"}
          </button>
        </div>

        <div className="sci-kb-kpi-grid" aria-label="Knowledge Base Growth">
          <div className="sci-kb-kpi-cell">
            <span className="sci-kb-kpi-value">
              {activeStats?.documents ?? documents.length}
            </span>
            <span className="sci-kb-kpi-label">
              {zh ? "文献快照" : "Papers"}
            </span>
          </div>
          <div className="sci-kb-kpi-cell">
            <span className="sci-kb-kpi-value">
              {activeStats?.blocks ??
                documents.reduce((acc, d) => acc + (d.block_count || 0), 0)}
            </span>
            <span className="sci-kb-kpi-label">{zh ? "语义块" : "Blocks"}</span>
          </div>
          <div className="sci-kb-kpi-cell">
            <span className="sci-kb-kpi-value">
              {activeStats?.method_cards ?? cards.length}
            </span>
            <span className="sci-kb-kpi-label">
              {zh ? "四元方法卡" : "MethodCards"}
            </span>
          </div>
          <div className="sci-kb-kpi-cell">
            <span className="sci-kb-kpi-value">
              {activeStats?.domains?.length ?? 0}
            </span>
            <span className="sci-kb-kpi-label">
              {zh ? "覆盖领域" : "Domains"}
            </span>
          </div>
        </div>

        {projectId && (
          <div className="sci-scope-bar">
            <div
              className="sci-scope-pills"
              role="group"
              aria-label={zh ? "检索范围" : "Knowledge Scope"}
            >
              {(
                [
                  ["federated", zh ? "全局 + 项目" : "Global + Project"],
                  ["global", zh ? "仅全局库" : "Global only"],
                  ["project", zh ? "仅当前项目" : "Project only"],
                ] as const
              ).map(([sc, label]) => (
                <button
                  key={sc}
                  type="button"
                  className={`sci-scope-pill${queryScope === sc ? " active" : ""}`}
                  onClick={() => setQueryScope(sc)}
                >
                  {label}
                </button>
              ))}
            </div>
            {(kbStats?.project?.documents ?? 0) > 0 && (
              <span className="sci-kb-kpi-label">
                {zh
                  ? `全局 ${kbStats?.global?.documents ?? 0} · 项目 ${kbStats?.project?.documents ?? 0}`
                  : `Global ${kbStats?.global?.documents ?? 0} · Project ${kbStats?.project?.documents ?? 0}`}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="sci-tabs" role="tablist">
        {(
          [
            [
              "route",
              zh ? "路由" : "Route",
              zh ? "三通道路由" : "3-Channel Route",
            ],
            [
              "docs",
              zh ? `文献 (${documents.length})` : `Docs (${documents.length})`,
              zh ? "喂入文献与快照管理" : "Feed & Manage Literature",
            ],
            [
              "radar",
              zh
                ? `雷达 (${radarEntries.length})`
                : `Radar (${radarEntries.length})`,
              zh ? "L0 发现雷达" : "L0 Discovery Radar",
            ],
            [
              "cards",
              zh ? `方法卡 (${cards.length})` : `Cards (${cards.length})`,
              zh ? "四元方法卡片库" : "4-Tuple MethodCards",
            ],
            [
              "vector",
              zh ? "内核" : "Vector",
              zh ? "向量索引与内核" : "Vector & Kernel",
            ],
          ] as const
        ).map(([id, label, tooltip]) => (
          <button
            key={id}
            type="button"
            role="tab"
            title={tooltip}
            aria-selected={tab === id}
            className={`sci-tab${tab === id ? " active" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="sci-notice-banner err" role="alert">
          {error}
        </div>
      )}
      {statusNotice && (
        <div className="sci-notice-banner ok" role="status">
          {statusNotice}
        </div>
      )}

      {inspectedBlock && (
        <div className="sci-verbatim-box">
          <div className="sci-card-head">
            <strong>
              {zh ? "原文不可变锚点核查" : "Verbatim Source Anchor"}:{" "}
              <code className="sci-badge-mono">{inspectedBlock.block_id}</code>
            </strong>
            <div className="sci-row">
              {renderScopePill(inspectedBlock.kb_scope)}
              {inspectedBlock.relative_path.toLowerCase().endsWith(".pdf") && (
                <button
                  type="button"
                  className="sci-mini-btn"
                  disabled={busy}
                  onClick={() => void openBlockPdfPage(inspectedBlock)}
                >
                  {zh
                    ? `跳至 PDF p.${inspectedBlock.page_index_1based ?? 1}`
                    : `Open PDF p.${inspectedBlock.page_index_1based ?? 1}`}
                </button>
              )}
              {onInsertPrompt && (
                <button
                  type="button"
                  className="sci-mini-btn primary"
                  onClick={() =>
                    onInsertPrompt(
                      `请基于已核查来源锚点 block_id="${inspectedBlock.block_id}" (${inspectedBlock.relative_path}${inspectedBlock.page_index_1based ? ` p.${inspectedBlock.page_index_1based}` : inspectedBlock.line_start ? ` L${inspectedBlock.line_start}-${inspectedBlock.line_end}` : ""}) 展开分析与计算。`,
                    )
                  }
                >
                  {zh ? "带入对话" : "Cite in chat"}
                </button>
              )}
              <button
                type="button"
                className="sci-mini-btn"
                onClick={() => setInspectedBlock(undefined)}
              >
                ×
              </button>
            </div>
          </div>
          <div className="sci-card-meta">
            <span>{inspectedBlock.relative_path}</span>
            {inspectedBlock.page_index_1based && (
              <span>p.{inspectedBlock.page_index_1based}</span>
            )}
            {inspectedBlock.line_start && (
              <span>
                L{inspectedBlock.line_start}–{inspectedBlock.line_end}
              </span>
            )}
            <span className="sci-pill">{inspectedBlock.origin_kind}</span>
            <span className="sci-pill warn">
              T: {inspectedBlock.transcription_status}
            </span>
            <span className="sci-pill warn">
              D: {inspectedBlock.derivation_status}
            </span>
          </div>
          <pre className="sci-verbatim-pre">{inspectedBlock.text}</pre>
          {pdfPreview && (
            <PdfPageViewer
              base64={pdfPreview.base64}
              title={pdfPreview.title}
              initialPage={pdfPreview.page}
              highlightSnippet={pdfPreview.snippet}
              language={language}
              onClose={() => setPdfPreview(undefined)}
            />
          )}
        </div>
      )}

      {tab === "route" && (
        <>
          <div className="sci-form-stack">
            <input
              className="sci-input"
              value={rawQuery}
              onChange={(e) => setRawQuery(e.target.value)}
              placeholder={
                zh
                  ? "具体问题查询 (Channel A/M)：如 vortex Bessel nonlinear Compton"
                  : "Concrete query (Channel A & M)…"
              }
              onKeyDown={(e) => e.key === "Enter" && void runRoute()}
            />
            <input
              className="sci-input"
              value={abstractQuery}
              onChange={(e) => setAbstractQuery(e.target.value)}
              placeholder={
                zh
                  ? "去行话结构查询 (Channel B 可选)：如 off-axis Bessel product angular integral"
                  : "De-jargonized mathematical structure query (Channel B, optional)…"
              }
            />
            <input
              className="sci-input"
              value={contextDomain}
              onChange={(e) => setContextDomain(e.target.value)}
              placeholder={
                zh
                  ? "当前物理域过滤（可选，如 QED / 流体力学）"
                  : "Context domain filter (optional, e.g. QED)"
              }
            />
            <details className="sci-route-weights">
              <summary>
                <span>
                  {zh ? "高级检索权重" : "Retrieval weights"} · λ=
                  {lambdaInspire.toFixed(2)} · MMR={mmrDiversity.toFixed(2)}
                </span>
              </summary>
              <div className="sci-route-weights-grid">
                <label className="sci-weight-slider">
                  <span>λ ({lambdaInspire.toFixed(2)})</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={lambdaInspire}
                    onChange={(e) => setLambdaInspire(Number(e.target.value))}
                  />
                </label>
                <label className="sci-weight-slider">
                  <span>MMR ({mmrDiversity.toFixed(2)})</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={mmrDiversity}
                    onChange={(e) => setMmrDiversity(Number(e.target.value))}
                  />
                </label>
              </div>
            </details>
            <div className="sci-row sci-row-between">
              <label
                style={{
                  fontSize: 11.5,
                  display: "flex",
                  gap: 5,
                  alignItems: "center",
                  color: "var(--muted)",
                }}
              >
                <input
                  type="checkbox"
                  checked={includeRadar}
                  onChange={(e) => setIncludeRadar(e.target.checked)}
                />
                {zh ? "包含 L0 发现雷达" : "Include L0 radar"}
              </label>
              <button
                type="button"
                className="sci-mini-btn primary"
                disabled={busy || !rawQuery.trim()}
                onClick={() => void runRoute()}
              >
                {busy
                  ? zh
                    ? "路由中…"
                    : "Routing…"
                  : zh
                    ? "执行三通道路由"
                    : "Run 3-Channel Route"}
              </button>
            </div>
          </div>

          {routeResult && (
            <>
              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 A · 精确出处 (${(routeResult.channels?.channel_a_relevance ?? []).length})`
                      : `Channel A · Direct Sources (${(routeResult.channels?.channel_a_relevance ?? []).length})`}
                  </span>
                </div>
                {(routeResult.channels?.channel_a_relevance ?? []).map(
                  (hit) => (
                    <div
                      key={`${hit.kb_scope ?? "kb"}-${hit.block_id}`}
                      className="sci-card"
                    >
                      <div className="sci-card-head">
                        <strong>{hit.title ?? hit.document_id}</strong>
                        <div className="sci-row">
                          {renderScopePill(hit.kb_scope)}
                          <button
                            type="button"
                            className="sci-mini-btn"
                            onClick={() =>
                              void inspectBlock(hit.block_id, hit.kb_scope)
                            }
                          >
                            {zh ? "回查原文" : "Inspect"}
                          </button>
                        </div>
                      </div>
                      <div className="sci-card-meta">
                        <code className="sci-badge-mono">
                          {hit.block_id.slice(0, 12)}
                        </code>
                        {hit.page_index_1based && (
                          <span>p.{hit.page_index_1based}</span>
                        )}
                        {hit.line_start && <span>L{hit.line_start}</span>}
                        {hit.rrf_score !== undefined && (
                          <span>RRF {hit.rrf_score.toFixed(4)}</span>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: 11.5 }}>
                        {hit.text.slice(0, 220)}
                        {hit.text.length > 220 ? "…" : ""}
                      </p>
                    </div>
                  ),
                )}
              </div>

              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 M · 综述判据与度规约定 (${(routeResult.channels?.channel_m_framework ?? []).length})`
                      : `Channel M · Framework & Conventions (${(routeResult.channels?.channel_m_framework ?? []).length})`}
                  </span>
                </div>
                {(routeResult.channels?.channel_m_framework ?? []).map(
                  (card) => (
                    <div
                      key={`${card.kb_scope ?? "kb"}-${card.card_id}`}
                      className="sci-card"
                    >
                      <div className="sci-card-head">
                        <strong>
                          {card.section_title ?? card.title ?? card.card_id}
                        </strong>
                        <div className="sci-row">
                          {renderScopePill(card.kb_scope)}
                          <span className="sci-pill">
                            {card.doc_role ?? "review"}
                          </span>
                        </div>
                      </div>
                      {card.validity_regime && (
                        <div style={{ fontSize: 11.5 }}>
                          {card.validity_regime}
                        </div>
                      )}
                      {card.conventions && (
                        <code className="sci-badge-mono">
                          {JSON.stringify(card.conventions).slice(0, 140)}
                        </code>
                      )}
                      {card.anchor_block_ids?.[0] && (
                        <button
                          type="button"
                          className="sci-mini-btn"
                          onClick={() =>
                            void inspectBlock(
                              card.anchor_block_ids![0]!,
                              card.kb_scope,
                            )
                          }
                        >
                          {zh ? "回查原文锚点" : "Inspect anchor"}
                        </button>
                      )}
                    </div>
                  ),
                )}
              </div>

              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 B · 跨界方法启发 (${(routeResult.channels?.channel_b_inspiration ?? []).length})`
                      : `Channel B · Cross-Domain Inspiration (${(routeResult.channels?.channel_b_inspiration ?? []).length})`}
                  </span>
                </div>
                {(routeResult.channels?.channel_b_inspiration ?? []).map(
                  (card) => (
                    <div
                      key={`${card.kb_scope ?? "kb"}-${card.card_id}`}
                      className="sci-card"
                    >
                      <div className="sci-card-head">
                        <strong>
                          {card.section_title ?? card.title ?? card.card_id}
                        </strong>
                        <div className="sci-row">
                          {renderScopePill(card.kb_scope)}
                          {card.contrastive_score !== undefined && (
                            <span className="sci-pill ok">
                              Δ={card.contrastive_score.toFixed(3)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="sci-card-meta">
                        {(card.techniques ?? []).map((t) => (
                          <span key={t} className="sci-pill">
                            {t}
                          </span>
                        ))}
                        {card._source_tier === "radar_l0" && (
                          <span className="sci-pill warn">
                            L0 radar (不可直接引用)
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11.5 }}>
                        <strong>{zh ? "卡点：" : "Obstacle: "}</strong>
                        {card.core_obstacle}
                      </div>
                      <div style={{ fontSize: 11.5 }}>
                        <strong>{zh ? "化简效果：" : "Effect: "}</strong>
                        {card.transformation_effect}
                      </div>
                      {card.anchor_block_ids?.[0] ? (
                        <button
                          type="button"
                          className="sci-mini-btn"
                          onClick={() =>
                            void inspectBlock(
                              card.anchor_block_ids![0]!,
                              card.kb_scope,
                            )
                          }
                        >
                          {zh ? "回查原文锚点" : "Inspect source block"}
                        </button>
                      ) : card.relative_source_path &&
                        !card.relative_source_path.startsWith("ext:") ? (
                        <button
                          type="button"
                          className="sci-mini-btn primary"
                          onClick={() =>
                            void handleIngest(
                              card.relative_source_path,
                              undefined,
                              "global",
                            )
                          }
                        >
                          {zh ? "晋升入全局库" : "Promote to Global KB"}
                        </button>
                      ) : null}
                    </div>
                  ),
                )}
              </div>
            </>
          )}
        </>
      )}

      {tab === "docs" && (
        <>
          <div
            className={`sci-dropzone${dragOver ? " is-dragover" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => void handleDropFiles(e)}
          >
            <div className="sci-dropzone-head">
              <strong>
                {zh
                  ? "投喂文献至知识库（拖放 PDF / TeX / Markdown 到此处）"
                  : "Feed Literature (Drop PDF / TeX / Markdown files here)"}
              </strong>
              {projectId && (
                <select
                  className="sci-select"
                  style={{ width: "auto", padding: "3px 6px", fontSize: 11 }}
                  value={ingestTargetScope}
                  onChange={(e) =>
                    setIngestTargetScope(
                      e.target.value === "project" ? "project" : "global",
                    )
                  }
                  aria-label={zh ? "入库目标" : "Ingestion target"}
                >
                  <option value="global">
                    {zh ? "目标：全局知识库（推荐）" : "Target: Global KB"}
                  </option>
                  <option value="project">
                    {zh ? "目标：仅当前项目" : "Target: Project only"}
                  </option>
                </select>
              )}
            </div>
            <p className="sci-dropzone-hint">
              {zh
                ? "自动 SHA-256 去重 · 切分原文锚点块 · 提取四元方法卡 · 更新 LanceDB 索引。文献越丰富，全项目 Agent 自动检索与跨界推导越精准。"
                : "Auto SHA-256 dedup · verbatim anchor chunking · automatic 4-tuple MethodCard extraction · LanceDB indexing. Every paper strengthens auto-grounding across all projects."}
            </p>
            <div className="sci-row">
              <button
                type="button"
                className="sci-mini-btn primary"
                disabled={busy}
                onClick={() => void handlePickFilesFeed()}
              >
                {busy
                  ? zh
                    ? "正在解析入库…"
                    : "Ingesting…"
                  : zh
                    ? "选择文献文件（支持多选）"
                    : "Select Papers (Multi)"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void handlePickFolderFeed()}
              >
                {zh ? "批量导入文件夹" : "Import Folder"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void handleCardExtract()}
              >
                {zh ? "重提方法卡" : "Re-extract Cards"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void loadCorpus()}
              >
                {zh ? "刷新" : "Refresh"}
              </button>
            </div>
          </div>

          <details className="sci-manual-ingest-details">
            <summary>
              {zh
                ? "手动指定路径或自定义 document_id（高级）"
                : "Manual path or custom document_id (Advanced)"}
            </summary>
            <div className="sci-form-stack">
              <input
                className="sci-input"
                value={ingestSource}
                onChange={(e) => setIngestSource(e.target.value)}
                placeholder={
                  zh
                    ? "本地绝对路径或项目相对路径（PDF/TeX/MD 文件或目录）"
                    : "Local file/folder path or project-relative path…"
                }
              />
              <div className="sci-row">
                <input
                  className="sci-input"
                  style={{ flex: 1 }}
                  value={ingestId}
                  onChange={(e) => setIngestId(e.target.value)}
                  placeholder={
                    zh
                      ? "document_id（可选自动生成）"
                      : "document_id (optional)"
                  }
                />
                <select
                  className="sci-select"
                  style={{ width: 110 }}
                  value={ingestRole}
                  onChange={(e) => setIngestRole(e.target.value)}
                >
                  <option value="auto">auto</option>
                  <option value="paper">paper</option>
                  <option value="review">review</option>
                  <option value="textbook">textbook</option>
                  <option value="derivation_note">derivation_note</option>
                </select>
                <button
                  type="button"
                  className="sci-mini-btn primary"
                  disabled={busy || !ingestSource.trim()}
                  onClick={() => void handleIngest()}
                >
                  {zh ? "入库 L1" : "Ingest L1"}
                </button>
              </div>
            </div>
          </details>

          {documents.length === 0 ? (
            <p className="dock-artifact-hint">
              {zh
                ? "知识库尚未录入文献。点击上方「选择文献文件」或直接拖入论文 PDF / TeX / Markdown 即可开始累积。"
                : "No literature ingested yet. Drop PDF / TeX / Markdown files above or use Select Papers to start building your Global KB."}
            </p>
          ) : (
            documents.map((doc) => (
              <div
                key={`${doc.kb_scope ?? "kb"}-${doc.document_id}`}
                className="sci-card"
              >
                <div className="sci-card-head">
                  <strong className="sci-card-title">{doc.title}</strong>
                  <div className="sci-row">
                    {renderScopePill(doc.kb_scope)}
                    <span className="sci-pill">
                      {doc.doc_role ?? doc.origin_kind}
                    </span>
                    {doc.kb_scope === "project" && !doc.synced_to_global && (
                      <button
                        type="button"
                        className="sci-mini-btn primary"
                        disabled={busy}
                        onClick={() =>
                          void handlePromoteDocToGlobal(doc.document_id)
                        }
                      >
                        {zh ? "升至全局" : "Promote Global"}
                      </button>
                    )}
                  </div>
                </div>
                <div className="sci-card-meta">
                  <code className="sci-badge-mono">{doc.document_id}</code>
                  <span>
                    {doc.block_count} {zh ? "片段" : "blocks"}
                  </span>
                  {doc.version_label && <span>{doc.version_label}</span>}
                </div>
              </div>
            ))
          )}
        </>
      )}

      {tab === "radar" && (
        <>
          <div className="sci-card">
            <div className="sci-card-head">
              <strong>
                {zh
                  ? "已授权外部文献目录（全局共享 · 雷达扫描 / 一键批量喂入）"
                  : "Authorized External Literature Folders (Global)"}
              </strong>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void addExternalRoot()}
              >
                {zh ? "+ 授权目录" : "+ Authorize folder"}
              </button>
            </div>
            {externalRoots.length === 0 ? (
              <span className="dock-artifact-hint">
                {zh
                  ? "可授权本机 Zotero / 论文库目录，支持零拷贝 L0 雷达扫描或一键批量喂入全局知识库。"
                  : "Authorize a local Zotero/papers folder for zero-copy L0 radar scanning or one-click batch feeding into the Global KB."}
              </span>
            ) : (
              externalRoots.map((rootPath) => (
                <div key={rootPath} className="sci-row">
                  <code className="sci-badge-mono" style={{ flex: 1 }}>
                    {rootPath}
                  </code>
                  <button
                    type="button"
                    className="sci-mini-btn primary"
                    disabled={busy}
                    onClick={() => void runBatchFeed([rootPath], "global")}
                  >
                    {zh ? "批量喂入全局" : "Feed to Global"}
                  </button>
                  <button
                    type="button"
                    className="sci-mini-btn"
                    disabled={busy}
                    onClick={() => {
                      setRadarSource(rootPath);
                      void request("sciRadarScan", {
                        ...(projectId ? { projectId } : {}),
                        source: rootPath,
                        batchId: "external",
                        scope: "global",
                      })
                        .then(() => loadCorpus())
                        .catch((err) =>
                          setError(
                            err instanceof Error ? err.message : String(err),
                          ),
                        );
                    }}
                  >
                    {zh ? "L0 扫描" : "Scan L0"}
                  </button>
                  <button
                    type="button"
                    className="sci-mini-btn"
                    disabled={busy}
                    onClick={() => void removeExternalRoot(rootPath)}
                  >
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="sci-row">
            <input
              className="sci-input"
              style={{ flex: 1 }}
              value={radarSource}
              onChange={(e) => setRadarSource(e.target.value)}
              placeholder={
                zh
                  ? "未筛选文献目录路径（零拷贝只读扫描）"
                  : "Uncurated papers folder path (zero-copy scan)…"
              }
            />
            <button
              type="button"
              className="sci-mini-btn primary"
              disabled={busy || !radarSource.trim()}
              onClick={() => void handleRadarScan()}
            >
              {zh ? "L0 扫描" : "Scan L0"}
            </button>
          </div>
          {radarEntries.map((entry) => (
            <div
              key={`${entry.kb_scope ?? "kb"}-${entry.radar_id}`}
              className="sci-card"
            >
              <div className="sci-card-head">
                <strong>{entry.title}</strong>
                <div className="sci-row">
                  {renderScopePill(entry.kb_scope)}
                  <span className="sci-pill warn">{entry.parse_quality}</span>
                </div>
              </div>
              <div className="sci-card-meta">
                <span>{entry.relative_source_path}</span>
                <span>{entry.doc_role}</span>
                {entry.page_count ? <span>{entry.page_count} pp</span> : null}
              </div>
              {!entry.relative_source_path.startsWith("ext:") && (
                <button
                  type="button"
                  className="sci-mini-btn"
                  disabled={busy}
                  onClick={() =>
                    void handleIngest(
                      entry.relative_source_path,
                      undefined,
                      "global",
                    )
                  }
                >
                  {zh ? "晋升至全局 L1 快照" : "Promote to Global L1"}
                </button>
              )}
            </div>
          ))}
        </>
      )}

      {tab === "cards" && (
        <>
          <div className="sci-row sci-row-between">
            <span className="sci-kb-kpi-label">
              {zh
                ? "四元方法卡由入库文献自动提炼 + 解题后沉淀，支撑跨领域灵感路由"
                : "4-tuple MethodCards auto-extracted on ingest & distilled from solved problems"}
            </span>
            <button
              type="button"
              className="sci-mini-btn primary"
              disabled={busy}
              onClick={() => void handleCardExtract()}
            >
              {zh ? "重新提取卡片" : "Extract Section Cards"}
            </button>
          </div>
          {cards.map((card) => (
            <div
              key={`${card.kb_scope ?? "kb"}-${card.card_id}`}
              className="sci-card"
            >
              <div className="sci-card-head">
                <strong>{card.section_title ?? card.card_id}</strong>
                <div className="sci-row">
                  {renderScopePill(card.kb_scope)}
                  <span className="sci-pill">{card.origin_kind ?? "card"}</span>
                </div>
              </div>
              <div style={{ fontSize: 11.5 }}>
                <strong>Form:</strong> {card.mathematical_form}
              </div>
              <div style={{ fontSize: 11.5 }}>
                <strong>Obstacle:</strong> {card.core_obstacle}
              </div>
              <div style={{ fontSize: 11.5 }}>
                <strong>Effect:</strong> {card.transformation_effect}
              </div>
              {card.anchor_block_ids?.[0] && (
                <button
                  type="button"
                  className="sci-mini-btn"
                  onClick={() =>
                    void inspectBlock(card.anchor_block_ids![0]!, card.kb_scope)
                  }
                >
                  {zh ? "查看锚点原文" : "Inspect Anchor"}
                </button>
              )}
            </div>
          ))}
        </>
      )}

      {tab === "vector" && (
        <>
          <div className="sci-card">
            <div className="sci-card-head">
              <strong>
                {zh
                  ? "内置科学计算与全局向量内核状态"
                  : "Built-in Sci & Global Vector Kernel"}
              </strong>
              <span
                className={`sci-pill ${doctor?.sidecarReady ? "ok" : "err"}`}
              >
                {doctor?.sidecarReady ? "Sidecar Ready" : "Offline"}
              </span>
            </div>
            {doctor?.global_kb_root && (
              <div className="sci-card-meta">
                <span>{zh ? "全局库路径：" : "Global KB:"}</span>
                <code className="sci-badge-mono">{doctor.global_kb_root}</code>
              </div>
            )}
            {doctor?.pythonExecutable && (
              <div className="sci-card-meta">
                <span>Python ({doctor.pythonSource}):</span>
                <code className="sci-badge-mono">
                  {doctor.pythonExecutable}
                </code>
              </div>
            )}
            {doctor?.versions && (
              <div className="sci-card-meta">
                {Object.entries(doctor.versions).map(([k, v]) => (
                  <span key={k} className="sci-pill">
                    {k} {v}
                  </span>
                ))}
              </div>
            )}
            <div className="sci-row" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void handleMaintenance("sciCheck")}
              >
                {zh ? "深层完整性校验" : "Deep Integrity Check"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                disabled={busy}
                onClick={() => void handleMaintenance("sciRebuild")}
              >
                {zh ? "重建 LanceDB 索引" : "Rebuild LanceDB Index"}
              </button>
            </div>
          </div>

          <div className="sci-channel-title">
            <span>
              {zh
                ? `向量配置 Profiles (${profiles.length})`
                : `Embedding Profiles (${profiles.length})`}
            </span>
          </div>
          {profiles.length === 0 ? (
            <p className="dock-artifact-hint">
              {zh
                ? "当前未配置语义模型，默认启用 LanceDB Tantivy BM25 + 结构词法三通道路由（纯离线零下载）。支持添加 local_onnx / Ollama / local_sentence_transformers 配置。"
                : "No embedding profile configured. Running offline BM25 + structural routing. Add local_onnx, Ollama, or local_sentence_transformers profiles as needed."}
            </p>
          ) : (
            profiles.map((p) => (
              <div
                key={`${p.kb_scope ?? "kb"}-${p.profile_id}`}
                className="sci-card"
              >
                <div className="sci-card-head">
                  <strong>{p.profile_id}</strong>
                  <div className="sci-row">
                    {renderScopePill(p.kb_scope)}
                    <span className="sci-pill">{p.provider}</span>
                  </div>
                </div>
                <div className="sci-card-meta">
                  <span>{p.model}</span>
                  <span>dim={p.dimension}</span>
                  <span>metric={p.metric}</span>
                </div>
                <button
                  type="button"
                  className="sci-mini-btn primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const res = await request("sciEmbed", {
                        ...(projectId ? { projectId } : {}),
                        scope: p.kb_scope ?? "global",
                        profileId: p.profile_id,
                        target: "all",
                      });
                      setStatusNotice(JSON.stringify(res));
                      await loadCorpus();
                    } catch (err) {
                      setError(
                        err instanceof Error ? err.message : String(err),
                      );
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {zh ? "编码全部块/卡片/雷达" : "Embed Blocks/Cards/Radar"}
                </button>
              </div>
            ))
          )}
        </>
      )}
    </div>
  );
}
