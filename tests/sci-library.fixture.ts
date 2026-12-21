import type {
  AgentMode,
  ApprovalSummary,
  AppSnapshot,
  Language,
  PlanVersion,
} from "../src/shared/contracts.js";
import type {
  SciDocumentSummary,
  SciJobRecord,
  SciKbStats,
  SciLibraryFault,
  SciMethodCard,
  SciRadarEntry,
} from "../src/shared/sci-contracts.js";

export interface LibraryFixtureOptions {
  language?: Language;
  theme?: "light" | "dark";
  projectName?: string;
  documents?: number;
  cards?: number;
  radar?: number;
  /** Papers of the global library that are out of use because a file of theirs is damaged. */
  setAside?: SciLibraryFault[];
  /** Copies of records that somebody made in the folder of the global library. */
  strayFiles?: number;
  /** What the kernel says is wrong with the index of the global library. */
  indexDamage?: string;
  /** Requests that fail from the start. */
  failing?: string[];
  /** Long answers in the session. */
  messages?: number;
  withoutSession?: boolean;
  /** Another session of the project, which was last used in this mode. */
  otherSession?: AgentMode;
  /** The agent is at work in the session. */
  running?: boolean;
}

interface LibraryFixtureState {
  messages: Array<{ id: string; [detail: string]: unknown }>;
  plan?: PlanVersion;
  approvals: ApprovalSummary[];
  jobs: SciJobRecord[];
  runs: number;
  documents: number;
  cards: number;
  radar: number;
  setAside: SciLibraryFault[];
  strayFiles: number;
  indexDamage?: string;
  failing: string[];
  nextJob: number;
}

/** What a test can do to the library behind the page. */
export interface LibraryFixture {
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  /** Milliseconds a request with this query takes to answer. */
  slowQueries: Record<string, number>;
  /** Milliseconds every request of a method takes to answer. */
  slowMethods: Record<string, number>;
  pickedFiles?: string[];
  pickedFolder?: string;
  /** Errors for the next requests of a method, one for each. */
  refuse(method: string, ...errors: string[]): void;
  /** What the requests of a method answer, where a test decides that. */
  answers: Record<string, unknown>;
  /** What the ledger of the Host says about every operation. */
  operation: { outcome: string; error?: string };
  set(patch: Partial<LibraryFixtureState>): void;
  updateJob(jobId: string, patch: Partial<SciJobRecord>): void;
  emit(
    type: string,
    payload?: Record<string, unknown>,
    ids?: { sessionId: string; runId: string },
  ): void;
  /** The agent waits until the user has decided about this call of a tool. */
  askApproval(tool: string, args: Record<string, unknown>): void;
}

/**
 * A Host with a large library that follows the paging and job contract. It runs inside the
 * page; its state survives a reload, as the kernel behind the real Host does.
 */
