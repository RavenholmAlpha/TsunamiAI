import { useCallback, useEffect, useRef, useState } from "react";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type {
  SciBlockRecord,
  SciCardPage,
  SciDoctorReport,
  SciDocumentPage,
  SciDocumentSummary,
  SciEmbeddingProfile,
  SciFederatedKbStats,
  SciKbQueryScope,
  SciKbScope,
  SciMethodCard,
  SciRadarEntry,
  SciRadarPage,
  SciRouteResult,
} from "../../shared/sci-contracts.js";
import { emptyRouteText } from "../../shared/sci-report-labels.js";
import type { DockRequest } from "../RightDock";
import { useConfirm } from "../ui/index.js";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { LibraryFaults } from "./LibraryFaults";
import { LibraryList } from "./LibraryList";
import { LibraryTaskList } from "./LibraryTaskList";
import { LoadFailure } from "./LoadFailure";
import { type LoadPage, useLoaded, usePagedList } from "./libraryData";
import { useLibraryTasks } from "./libraryTasks";
import { doctorFaults, explainKernelError } from "./libraryTaskText";
import { PdfPageViewer } from "./PdfPageViewer";
import { readSourceFile } from "./sourceFile";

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

const documentKey = (item: SciDocumentSummary) =>
  `${item.kb_scope ?? "kb"}-${item.document_id}`;
const radarKey = (item: SciRadarEntry) =>
  `${item.kb_scope ?? "kb"}-${item.radar_id}`;
