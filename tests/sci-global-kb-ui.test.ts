import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppSnapshot } from "../src/shared/contracts.js";

function installGlobalKbFixture(theme: "light" | "dark") {
  const listeners = new Set<(event: unknown) => void>();
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];

  let documents = [
    {
      document_id: "graf-optics-2025",
      work_id: "graf-optics-2025",
      title: "Off-Axis Bessel Beam Scattering via Graf Addition",
      origin_kind: "literature",
      doc_role: "paper",
      block_count: 34,
      registered_at: "2026-12-10T10:00:00.000Z",
      kb_scope: "global",
      synced_to_global: true,
    },
    {
      document_id: "vortex-ncs-local",
      work_id: "vortex-ncs-local",
      title: "单色场双涡旋非线性康普顿推导",
      origin_kind: "user_derivation",
      doc_role: "derivation_note",
      block_count: 18,
      registered_at: "2026-12-10T11:00:00.000Z",
      kb_scope: "project",
      synced_to_global: false,
    },
  ];

  let stats = {
    combined: {
      documents: 2,
      blocks: 52,
      method_cards: 7,
      heuristic_cards: 5,
      distilled_cards: 2,
      radar_entries: 0,
      domains: ["strong_field_qed", "structured_optics"],
      math_branches: ["33_special_functions"],
      techniques_count: 6,
      profiles: [],
      embedded_blocks: 0,
    },
    global: {
      documents: 1,
      blocks: 34,
      method_cards: 5,
      heuristic_cards: 3,
      distilled_cards: 2,
      radar_entries: 0,
      domains: ["structured_optics"],
      math_branches: ["33_special_functions"],
      techniques_count: 4,
      profiles: [],
      embedded_blocks: 0,
    },
    project: {
      documents: 1,
      blocks: 18,
      method_cards: 2,
      heuristic_cards: 2,
      distilled_cards: 0,
      radar_entries: 0,
      domains: ["strong_field_qed"],
      math_branches: ["33_special_functions"],
      techniques_count: 2,
      profiles: [],
      embedded_blocks: 0,
    },
    global_kb_root:
      "C:\\Users\\admin\\AppData\\Roaming\\tsunami-sci\\sci-global-kb",
  };

  const snapshot: AppSnapshot = {
    schemaVersion: 2,
    hostEpoch: "global-kb-ui-epoch",
    snapshotSequence: 3,
    pendingApprovals: [],
    activeRuns: [],
    host: { status: "ready", endpoint: "synthetic", version: "test" },
    projects: [
      {
        id: "p1",
        name: "Strong-Field QED Lab",
        rootPath: "D:/antiproject/qed-lab",
        permissionMode: "auto",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    sessions: [
      {
        id: "s1",
        projectId: "p1",
        title: "Vortex Integral Analysis",
        mode: "execute",
        contextMode: "native",
        status: "idle",
        createdAt: "2026-12-10T00:00:00.000Z",
        updatedAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    providers: [
      {
        id: "prov-1",
        name: "Local OpenCode",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:3425/v1",
        modelId: "sci-local",
        contextWindow: 128000,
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
    messages: [
      {
        id: "m1",
        sessionId: "s1",
        role: "user",
        text: "请结合知识库推导离轴双贝塞尔涡旋角向积分的化简形式。",
        createdAt: "2026-12-11T00:00:00.000Z",
      },
      {
        id: "m2",
        sessionId: "s1",
        role: "assistant",
        text: "已自动从全局知识库检索到 Graf 加法定理方法卡，并核验了原文锚点。利用同心角谐波展开可将双贝塞尔乘积积分化简为单一求和项。",
        createdAt: "2026-12-11T00:00:05.000Z",
      },
    ],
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
      language: "zh-CN",
      theme,
      permissionMode: "auto",
      lastProjectId: "p1",
      lastSessionId: "s1",
      lastProviderId: "prov-1",
      sciAutoGroundAllModes: "1",
    },
  };

  (
    window as unknown as {
      __emitSciEvent?: (event: unknown) => void;
      __sciRequests?: typeof requests;
      tsunami: Record<string, unknown>;
    }
  ).__emitSciEvent = (event: unknown) => {
    for (const listener of listeners) listener(event);
  };
  (window as unknown as { __sciRequests?: typeof requests }).__sciRequests =
    requests;

  const api = {
    platform: "win32",
    request: async (method: string, params: Record<string, unknown> = {}) => {
      requests.push({ method, params });
      if (method === "snapshot") return snapshot;
      if (method === "listSessionMessages") {
        return { items: snapshot.messages, hasMore: false };
      }
      if (method === "sciKbStats") return stats;
      if (method === "sciDocuments") {
        const sc = params.scope ?? "federated";
        const matches =
          sc === "federated"
            ? documents
            : documents.filter((d) => d.kb_scope === sc);
        return { documents: matches, total: matches.length };
      }
      if (method === "sciPromoteDocToGlobal") {
        documents = documents.map((d) =>
          d.document_id === params.documentId
            ? { ...d, kb_scope: "global", synced_to_global: true }
            : d,
        );
        stats = {
          ...stats,
          global: {
            ...stats.global,
            documents: 2,
            blocks: 52,
            method_cards: 7,
          },
        };
        return { ok: true, kb_scope: "global", cards_created: 2 };
      }
      if (method === "sciBatchIngest") {
        documents = [
          ...documents,
          {
            document_id: "fed-paper-new",
            work_id: "fed-paper-new",
            title: "Asymptotic Saddle-Point Expansion in Wave Physics",
            origin_kind: "literature",
            doc_role: "paper",
            block_count: 28,
            registered_at: "2026-12-11T01:00:00.000Z",
            kb_scope: "global",
            synced_to_global: true,
          },
        ];
        stats = {
          ...stats,
          combined: {
            ...stats.combined,
            documents: stats.combined.documents + 1,
            blocks: stats.combined.blocks + 28,
            method_cards: stats.combined.method_cards + 4,
            domains: [...stats.combined.domains, "acoustics_wave_scattering"],
          },
          global: {
            ...stats.global,
            documents: stats.global.documents + 1,
            blocks: stats.global.blocks + 28,
            method_cards: stats.global.method_cards + 4,
            domains: [...stats.global.domains, "acoustics_wave_scattering"],
          },
        };
        return {
          job_id: "scijob_feed",
          kind: "batch_ingest",
          status: "queued",
          submitted_at: "2026-12-11T01:00:00.000Z",
        };
      }
      if (method === "sciJobStatus") {
        if (params.jobId !== "scijob_feed") return { jobs: [] };
        return {
          job_id: "scijob_feed",
          kind: "batch_ingest",
          status: "succeeded",
          submitted_at: "2026-12-11T01:00:00.000Z",
          started_at: "2026-12-11T01:00:00.000Z",
          finished_at: "2026-12-11T01:00:02.000Z",
          result: {
            kb_scope: "global",
            ingested: [
              {
                document_id: "fed-paper-new",
                title: "Asymptotic Saddle-Point Expansion in Wave Physics",
                block_count: 28,
                cards_created: 4,
                source: "D:\\papers\\saddle_point.pdf",
              },
            ],
            skipped: [],
            failed: [],
            ingested_count: 1,
            skipped_count: 0,
            failed_count: 0,
            blocks_added: 28,
            cards_created: 4,
            cancelled: false,
          },
        };
      }
      if (method === "sciCards") {
        return {
          cards: [
            {
              card_id: "mc_graf_01",
              document_id: "graf-optics-2025",
              section_title: "Graf Addition Decoupling",
              origin_kind: "heuristic_index",
              kb_scope: "global",
              mathematical_form: "J_m(k |r-r_0|)",
              core_obstacle:
                "Off-axis radial-angular coupling in Bessel product",
              transformation_effect:
                "Separates into concentric angular harmonics",
              anchor_block_ids: ["blk_graf_001"],
            },
          ],
          total: 1,
        };
      }
      if (method === "sciRadarList") return { entries: [], total: 0 };
      if (method === "sciProfiles") return { profiles: [] };
      if (method === "sciExternalRoots") return { roots: [] };
      if (method === "sciDoctor") {
        return {
          status: "success",
          sidecarReady: true,
          pythonSource: "bundled",
          pythonExecutable: "D:\\TSUNAMI\\python.exe",
          runtime_network_policy: "local_only",
          global_kb_root: stats.global_kb_root,
          global_kb_stats: stats.global,
          versions: { sympy: "1.14", scipy: "1.16", lancedb: "0.30" },
        };
      }
      if (method === "sciRuns") return { runs: [] };
      if (method === "sciReportsList") return { reports: [] };
      if (method === "sciReviewList") return { reviews: [], proposals: [] };
      if (method === "gitStatus")
        return { branch: "sci", files: [], dirty: false };
      if (method === "listFiles") return { files: [] };
      if (method === "listProjectTree") return { entries: [] };
      if (method === "sessionContext")
        return {
          total: 0,
          contextWindow: 128000,
          mode: "native",
          estimated: true,
          source: "test",
          categories: {
            system: 0,
            user: 0,
            tool: 0,
            assistant: 0,
            summary: 0,
            slidingWindow: 0,
          },
          sessionId: "s1",
        };
      if (method === "executionCapabilities") return { sandbox: false };
      if (method === "setSetting") return snapshot.settings;
      return {};
    },
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pickProject: async () => "D:\\MyGlobalSciKB",
    pickFile: async () => undefined,
    pickLiteratureFiles: async () => ["D:\\papers\\saddle_point.pdf"],
    pickLiteratureFolder: async () => "D:\\papers",
    getPathForFile: (f: File) => (f as File & { path?: string }).path ?? "",
    revealProjectFile: async () => undefined,
    openExternal: async () => undefined,
    openProjectIn: async () => undefined,
    openSessionWindow: async () => undefined,
    closeWindow: async () => undefined,
    quitUi: async () => undefined,
  };
  (window as unknown as { tsunami: unknown }).tsunami = api;
}

describe("TSUNAMI Sci Global Knowledge Base UI & Auto-Grounding E2E", () => {
  let server: ViteDevServer;
  let browser: Browser;
  let url: string;
  const screenshotDir = process.env.TSUNAMI_UI_SCREENSHOT_DIR;

  beforeAll(async () => {
    server = await createServer({
      server: { port: 0, host: "127.0.0.1", strictPort: false },
      logLevel: "error",
    });
    await server.listen();
    const addr = server.httpServer?.address() as AddressInfo;
    url = `http://127.0.0.1:${addr.port}/`;
    browser = await chromium.launch({ headless: true });
  }, 45_000);

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  async function mount(theme: "light" | "dark"): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1380, height: 840 },
      colorScheme: theme,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.addInitScript(installGlobalKbFixture, theme);
    await page.goto(url, { timeout: 25_000 });
    await page.locator(".composer textarea").first().waitFor();
    return page;
  }

  it("displays Global KB growth KPIs, effortless feed dropzone, promote-to-global, and auto-grounding bar in Light & Dark modes", async () => {
    const page = await mount("light");
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // 1. Trigger a live sci.kb.grounded event in Execute mode
    await page.evaluate(() => {
      const emit = (
        window as unknown as { __emitSciEvent?: (e: unknown) => void }
      ).__emitSciEvent;
      emit?.({
        eventId: "evt-ground-live",
        sequence: 11,
        timestamp: "2026-12-11T00:01:00.000Z",
        projectId: "p1",
        sessionId: "s1",
        runId: "r1",
        type: "sci.kb.grounded",
        schemaVersion: 1,
        payload: {
          mode: "execute",
          totalHits: 4,
          channelA: 2,
          channelM: 1,
          channelB: 1,
          topDocs: ["Off-Axis Bessel Beam Scattering via Graf Addition"],
          topCards: ["Graf Addition Decoupling"],
          durationMs: 38,
        },
      });
    });

    const groundBar = page.locator(".sci-auto-ground-bar");
    await groundBar.waitFor({ state: "visible" });
    expect(await groundBar.textContent()).toContain("全局知识库自动辅助");
    expect(await groundBar.textContent()).toContain("命中 4 条");

    // 2. Click "打开文献库" -> opens LiteraturePanel showing Global KB banner + KPIs
    await groundBar.getByRole("button", { name: "打开文献库" }).click();
    await page.locator(".sci-global-banner").waitFor({ state: "visible" });
    expect(await page.locator(".sci-global-banner").textContent()).toContain(
      "全局科研知识库",
    );
    expect(await page.locator(".sci-kb-kpi-value").nth(0).textContent()).toBe(
      "2",
    );
    expect(await page.locator(".sci-kb-kpi-value").nth(2).textContent()).toBe(
      "7",
    );

    // 3. Switch to 文献 tab -> verify dropzone, multi-file feed, and 1-click promote to global
    await page.getByRole("tab", { name: /文献/ }).click();
    await page.locator(".sci-dropzone").waitFor({ state: "visible" });
    await page
      .getByRole("button", { name: "升至全局" })
      .waitFor({ state: "visible" });

    // Feed new paper via native multi-file picker button -> KPIs visibly compound!
    await page
      .getByRole("button", { name: "选择文献文件（支持多选）" })
      .click();
    await page
      .getByRole("group", { name: "导入文献" })
      .getByText("已导入 1 篇文献")
      .waitFor();
    await expect
      .poll(() => page.locator(".sci-kb-kpi-value").allTextContents())
      .toEqual(["3", "80", "11", "3"]);

    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({
        path: path.join(screenshotDir, "global-kb-light.png"),
      });
    }

    // 4. Verify Dark mode renders cleanly without page errors
    const darkPage = await mount("dark");
    darkPage.on("pageerror", (err) => errors.push(err.message));
    await darkPage.evaluate(() => {
      const emit = (
        window as unknown as { __emitSciEvent?: (e: unknown) => void }
      ).__emitSciEvent;
      emit?.({
        eventId: "evt-ground-dark",
        sequence: 12,
        timestamp: "2026-12-11T00:02:00.000Z",
        projectId: "p1",
        sessionId: "s1",
        runId: "r2",
        type: "sci.kb.grounded",
        schemaVersion: 1,
        payload: {
          mode: "execute",
          totalHits: 5,
          channelA: 2,
          channelM: 1,
          channelB: 2,
          topDocs: ["Off-Axis Bessel Beam Scattering via Graf Addition"],
          durationMs: 29,
        },
      });
    });
    await darkPage
      .locator(".sci-auto-ground-bar")
      .waitFor({ state: "visible" });
    await darkPage
      .locator(".sci-auto-ground-bar")
      .getByRole("button", { name: "打开文献库" })
      .click();
    await darkPage.getByRole("tab", { name: /文献/ }).click();
    await darkPage.locator(".sci-dropzone").waitFor({ state: "visible" });

    if (screenshotDir) {
      await darkPage.screenshot({
        path: path.join(screenshotDir, "global-kb-dark.png"),
      });
    }

    expect(errors).toEqual([]);
    await page.context().close();
    await darkPage.context().close();
  }, 45_000);
});