export function installLibraryFixture(options: LibraryFixtureOptions): void {
  const stored = sessionStorage.getItem("library-fixture");
  const state: LibraryFixtureState = stored
    ? JSON.parse(stored)
    : {
        messages: [],
        approvals: [],
        jobs: [],
        runs: 0,
        documents: options.documents ?? 1234,
        cards: options.cards ?? 13_339,
        radar: options.radar ?? 2000,
        setAside: options.setAside ?? [],
        strayFiles: options.strayFiles ?? 0,
        indexDamage: options.indexDamage,
        failing: options.failing ?? [],
        nextJob: 1,
      };
  const save = () =>
    sessionStorage.setItem("library-fixture", JSON.stringify(state));
  const listeners = new Set<(event: unknown) => void>();
  const requests: LibraryFixture["requests"] = [];
  const refused: Record<string, string[]> = {};
  const pad = (index: number) => String(index + 1).padStart(4, "0");
  let sequence = 0;

  const fixture: LibraryFixture = {
    requests,
    slowQueries: {},
    slowMethods: {},
    pickedFiles: ["/Users/me/papers/one.pdf"],
    pickedFolder: "/Users/me/papers",
    refuse(method, ...errors) {
      refused[method] = errors;
    },
    answers: {},
    operation: { outcome: "not_started" },
    set(patch) {
      Object.assign(state, patch);
      save();
    },
    updateJob(jobId, patch) {
      state.jobs = state.jobs.map((job) =>
        job.job_id === jobId ? { ...job, ...patch } : job,
      );
      save();
    },
    emit(type, payload = {}, ids) {
      sequence += 1;
      for (const listener of listeners)
        listener({
          eventId: `event-${sequence}`,
          sequence,
          timestamp: new Date().toISOString(),
          projectId: "p1",
          ...ids,
          type,
          schemaVersion: 1,
          payload,
        });
    },
    askApproval(tool, args) {
      const approval = {
        id: "approval-1",
        revision: 1,
        projectId: "p1",
        sessionId: "s1",
        runId: "r1",
        agentId: "main",
        cwd: "/Users/me/lab",
        scope: "once",
        tool,
        args,
        risk: "Runs a Python script on this computer.",
        status: "pending",
        createdAt: new Date().toISOString(),
      } as unknown as ApprovalSummary;
      fixture.set({ approvals: [approval] });
      fixture.emit("approval.created", {
        ...approval,
        approvalId: approval.id,
      });
    },
  };
  (window as unknown as { library: LibraryFixture }).library = fixture;

  const document = (index: number): SciDocumentSummary => ({
    document_id: `paper-${pad(index)}`,
    work_id: `paper-${pad(index)}`,
    title: `Paper ${pad(index)}: ${index % 10 === 0 ? "Bessel beams" : "plasma waves"}`,
    origin_kind: "literature",
    doc_role: "paper",
    block_count: 20,
    registered_at: "2026-12-10T10:00:00.000Z",
    kb_scope: "global",
    synced_to_global: true,
  });
  const card = (index: number): SciMethodCard => ({
    card_id: `card-${index + 1}`,
    document_id: `paper-${pad(index % Math.max(1, state.documents))}`,
    section_title: `Method ${index + 1}`,
    origin_kind: "heuristic_index",
    kb_scope: "global",
    mathematical_form: "J_m(k r)",
    core_obstacle: "Oscillating integrand",
    transformation_effect: "Closed form",
    anchor_block_ids: [`block-${index + 1}`],
  });
  const radarEntry = (index: number): SciRadarEntry => ({
    radar_id: `radar-${index + 1}`,
    batch_id: "default",
    relative_source_path: `ext:papers/lead-${index + 1}.pdf`,
    title: `Lead ${index + 1}`,
    doc_role: "paper",
    parse_quality: "good",
    ingestion_stage: "radar_only",
    citable_as_evidence: false,
    page_count: 12,
    kb_scope: "global",
  });
  const page = <Item>(
    count: number,
    make: (index: number) => Item,
    textOf: (item: Item) => string,
    params: Record<string, unknown>,
  ) => {
    const words = String(params.query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const limit = Math.min(500, Number(params.limit ?? 100));
    const offset = Number(params.offset ?? 0);
    if (!words.length)
      return {
        total: count,
        items: Array.from(
          { length: Math.max(0, Math.min(limit, count - offset)) },
          (_, index) => make(offset + index),
        ),
      };
    const found = Array.from({ length: count }, (_, index) =>
      make(index),
    ).filter((item) => {
      const text = textOf(item).toLowerCase();
      return words.every((word) => text.includes(word));
    });
    return { total: found.length, items: found.slice(offset, offset + limit) };
  };
  const stats = (global: boolean): SciKbStats => ({
    documents: global ? state.documents : 0,
    blocks: global ? 25_033 : 0,
    method_cards: global ? state.cards : 0,
    heuristic_cards: global ? state.cards : 0,
    distilled_cards: 0,
    radar_entries: global ? state.radar : 0,
    domains: global ? ["optics", "plasma"] : [],
    math_branches: [],
    techniques_count: 0,
    profiles: [],
    embedded_blocks: 0,
    set_aside: global ? state.setAside : [],
    set_aside_count: global ? state.setAside.length : 0,
    problems: Array.from(
      { length: global ? Math.min(state.strayFiles, 50) : 0 },
      (_, index) => ({
        file: `catalog/documents/paper-${pad(index)} 2.json`,
        problem: "stray_file",
        message: "the file belongs to no paper of the library and is ignored",
        advice: "delete it if you do not need it",
      }),
    ),
    problems_count: global ? state.strayFiles : 0,
    index_damage: (global && state.indexDamage) || null,
  });

  const snapshot = {
    schemaVersion: 2,
    hostEpoch: "library-epoch",
    snapshotSequence: 1,
    pendingApprovals: [],
    activeRuns: [],
    host: { status: "ready", endpoint: "fixture", version: "test" },
    projects: [
      {
        id: "p1",
        name: options.projectName ?? "Lab",
        rootPath: "/Users/me/lab",
        permissionMode: "auto",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    sessions: [
      {
        id: "s1",
        projectId: "p1",
        title: "Vortex beams",
        mode: "execute",
        contextMode: "native",
        status: "idle",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    providers: [
      {
        id: "provider",
        name: "Local",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "sci-local",
        contextWindow: 128_000,
        enabled: true,
        hasCredential: true,
        capabilities: {
          tools: true,
          images: true,
          reasoning: true,
          parallelTools: true,
        },
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    messages: [],
    runs: [],
    queuedMessages: [],
    goals: [],
    schedules: [],
    memories: [],
    skills: [],
    mcpServers: [],
    plugins: [],
    events: [],
    settings: {
      language: options.language ?? "zh-CN",
      theme: options.theme ?? "light",
      permissionMode: "auto",
      lastProjectId: "p1",
      lastSessionId: "s1",
      lastProviderId: "provider",
    },
  } as unknown as AppSnapshot;
  if (options.withoutSession) snapshot.sessions = [];
  if (options.otherSession)
    snapshot.sessions.push({
      ...(snapshot.sessions[0] as AppSnapshot["sessions"][number]),
      id: "s2",
      title: "Radiation reaction",
      mode: options.otherSession,
    });
  if (options.running)
    snapshot.activeRuns = [
      {
        id: "r1",
        sessionId: "s1",
        status: "running",
        startedAt: "2026-12-10T00:00:00.000Z",
      },
    ];

  const fail = (message: string, outcome = "failed") => {
    throw new Error(
      `Error invoking remote method 'tsunami:request': Error: ${message}\n[TSUNAMI_REQUEST:${JSON.stringify({ code: "REQUEST_FAILED", outcome })}]`,
    );
  };
  const startJob = (kind: SciJobRecord["kind"]): SciJobRecord => {
    const busy = state.jobs.some((job) =>
      ["queued", "running"].includes(job.status),
    );
    const job: SciJobRecord = {
      job_id: `scijob_${state.nextJob++}`,
      kind,
      project_root: "/library",
      title: kind,
      status: busy ? "queued" : "running",
      started_at: new Date().toISOString(),
      elapsed_ms: 0,
      cancel_requested: false,
      progress: {},
    };
    state.jobs = [...state.jobs, job];
    save();
    return job;
  };
  const taskKinds: Record<string, SciJobRecord["kind"]> = {
    sciBatchIngest: "batch_ingest",
    sciRadarScan: "radar_scan",
    sciCardExtract: "card_extract",
    sciCheck: "check",
    sciRebuild: "rebuild",
    sciEmbed: "embed",
  };

  const answer = (method: string, params: Record<string, unknown>): unknown => {
    const taskKind = taskKinds[method];
    if (taskKind) return startJob(taskKind);
    switch (method) {
      case "snapshot":
        return {
          ...snapshot,
          queuedMessages: state.messages,
          pendingApprovals: state.approvals,
        };
      case "enqueueMessage": {
        const message = {
          ...params,
          status: "queued",
          createdAt: new Date().toISOString(),
        } as unknown as { id: string };
        fixture.set({ messages: [...state.messages, message] });
        return message;
      }
      case "getQueuedMessage":
        return state.messages.find((message) => message.id === params.id);
      case "getPlan":
        return state.plan ?? null;
      case "decidePlan":
        fixture.set({
          plan: {
            ...state.plan!,
            status: params.approved ? "approved" : "rejected",
          },
        });
        return state.plan;
      case "getOperation":
        return fixture.operation;
      case "sciJobStatus": {
        if (!params.jobId)
          return {
            jobs: [...state.jobs]
              .reverse()
              .filter(
                (job) =>
                  Object.values(taskKinds).includes(job.kind) ===
                  (params.group === "library"),
              )
              .map(({ result: _result, ...job }) => job),
          };
        const job = state.jobs.find((item) => item.job_id === params.jobId);
        return job ?? fail(`Unknown scientific job_id: ${params.jobId}`);
      }
      case "sciJobCancel":
        fixture.updateJob(String(params.jobId), { cancel_requested: true });
        return state.jobs.find((item) => item.job_id === params.jobId);
      case "sciKbStats":
        return {
          combined: stats(true),
          global: stats(true),
          project: stats(false),
          global_kb_root: "/library",
        };
      case "sciDocuments": {
        const { items, total } = page(
          params.scope === "project" ? 0 : state.documents,
          document,
          (item) => `${item.title} ${item.document_id}`,
          params,
        );
        return { documents: items, total };
      }
      case "sciCards": {
        const { items, total } = page(
          params.scope === "project" ? 0 : state.cards,
          card,
          (item) => `${item.section_title} ${item.document_id}`,
          params,
        );
        return { cards: items, total };
      }
      case "sciRadarList": {
        const { items, total } = page(
          params.scope === "project" ? 0 : state.radar,
          radarEntry,
          (item) => `${item.title} ${item.relative_source_path}`,
          params,
        );
        return { entries: items, total };
      }
      case "sciProfiles":
        return {
          profiles: [
            {
              profile_id: "local-bge",
              provider: "local_onnx",
              model: "bge-small",
              revision: "1",
              dimension: 384,
              dtype: "float32",
              metric: "cosine",
              normalization: "l2",
              document_prefix: "",
              query_prefix: "",
              preprocessing_version: "1",
              kb_scope: "global",
            },
          ],
        };
      case "sciExternalRoots":
        return { roots: ["/Users/me/Zotero"] };
      case "sciDoctor":
        return {
          status: "success",
          sidecarReady: true,
          global_kb_root:
            "/Users/me/Library/Application Support/TSUNAMI Sci/data/sci-global-kb",
          pythonSource: "bundled",
          pythonExecutable:
            "/Users/me/Documents/Physics/QuantumPhysics/ClassMaterials/Programs/TsunamiSci/python/mathskill/.venv/bin/python3",
          versions: {},
        };
      case "sciRuns":
        return {
          runs: Array.from(
            { length: Math.min(Number(params.limit ?? 50), state.runs) },
            (_, index) => ({
              run_id: `run-${index + 1}`,
              operation: "integrate",
              status: "success",
              scientific_status: "computed_not_independently_validated",
            }),
          ),
        };
      case "sciShow":
        return {
          block_id: params.blockId,
          document_id: "paper-0001",
          relative_path:
            "sources/0715_author_1985_quantum_effects/0715_Author_1985_Quantum_effects_of_the_interaction_of_elementary_particles.pdf",
          page_index_1based: 11,
          origin_kind: "literature",
          transcription_status: "unreviewed_extraction",
          derivation_status: "unreviewed",
          kb_scope: "global",
          text: "The probability of emission.",
        };
      case "sciRoute": {
        // Papers are named after their files: a title without a place to break.
        const name =
          "0715_Author_1985_Quantum_effects_of_the_interaction_of_elementary_particles_with_strong_fields";
        const card = {
          card_id: "card-route",
          document_id: "paper-0001",
          title: name,
          section_title: name,
          kb_scope: "global",
          doc_role: "review",
          anchor_block_ids: ["blk-route"],
        };
        return {
          query_plan: { raw_query: params.query },
          channels: {
            channel_a_relevance: [
              {
                block_id: "blk-route",
                document_id: "paper-0001",
                title: name,
                kb_scope: "global",
                page_index_1based: 11,
                text: "The probability of emission.",
              },
            ],
            channel_m_framework: [card],
            channel_b_inspiration: [{ ...card, contrastive_score: 0.123 }],
          },
        };
      }
      case "sciReviewList":
        return { reviews: [], proposals: [] };
      case "sciReportsList":
        return { reports: [] };
      case "rewindRun":
        return {
          ok: true,
          message: "",
          removed: params.undo
            ? []
            : Array.from({ length: 9 }, (_, index) => `笔记 ${index + 1}.md`),
          restored: ["论文.tex"],
        };
      case "listSessionMessages":
        return {
          items: Array.from({ length: options.messages ?? 0 }, (_, index) => ({
            id: `answer-${index + 1}`,
            sessionId: "s1",
            role: "assistant",
            text: `Answer ${index + 1}. ${"The phase is stationary. ".repeat(20)}`,
            createdAt: new Date(Date.UTC(2026, 11, 10, 0, index)).toISOString(),
          })),
          hasMore: false,
        };
      case "listProjectFiles":
        return ["notes/bessel.tex", "src/main.py"];
      case "listFiles":
        return { files: [] };
      case "executionCapabilities":
        return { sandbox: false };
      default:
        return {};
    }
  };

  (window as unknown as { tsunami: unknown }).tsunami = {
    platform: "darwin",
    request: async (method: string, params: Record<string, unknown> = {}) => {
      requests.push({ method, params });
      const delay =
        fixture.slowQueries[String(params.query ?? "")] ??
        fixture.slowMethods[method];
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (state.failing.includes(method))
        fail("The scientific kernel is not running");
      const error = refused[method]?.shift();
      if (error) throw new Error(error);
      if (method in fixture.answers) return fixture.answers[method];
      return answer(method, params);
    },
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pickProject: async () => undefined,
    pickFile: async () => undefined,
    pickLiteratureFiles: async () => fixture.pickedFiles,
    pickLiteratureFolder: async () => fixture.pickedFolder,
    getPathForFile: () => "",
    openExternal: async () => undefined,
  };
}