const cardKey = (item: SciMethodCard) =>
  `${item.kb_scope ?? "kb"}-${item.card_id}`;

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
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [tab, setTab] = useState<SubTab>("route");
  const [queryScope, setQueryScope] = useState<SciKbQueryScope>("federated");
  const [ingestTargetScope, setIngestTargetScope] =
    useState<SciKbScope>("global");
  const [busy, setBusy] = useState(false);
  const [storing, setStoring] = useState(false);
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

  // Forms
  const [ingestSource, setIngestSource] = useState("");
  const [ingestId, setIngestId] = useState("");
  const [ingestRole, setIngestRole] = useState("auto");
  const [radarSource, setRadarSource] = useState("");
  const [statusNotice, setStatusNotice] = useState<string>();

  const effectiveScope: SciKbQueryScope = projectId ? queryScope : "global";

  const scopeBaseParams = useCallback(
    (): Record<string, unknown> => ({
      ...(projectId ? { projectId } : {}),
      scope: effectiveScope,
    }),
    [projectId, effectiveScope],
  );
  const showFailure = useCallback(
    (reason: unknown) =>
      setError(explainKernelError(describeFailure(reason, language), language)),
    [language],
  );

  // What the library holds. A project folder that is gone is an error only to a
  // request for the project alone: beside the global library it counts as empty.
  const projectOnly = effectiveScope === "project";
  const stats = useLoaded(
    useCallback(
      () =>
        request("sciKbStats", {
          ...(projectId ? { projectId } : {}),
          ...(projectOnly ? { scope: "project" } : {}),
        }) as Promise<SciFederatedKbStats>,
      [projectId, projectOnly, request],
    ),
  );
  const documents = usePagedList(
    useCallback<LoadPage<SciDocumentSummary>>(
      async (page) => {
        const found = (await request("sciDocuments", {
          ...scopeBaseParams(),
          ...page,
        })) as Partial<SciDocumentPage> | undefined;
        const items = Array.isArray(found?.documents) ? found.documents : [];
        const total =
          typeof found?.total === "number" ? found.total : items.length;
        return { items, total };
      },
      [request, scopeBaseParams],
    ),
    documentKey,
    tab === "docs",
  );
  const radarEntries = usePagedList(
    useCallback<LoadPage<SciRadarEntry>>(
      async (page) => {
        const found = (await request("sciRadarList", {
          ...scopeBaseParams(),
          ...page,
        })) as Partial<SciRadarPage> | undefined;
        const items = Array.isArray(found?.entries) ? found.entries : [];
        const total =
          typeof found?.total === "number" ? found.total : items.length;
        return { items, total };
      },
      [request, scopeBaseParams],
    ),
    radarKey,
    tab === "radar",
  );
  const cards = usePagedList(
    useCallback<LoadPage<SciMethodCard>>(
      async (page) => {
        const found = (await request("sciCards", {
          ...scopeBaseParams(),
          ...page,
        })) as Partial<SciCardPage> | undefined;
        const items = Array.isArray(found?.cards) ? found.cards : [];
        const total =
          typeof found?.total === "number" ? found.total : items.length;
        return { items, total };
      },
      [request, scopeBaseParams],
    ),
    cardKey,
    tab === "cards",
  );
  const externalRoots = useLoaded(
    useCallback(async () => {
      const res = (await request(
        "sciExternalRoots",
        projectId ? { projectId } : {},
      )) as { roots?: string[] } | undefined;
      return Array.isArray(res?.roots) ? res.roots : [];
    }, [projectId, request]),
    tab === "radar",
  );
  const profiles = useLoaded(
    useCallback(async () => {
      const res = (await request("sciProfiles", scopeBaseParams())) as
        | { profiles?: SciEmbeddingProfile[] }
        | undefined;
      return Array.isArray(res?.profiles) ? res.profiles : [];
    }, [request, scopeBaseParams]),
    tab === "vector",
  );
  const doctor = useLoaded(
    useCallback(
      () =>
        request(
          "sciDoctor",
          projectId ? { projectId } : {},
        ) as Promise<SciDoctorReport>,
      [projectId, request],
    ),
    tab === "vector",
  );

  const reloadLibrary = () => {
    void stats.reload();
    if (tab === "docs") documents.reload();
    if (tab === "radar") radarEntries.reload();
    if (tab === "cards") cards.reload();
  };
  const latestReload = useRef(reloadLibrary);
  latestReload.current = reloadLibrary;
  const reloadTimer = useRef<number>(undefined);
  // The end of a task is seen by polling and announced by up to two events: reload once.
  const onLibraryChange = useCallback(() => {
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => latestReload.current(), 100);
  }, []);
  useEffect(() => () => window.clearTimeout(reloadTimer.current), []);
  const library = useLibraryTasks(projectId, request, onLibraryChange);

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
      showFailure(err);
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
        showFailure(err);
      } finally {
        setBusy(false);
      }
    },
    [projectId, request, showFailure],
  );

  useEffect(() => {
    if (!focusBlockId) return;
    setTab("route");
    void inspectBlock(focusBlockId);
  }, [focusBlockId, focusSeq, inspectBlock]);

  useEffect(() => {
    if (!subscribe) return;
    // Events of other projects count too: they may have changed the global library.
    return subscribe((event) => {
      if (
        event.type === "sci.task.finished" ||
        event.type === "sci.ingest.completed" ||
        event.type === "sci.radar.completed" ||
        event.type === "sci.document.deleted" ||
        event.type === "sci.card.deleted"
      )
        onLibraryChange();
    });
  }, [subscribe, onLibraryChange]);

  const openBlockPdfPage = async (block: SciBlockRecord) => {
    setBusy(true);
    setError(undefined);
    try {
      const file = await readSourceFile(request, {
        ...(projectId ? { projectId } : {}),
        relativePath: block.relative_path,
        ...(block.kb_scope ? { kbScope: block.kb_scope } : {}),
      });
      if (!file.base64) {
        throw new Error(zh ? "该文件不是可预览 PDF" : "File is not a PDF");
      }
      setPdfPreview({
        base64: file.base64,
        title: block.relative_path,
        page: block.page_index_1based ?? 1,
        snippet: String(block.text ?? "")
          .replace(/\s+/g, " ")
          .slice(0, 140),
      });
    } catch (err) {
      showFailure(err);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteDocument = async (doc: SciDocumentSummary) => {
    const scopeLabel =
      doc.kb_scope === "project"
        ? zh
          ? "当前项目知识库"
          : "the project library"
        : zh
          ? "全局知识库"
          : "the global library";
    const ok = await confirm({
      title: zh ? "删除文献快照？" : "Delete paper from library?",
      description: zh
        ? `将从${scopeLabel}永久删除「${doc.title || doc.document_id}」及其文本块和关联方法卡。此操作不可撤销。`
        : `Permanently delete "${doc.title || doc.document_id}" along with its text blocks and extracted MethodCards from ${scopeLabel}. This cannot be undone.`,
      confirmLabel: zh ? "删除文献" : "Delete",
      cancelLabel: zh ? "取消" : "Cancel",
      danger: true,
    });
    if (!ok) return;
    setStoring(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      await request("sciDeleteDocument", {
        ...(projectId ? { projectId } : {}),
        documentId: doc.document_id,
        ...(doc.kb_scope ? { scope: doc.kb_scope } : {}),
      });
      if (inspectedBlock?.document_id === doc.document_id) {
        setInspectedBlock(undefined);
        setPdfPreview(undefined);
      }
      setStatusNotice(
        zh
          ? `已从${scopeLabel}删除文献「${doc.title || doc.document_id}」`
          : `Deleted "${doc.title || doc.document_id}" from ${scopeLabel}`,
      );
      onLibraryChange();
    } catch (err) {
      showFailure(err);
    } finally {
      setStoring(false);
    }
  };

  const handleDeleteMethodCard = async (card: SciMethodCard) => {
    const scopeLabel =
      card.kb_scope === "project"
        ? zh
          ? "当前项目知识库"
          : "the project library"
        : zh
          ? "全局知识库"
          : "the global library";
    const label = card.section_title ?? card.card_id;
    const ok = await confirm({
      title: zh ? "删除四元方法卡？" : "Delete MethodCard?",
      description: zh
        ? `确定从${scopeLabel}永久删除方法卡「${label}」？`
        : `Permanently delete MethodCard "${label}" from ${scopeLabel}?`,
      confirmLabel: zh ? "删除" : "Delete",
      cancelLabel: zh ? "取消" : "Cancel",
      danger: true,
    });
    if (!ok) return;
    setStoring(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      await request("sciDeleteMethodCard", {
        ...(projectId ? { projectId } : {}),
        cardId: card.card_id,
        ...(card.document_id ? { documentId: card.document_id } : {}),
        ...(card.kb_scope ? { scope: card.kb_scope } : {}),
      });
      setStatusNotice(
        zh ? `已删除方法卡「${label}」` : `Deleted MethodCard "${label}"`,
      );
      onLibraryChange();
    } catch (err) {
      showFailure(err);
    } finally {
      setStoring(false);
    }
  };

  const handleRemoveExternalRoot = async (
    rootPath: string,
    roots: string[],
  ) => {
    const ok = await confirm({
      title: zh ? "取消授权外部文献目录？" : "Remove authorized folder?",
      description: zh
        ? `确定取消授权目录「${rootPath}」？本机文件不会被删除，但之后无法再对该目录执行 L0 雷达扫描或批量导入。`
        : `Remove authorization for "${rootPath}"? Local files will not be deleted, but L0 radar scans and imports from this folder will be disabled.`,
      confirmLabel: zh ? "移除授权" : "Remove",
      cancelLabel: zh ? "取消" : "Cancel",
      danger: true,
    });
    if (!ok) return;
    await saveExternalRoots(roots.filter((root) => root !== rootPath));
  };

  const startImport = (
    sources: string[],
    targetScope: SciKbScope = projectId ? ingestTargetScope : "global",
  ) => {
    setTab("docs");
    void library.start({
      method: "sciBatchIngest",
      params: {
        ...(projectId ? { projectId } : {}),
        sources,
        scope: targetScope,
        docRole: ingestRole,
        autoExtractCards: true,
        autoEmbed: true,
      },
    });
  };

  const handlePickFilesFeed = async () => {
    const picked = await window.tsunami?.pickLiteratureFiles?.();
    if (picked?.length) startImport(picked);
  };

  const handlePickFolderFeed = async () => {
    const picked = await window.tsunami?.pickLiteratureFolder?.();
    if (picked) startImport([picked]);
  };

  const handleDropFiles = (event: React.DragEvent<HTMLDivElement>) => {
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
    startImport(paths);
  };

  const handlePromoteDocToGlobal = async (documentId: string) => {
    if (!projectId) return;
    setStoring(true);
    setError(undefined);
    setStatusNotice(undefined);
    try {
      const res = (await request("sciPromoteDocToGlobal", {
        projectId,
        documentId,
      })) as {
        cards_created?: number;
        already_ingested?: boolean;
        document?: { document_id?: string };
      };
      setStatusNotice(
        res.already_ingested
          ? zh
            ? `全局知识库中已有这篇文献（${res.document?.document_id ?? documentId}），没有重复保存。`
            : `The global library already has this paper (${res.document?.document_id ?? documentId}); nothing was stored again.`
          : zh
            ? `已将「${documentId}」升至全局知识库 · 同步 ${res.cards_created ?? 0} 张方法卡，跨所有项目生效`
            : `Promoted "${documentId}" to Global KB · ${res.cards_created ?? 0} MethodCards synced across all projects`,
      );
      onLibraryChange();
    } catch (err) {
      showFailure(err);
    } finally {
      setStoring(false);
    }
  };

  const saveExternalRoots = async (roots: string[]) => {
    setBusy(true);
    setError(undefined);
    try {
      await request("sciUpdateExternalRoots", {
        ...(projectId ? { projectId } : {}),
        roots,
      });
      await externalRoots.reload();
      return true;
    } catch (err) {
      showFailure(err);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addExternalRoot = async (known: string[]) => {
    const picked = await window.tsunami?.pickProject?.();
    if (!picked) return;
    if (await saveExternalRoots([...new Set([...known, picked])])) {
      setRadarSource(picked);
      setStatusNotice(
        zh
          ? `已授权全局外部文献目录：${picked}`
          : `Authorized external literature folder: ${picked}`,
      );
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
    setStoring(true);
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
        already_ingested?: boolean;
      };
      setStatusNotice(
        res.already_ingested
          ? zh
            ? `${targetScope === "global" ? "全局知识库" : "当前项目的知识库"}中已有这篇文献（${res.document_id}），没有重复入库。`
            : `The ${targetScope} library already has this paper (${res.document_id}); nothing was stored again.`
          : zh
            ? `已入库${targetScope === "global" ? "全局知识库" : "当前项目"}：${res.document_id ?? docId}（${res.block_count ?? 0} 块 · ${res.cards_created ?? 0} 张方法卡）`
            : `Ingested into ${targetScope} KB: ${res.document_id ?? docId} (${res.block_count ?? 0} blocks · ${res.cards_created ?? 0} MethodCards)`,
      );
      setIngestSource("");
      setIngestId("");
      onLibraryChange();
    } catch (err) {
      showFailure(err);
    } finally {
      setStoring(false);
    }
  };

  const startRadarScan = (source: string, batchId?: string) =>
    void library.start({
      method: "sciRadarScan",
      params: {
        ...(projectId ? { projectId } : {}),
        source,
        ...(batchId ? { batchId } : {}),
        scope: "global",
      },
    });

  const startCardExtract = () =>
    void library.start({
      method: "sciCardExtract",
      // Without a scope, the cards of both libraries are extracted.
      params:
        effectiveScope === "federated" ? { projectId } : scopeBaseParams(),
    });

  const startMaintenance = (method: "sciCheck" | "sciRebuild") =>
    void library.start({
      method,
      params: {
        ...(projectId ? { projectId } : {}),
        scope: effectiveScope === "project" ? "project" : "global",
      },
    });

  const {
    global: globalStats,
    project: projectStats,
    combined,
  } = stats.data ?? {};
  const activeStats =
    effectiveScope === "global"
      ? globalStats
      : effectiveScope === "project"
        ? projectStats
        : combined;
  const counted = (label: string, count: number | undefined) =>
    typeof count !== "number" || !Number.isFinite(count)
      ? label
      : `${label} (${count.toLocaleString(language)})`;

  const routeChannels = routeResult?.channels;
  const routeChannelA = Array.isArray(routeChannels?.channel_a_relevance)
    ? routeChannels.channel_a_relevance
    : [];
  const routeChannelM = Array.isArray(routeChannels?.channel_m_framework)
    ? routeChannels.channel_m_framework
    : [];
  const routeChannelB = Array.isArray(routeChannels?.channel_b_inspiration)
    ? routeChannels.channel_b_inspiration
    : [];
  const routeHits =
    routeChannelA.length + routeChannelM.length + routeChannelB.length;
  const activeIngestTarget: SciKbScope = projectId
    ? ingestTargetScope
    : "global";
  const activeDomainsCount = Array.isArray(activeStats?.domains)
    ? activeStats.domains.length
    : undefined;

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
            onClick={() => void handlePickFilesFeed()}
            title={
              activeIngestTarget === "global"
                ? zh
                  ? "选择文献导入全局科研知识库"
                  : "Pick papers to ingest into the Global Library"
                : zh
                  ? "选择文献导入当前项目知识库"
                  : "Pick papers to ingest into the Current Project Library"
            }
          >
            {activeIngestTarget === "global"
              ? zh
                ? "+ 喂入全局库"
                : "+ Feed → Global"
              : zh
                ? "+ 喂入项目库"
                : "+ Feed → Project"}
          </button>
        </div>

        <div className="sci-kb-kpi-grid" aria-label="Knowledge Base Growth">
          {(
            [
              [zh ? "文献快照" : "Papers", activeStats?.documents],
              [zh ? "语义块" : "Blocks", activeStats?.blocks],
              [zh ? "四元方法卡" : "MethodCards", activeStats?.method_cards],
              [zh ? "覆盖领域" : "Domains", activeDomainsCount],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="sci-kb-kpi-cell">
              <span className="sci-kb-kpi-value">
                {typeof value === "number" && Number.isFinite(value)
                  ? value.toLocaleString(language)
                  : "—"}
              </span>
              <span className="sci-kb-kpi-label">{label}</span>
            </div>
          ))}
        </div>
        <LoadFailure
          loaded={stats}
          what={zh ? "知识库统计" : "The library statistics"}
          language={language}
        />
        {(["global", "project"] as const)
          .filter((scope) => [scope, "federated"].includes(effectiveScope))
          .map((scope) => (
            <LibraryFaults
              key={scope}
              stats={scope === "global" ? globalStats : projectStats}
              name={
                effectiveScope !== "federated"
                  ? undefined
                  : scope === "global"
                    ? zh
                      ? "全局知识库"
                      : "Global library"
                    : zh
                      ? "项目知识库"
                      : "Project library"
              }
              language={language}
              onRebuild={() =>
                void library.start({
                  method: "sciRebuild",
                  params: { ...(projectId ? { projectId } : {}), scope },
                })
              }
            />
          ))}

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
                  onClick={() => {
                    setQueryScope(sc);
                    if (sc === "project") setIngestTargetScope("project");
                    else if (sc === "global") setIngestTargetScope("global");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {globalStats &&
              projectStats &&
              typeof globalStats.documents === "number" &&
              typeof projectStats.documents === "number" &&
              projectStats.documents > 0 && (
                <span className="sci-kb-kpi-label">
                  {zh
                    ? `全局 ${globalStats.documents.toLocaleString(language)} · 项目 ${projectStats.documents.toLocaleString(language)}`
                    : `Global ${globalStats.documents.toLocaleString(language)} · Project ${projectStats.documents.toLocaleString(language)}`}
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
              counted(zh ? "文献" : "Docs", activeStats?.documents),
              zh ? "喂入文献与快照管理" : "Feed & Manage Literature",
            ],
            [
              "radar",
              counted(zh ? "雷达" : "Radar", activeStats?.radar_entries),
              zh ? "L0 发现雷达" : "L0 Discovery Radar",
            ],
            [
              "cards",
              counted(zh ? "方法卡" : "Cards", activeStats?.method_cards),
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
      <LibraryTaskList
        library={library}
        language={language}
        onError={showFailure}
      />

      {inspectedBlock && (
        <div className="sci-verbatim-box">
          <div className="sci-card-head">
            <strong>
              {zh ? "原文不可变锚点核查" : "Verbatim Source Anchor"}:{" "}
              <code className="sci-badge-mono">{inspectedBlock.block_id}</code>
            </strong>
            <div className="sci-row">
              {renderScopePill(inspectedBlock.kb_scope)}
              {String(inspectedBlock.relative_path ?? "")
                .toLowerCase()
                .endsWith(".pdf") && (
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
                  onClick={() => {
                    const loc = inspectedBlock.page_index_1based
                      ? ` p.${inspectedBlock.page_index_1based}`
                      : inspectedBlock.line_start
                        ? ` L${inspectedBlock.line_start}-${inspectedBlock.line_end}`
                        : "";
                    const ref = `${inspectedBlock.relative_path ?? ""}${loc}`;
                    onInsertPrompt(
                      zh
                        ? `请基于已核查来源锚点 block_id="${inspectedBlock.block_id}" (${ref}) 展开分析与计算。`
                        : `Please analyze and derive based on verified source anchor block_id="${inspectedBlock.block_id}" (${ref}).`,
                    );
                  }}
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
            {Array.isArray(inspectedBlock.unreadable_reviews) &&
              inspectedBlock.unreadable_reviews.length > 0 && (
                <span
                  className="sci-pill err"
                  title={inspectedBlock.unreadable_reviews.join("\n")}
                >
                  {zh ? "有核查记录无法读取" : "A review cannot be read"}
                </span>
              )}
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
          <form
            className="sci-form-stack"
            onSubmit={(e) => {
              e.preventDefault();
              void runRoute();
            }}
          >
            <input
              className="sci-input"
              value={rawQuery}
              onChange={(e) => setRawQuery(e.target.value)}
              placeholder={
                zh
                  ? "具体问题查询 (Channel A/M)：如 vortex Bessel nonlinear Compton"
                  : "Concrete query (Channel A & M)…"
              }
            />
            <details className="sci-route-refine">
              <summary>
                <span>
                  {zh ? "精细筛选与权重" : "Refine & weights"} · λ=
                  {lambdaInspire.toFixed(2)} · MMR={mmrDiversity.toFixed(2)}
                  {(abstractQuery.trim() || contextDomain.trim()) &&
                    (zh ? " · 已筛选" : " · Filtered")}
                </span>
              </summary>
              <div className="sci-route-refine-body">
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
                type="submit"
                className="sci-mini-btn primary"
                disabled={busy || !rawQuery.trim()}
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
          </form>

          {routeResult && !routeHits && (
            <p className="dock-artifact-hint" role="status">
              {emptyRouteText(
                {
                  status: "empty",
                  translatedTerms: routeResult.query_plan?.translated_terms,
                },
                zh,
              )}
              {zh
                ? "可以换一个英文名称再检索。"
                : " Try another English name for it."}
            </p>
          )}
          {routeResult && routeHits > 0 && (
            <>
              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 A · 精确出处 (${routeChannelA.length})`
                      : `Channel A · Direct Sources (${routeChannelA.length})`}
                  </span>
                </div>
                {routeChannelA.map((hit, idx) => {
                  const hitBlockId = String(hit.block_id ?? "");
                  const hitText = String(hit.text ?? "");
                  return (
                    <div
                      key={`${hit.kb_scope ?? "kb"}-${hitBlockId || idx}`}
                      className="sci-card"
                    >
                      <div className="sci-card-head">
                        <strong>{hit.title ?? hit.document_id}</strong>
                        <div className="sci-row">
                          {renderScopePill(hit.kb_scope)}
                          <button
                            type="button"
                            className="sci-mini-btn"
                            disabled={!hitBlockId}
                            onClick={() =>
                              void inspectBlock(hitBlockId, hit.kb_scope)
                            }
                          >
                            {zh ? "回查原文" : "Inspect"}
                          </button>
                        </div>
                      </div>
                      <div className="sci-card-meta">
                        <code className="sci-badge-mono">
                          {hitBlockId.slice(0, 12)}
                        </code>
                        {hit.page_index_1based && (
                          <span>p.{hit.page_index_1based}</span>
                        )}
                        {hit.line_start && <span>L{hit.line_start}</span>}
                        {typeof hit.rrf_score === "number" && (
                          <span>RRF {hit.rrf_score.toFixed(4)}</span>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: 11.5 }}>
                        {hitText.slice(0, 220)}
                        {hitText.length > 220 ? "…" : ""}
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 M · 综述判据与度规约定 (${routeChannelM.length})`
                      : `Channel M · Framework & Conventions (${routeChannelM.length})`}
                  </span>
                </div>
                {routeChannelM.map((card, idx) => (
                  <div
                    key={`${card.kb_scope ?? "kb"}-${card.card_id || idx}`}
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
                        {(JSON.stringify(card.conventions) ?? "").slice(0, 140)}
                      </code>
                    )}
                    {Array.isArray(card.anchor_block_ids) &&
                      card.anchor_block_ids[0] && (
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
                ))}
              </div>

              <div className="sci-channel-group">
                <div className="sci-channel-title">
                  <span>
                    {zh
                      ? `通道 B · 跨界方法启发 (${routeChannelB.length})`
                      : `Channel B · Cross-Domain Inspiration (${routeChannelB.length})`}
                  </span>
                </div>
                {routeChannelB.map((card, idx) => (
                  <div
                    key={`${card.kb_scope ?? "kb"}-${card.card_id || idx}`}
                    className="sci-card"
                  >
                    <div className="sci-card-head">
                      <strong>
                        {card.section_title ?? card.title ?? card.card_id}
                      </strong>
                      <div className="sci-row">
                        {renderScopePill(card.kb_scope)}
                        {typeof card.contrastive_score === "number" && (
                          <span className="sci-pill ok">
                            Δ={card.contrastive_score.toFixed(3)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="sci-card-meta">
                      {(Array.isArray(card.techniques)
                        ? card.techniques
                        : []
                      ).map((t) => (
                        <span key={t} className="sci-pill">
                          {t}
                        </span>
                      ))}
                      {card._source_tier === "radar_l0" && (
                        <span className="sci-pill warn">
                          {zh
                            ? "L0 雷达（不可直接引用）"
                            : "L0 radar (uncitable until promoted)"}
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
                    {Array.isArray(card.anchor_block_ids) &&
                    card.anchor_block_ids[0] ? (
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
                      !String(card.relative_source_path).startsWith("ext:") ? (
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
                ))}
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
            onDrop={handleDropFiles}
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
                onClick={() => void handlePickFilesFeed()}
              >
                {zh ? "选择文献文件（支持多选）" : "Select Papers (Multi)"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={() => void handlePickFolderFeed()}
              >
                {zh ? "批量导入文件夹" : "Import Folder"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={startCardExtract}
              >
                {zh ? "重提方法卡" : "Re-extract Cards"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={reloadLibrary}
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
            <form
              className="sci-form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void handleIngest();
              }}
            >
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
                  type="submit"
                  className="sci-mini-btn primary"
                  disabled={storing || !ingestSource.trim()}
                >
                  {storing
                    ? zh
                      ? "正在入库…"
                      : "Ingesting…"
                    : zh
                      ? "入库 L1"
                      : "Ingest L1"}
                </button>
              </div>
              <p className="sci-dropzone-hint">
                {zh
                  ? "这里给出的文件夹会作为一篇文献入库（如 TeX 工程）。要导入许多论文，请用上面的「批量导入文件夹」。"
                  : "A folder given here becomes one document, such as a TeX project. Use Import Folder above for many papers."}
              </p>
            </form>
          </details>

          <LibraryList
            list={documents}
            language={language}
            what={zh ? "文献列表" : "The list of papers"}
            searchLabel={
              zh ? "搜索标题、编号或文件名" : "Search titles, IDs or file names"
            }
            empty={
              zh
                ? "知识库尚未录入文献。点击上方「选择文献文件」或直接拖入论文 PDF / TeX / Markdown 即可开始累积。"
                : "No literature ingested yet. Drop PDF / TeX / Markdown files above or use Select Papers to start building your Global KB."
            }
            keyOf={documentKey}
          >
            {(doc) => (
              <div className="sci-card">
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
                        disabled={storing}
                        onClick={() =>
                          void handlePromoteDocToGlobal(doc.document_id)
                        }
                      >
                        {zh ? "升至全局" : "Promote Global"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="sci-mini-btn danger"
                      disabled={storing}
                      aria-label={
                        zh
                          ? `删除文献 ${doc.title || doc.document_id}`
                          : `Delete paper ${doc.title || doc.document_id}`
                      }
                      onClick={() => void handleDeleteDocument(doc)}
                    >
                      {zh ? "删除" : "Delete"}
                    </button>
                  </div>
                </div>
                <div className="sci-card-meta">
                  <code className="sci-badge-mono">{doc.document_id}</code>
                  <span>
                    {doc.block_count ?? 0} {zh ? "片段" : "blocks"}
                  </span>
                  {doc.version_label && <span>{doc.version_label}</span>}
                </div>
              </div>
            )}
          </LibraryList>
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
                disabled={busy || !externalRoots.data}
                onClick={() => void addExternalRoot(externalRoots.data ?? [])}
              >
                {zh ? "+ 授权目录" : "+ Authorize folder"}
              </button>
            </div>
            <LoadFailure
              loaded={externalRoots}
              what={zh ? "已授权目录" : "The authorized folders"}
              language={language}
            />
            {externalRoots.data?.length === 0 && (
              <span className="dock-artifact-hint">
                {zh
                  ? "可授权本机 Zotero / 论文库目录，支持零拷贝 L0 雷达扫描或一键批量喂入全局知识库。"
                  : "Authorize a local Zotero/papers folder for zero-copy L0 radar scanning or one-click batch feeding into the Global KB."}
              </span>
            )}
            {externalRoots.data?.map((rootPath, _index, roots) => (
              <div key={rootPath} className="sci-row">
                <code className="sci-badge-mono" style={{ flex: 1 }}>
                  {rootPath}
                </code>
                <button
                  type="button"
                  className="sci-mini-btn primary"
                  onClick={() => startImport([rootPath], "global")}
                >
                  {zh ? "批量喂入全局" : "Feed to Global"}
                </button>
                <button
                  type="button"
                  className="sci-mini-btn"
                  onClick={() => {
                    setRadarSource(rootPath);
                    startRadarScan(rootPath, "external");
                  }}
                >
                  {zh ? "L0 扫描" : "Scan L0"}
                </button>
                <button
                  type="button"
                  className="sci-mini-btn"
                  disabled={busy}
                  aria-label={
                    zh
                      ? `取消授权 ${rootPath}`
                      : `Remove the authorization of ${rootPath}`
                  }
                  onClick={() => void handleRemoveExternalRoot(rootPath, roots)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <form
            className="sci-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (radarSource.trim()) startRadarScan(radarSource.trim());
            }}
          >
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
              type="submit"
              className="sci-mini-btn primary"
              disabled={!radarSource.trim()}
            >
              {zh ? "L0 扫描" : "Scan L0"}
            </button>
          </form>
          <LibraryList
            list={radarEntries}
            language={language}
            what={zh ? "雷达条目" : "The radar entries"}
            searchLabel={zh ? "搜索标题或路径" : "Search titles or paths"}
            empty={
              zh
                ? "雷达中还没有条目。扫描一个文献目录后，这里会列出其中的论文。"
                : "The radar is empty. Scan a folder of papers to list them here."
            }
            keyOf={radarKey}
          >
            {(entry) => (
              <div className="sci-card">
                <div className="sci-card-head">
                  <strong>{entry.title}</strong>
                  <div className="sci-row">
                    {renderScopePill(entry.kb_scope)}
                    <span className="sci-pill warn">{entry.parse_quality}</span>
                  </div>
                </div>
                <div className="sci-card-meta">
                  <span title={entry.source_root ?? undefined}>
                    {entry.relative_source_path}
                  </span>
                  <span>{entry.doc_role}</span>
                  {entry.page_count ? <span>{entry.page_count} pp</span> : null}
                </div>
                {!String(entry.relative_source_path ?? "").startsWith(
                  "ext:",
                ) && (
                  <button
                    type="button"
                    className="sci-mini-btn"
                    disabled={storing}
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
            )}
          </LibraryList>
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
              onClick={startCardExtract}
            >
              {zh ? "重新提取卡片" : "Extract Section Cards"}
            </button>
          </div>
          <LibraryList
            list={cards}
            language={language}
            what={zh ? "方法卡列表" : "The list of method cards"}
            searchLabel={
              zh
                ? "搜索章节标题、文献编号或方法内容"
                : "Search section titles, document IDs or methods"
            }
            empty={
              zh
                ? "还没有方法卡。导入文献后会自动提取。"
                : "There are no method cards yet. They are extracted when papers are imported."
            }
            keyOf={cardKey}
          >
            {(card) => (
              <div className="sci-card">
                <div className="sci-card-head">
                  <strong>{card.section_title ?? card.card_id}</strong>
                  <div className="sci-row">
                    {renderScopePill(card.kb_scope)}
                    <span className="sci-pill">
                      {card.origin_kind ?? "card"}
                    </span>
                  </div>
                </div>
                <div style={{ fontSize: 11.5 }}>
                  <strong>{zh ? "数学形式：" : "Form: "}</strong>
                  {card.mathematical_form}
                </div>
                <div style={{ fontSize: 11.5 }}>
                  <strong>{zh ? "核心卡点：" : "Obstacle: "}</strong>
                  {card.core_obstacle}
                </div>
                <div style={{ fontSize: 11.5 }}>
                  <strong>{zh ? "化简效果：" : "Effect: "}</strong>
                  {card.transformation_effect}
                </div>
                <div className="sci-row">
                  {Array.isArray(card.anchor_block_ids) &&
                    card.anchor_block_ids[0] && (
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
                        {zh ? "查看锚点原文" : "Inspect Anchor"}
                      </button>
                    )}
                  <button
                    type="button"
                    className="sci-mini-btn danger"
                    disabled={storing}
                    aria-label={
                      zh
                        ? `删除方法卡 ${card.section_title ?? card.card_id}`
                        : `Delete MethodCard ${card.section_title ?? card.card_id}`
                    }
                    onClick={() => void handleDeleteMethodCard(card)}
                  >
                    {zh ? "删除" : "Delete"}
                  </button>
                </div>
              </div>
            )}
          </LibraryList>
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
              {doctor.data && (
                <span
                  className={`sci-pill ${doctor.data.sidecarReady ? "ok" : "err"}`}
                >
                  {doctor.data.sidecarReady
                    ? zh
                      ? "内核就绪"
                      : "Sidecar Ready"
                    : zh
                      ? "离线"
                      : "Offline"}
                </span>
              )}
            </div>
            <LoadFailure
              loaded={doctor}
              what={zh ? "内核状态" : "The state of the kernel"}
              language={language}
            />
            {doctorFaults(doctor.data, language).map((fault) => (
              <div key={fault} className="sci-notice-banner err" role="alert">
                {fault}
              </div>
            ))}
            {doctor.data?.global_kb_root && (
              <div className="sci-card-meta">
                <span>{zh ? "全局库路径：" : "Global KB:"}</span>
                <code className="sci-badge-mono">
                  {doctor.data.global_kb_root}
                </code>
              </div>
            )}
            {doctor.data?.pythonExecutable && (
              <div className="sci-card-meta">
                <span>Python ({doctor.data.pythonSource}):</span>
                <code className="sci-badge-mono">
                  {doctor.data.pythonExecutable}
                </code>
              </div>
            )}
            {doctor.data?.versions && (
              <div className="sci-card-meta">
                {Object.entries(doctor.data.versions).map(([k, v]) => (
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
                onClick={() => startMaintenance("sciCheck")}
              >
                {zh ? "深层完整性校验" : "Deep Integrity Check"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={() => startMaintenance("sciRebuild")}
              >
                {zh ? "重建 LanceDB 索引" : "Rebuild LanceDB Index"}
              </button>
            </div>
          </div>

          <div className="sci-channel-title">
            <span>
              {counted(
                zh ? "向量配置 Profiles" : "Embedding Profiles",
                profiles.data?.length,
              )}
            </span>
          </div>
          <LoadFailure
            loaded={profiles}
            what={zh ? "向量配置" : "The embedding profiles"}
            language={language}
          />
          {profiles.data?.length === 0 && (
            <p className="dock-artifact-hint">
              {zh
                ? "当前未配置语义模型，默认启用 LanceDB Tantivy BM25 + 结构词法三通道路由（纯离线零下载）。支持添加 local_onnx / Ollama / local_sentence_transformers 配置。"
                : "No embedding profile configured. Running offline BM25 + structural routing. Add local_onnx, Ollama, or local_sentence_transformers profiles as needed."}
            </p>
          )}
          {profiles.data?.map((p) => (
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
                onClick={() =>
                  void library.start({
                    method: "sciEmbed",
                    params: {
                      ...(projectId ? { projectId } : {}),
                      scope: p.kb_scope ?? "global",
                      profileId: p.profile_id,
                      target: "all",
                    },
                  })
                }
              >
                {zh ? "编码全部块/卡片/雷达" : "Embed Blocks/Cards/Radar"}
              </button>
            </div>
          ))}
        </>
      )}
      {confirmDialog}
    </div>
  );
}
