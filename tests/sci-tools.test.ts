import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import {
  createSciToolProvider,
  type SciToolContext,
} from "../src/runtime/sci/sci-tools.js";
import type { SciJobRecord } from "../src/shared/sci-contracts.js";

type Params = Record<string, unknown>;
interface ToolReply {
  content: Array<{ type: string; text?: string; data?: string }>;
  structuredContent: any;
}

const text = (reply: ToolReply) =>
  reply.content.map((part) => part.text ?? "").join("");

/** A folder that exists: the tools refuse to work in a project whose folder is gone. */
const PROJECT = os.tmpdir();

function context(overrides: Partial<SciToolContext> = {}): SciToolContext {
  return {
    projectId: "project",
    projectRoot: PROJECT,
    globalKbRoot: "/library",
    sessionId: "session",
    runId: "run",
    tier: "full",
    ...overrides,
  };
}

/** Tools of a run whose kernel answers with what answer returns. */
function toolsWith(
  answer: (method: string, params: Params) => unknown,
  overrides?: Partial<SciToolContext>,
) {
  const call = vi.fn(async (method: string, params: Params) =>
    answer(method, params),
  );
  const kernel = {
    stopped: false,
    call,
    doctor: async () => ({ status: "ok" }),
  } as unknown as SciRuntimeManager;
  const provider = createSciToolProvider(kernel, context(overrides));
  return {
    call,
    use: (name: string, args: Params = {}, signal?: AbortSignal) =>
      provider.callTool(name, args, signal) as Promise<ToolReply>,
  };
}

describe("in a library of thousands of papers", () => {
  const PAPERS = 1234;
  const sentence =
    "An oscillatory integral over the phase of the laser pulse. ";
  const ids = (count: number) =>
    Array.from({ length: count }, (_, i) => `block-${i}`.padEnd(32, "0"));
  const page = <T>(params: Params, total: number, item: (i: number) => T) =>
    Array.from({ length: total }, (_, i) => i)
      .slice(
        Number(params.offset ?? 0),
        Number(params.offset ?? 0) + Number(params.limit ?? total),
      )
      .map(item);

  function library(method: string, params: Params): unknown {
    switch (method) {
      case "documents":
        return {
          total: PAPERS,
          documents: page(params, PAPERS, (i) => ({
            schema_version: 1,
            document_id: `paper-${i}`,
            work_id: `paper-${i}`,
            title: `Paper ${i}`,
            version_label: null,
            doc_role: "paper",
            origin_kind: "literature",
            block_count: 20,
            registered_at: "2026-12-01T00:00:00+00:00",
            kb_scope: "global",
            files: [{ relative_path: `sources/paper-${i}/${"x".repeat(80)}` }],
          })),
        };
      case "cards":
        return {
          total: 13_339,
          cards: page(params, 13_339, (i) => ({
            schema_version: 1,
            card_id: `card-${i}`,
            document_id: "paper-1",
            work_id: "paper-1",
            section_id: "section-1",
            section_title: "Phase integral",
            doc_role: "paper",
            origin_kind: "derived_heuristic",
            is_citation_evidence: false,
            mathematical_form: sentence,
            core_obstacle: sentence,
            transformation_effect: sentence,
            validity_regime: null,
            context_domains: ["strong_field_qed"],
            math_branches: ["33_special_functions"],
            techniques: ["stationary_phase"],
            anchor_block_ids: ids(40),
            kb_scope: "global",
          })),
        };
      case "radar_list":
        return {
          total: 2000,
          entries: page(params, 2000, (i) => ({
            radar_id: `radar-${i}`,
            batch_id: "default",
            relative_source_path: `incoming/${i}.pdf`,
            title: `Preprint ${i}`,
            doc_role: "paper",
            parse_quality: "clean_pdf",
            page_count: 12,
            envelope_excerpt: sentence.repeat(10),
            outline_headings: Array(25).fill("Introduction"),
            techniques: [],
            context_domains: ["plasma_physics"],
            kb_scope: "global",
          })),
        };
      case "sections": {
        const documents = page(params, PAPERS, (i) => `paper-${i}`);
        return {
          total_documents: PAPERS,
          sections: documents.flatMap((document_id) =>
            ["Introduction", "Phase integral"].map((section_title) => ({
              schema_version: 1,
              document_id,
              section_id: "section".padEnd(32, "0"),
              section_title,
              section_path: [section_title],
              page_start: 3,
              page_end: 5,
              line_start: null,
              line_end: null,
              parse_quality: "clean_pdf",
              relative_path: `sources/${document_id}/${"x".repeat(80)}`,
              child_block_ids: ids(30),
              kb_scope: "global",
            })),
          ),
          conventions: Object.fromEntries(
            documents.map((document_id) => [
              document_id,
              { document_id, natural_units: true },
            ]),
          ),
        };
      }
      case "profiles":
        return { profiles: [{ profile_id: "local" }] };
      case "kb_stats":
        return { combined: { documents: PAPERS } };
      default:
        return { results: [] };
    }
  }

  test("the project status names the first documents and how to go on", async () => {
    const { use } = toolsWith(library);
    const status = await use("sci_project_status");
    expect(status.structuredContent).toMatchObject({
      doctor: { status: "ok" },
      kb_stats: { combined: { documents: PAPERS } },
      profiles: [{ profile_id: "local" }],
      total_documents: PAPERS,
      next_offset: 30,
    });
    expect(status.structuredContent.documents).toHaveLength(30);
    expect(status.structuredContent.documents[0]).toEqual({
      document_id: "paper-0",
      title: "Paper 0",
      doc_role: "paper",
      kb_scope: "global",
      block_count: 20,
    });
    expect(text(status).length).toBeLessThan(10_000);

    // Only the first page is about the state of the kernel.
    const last = await use("sci_project_status", { offset: 1230, limit: 5 });
    expect(Object.keys(last.structuredContent)).toEqual([
      "total_documents",
      "documents",
    ]);
    expect(last.structuredContent.documents).toHaveLength(4);
  });

  test("the project status says what does not work", async () => {
    const { use } = toolsWith(() => {
      throw new Error("MathSkillError: malformed document catalog");
    });
    const status = await use("sci_project_status");
    expect(status.structuredContent).toEqual({
      doctor: { status: "ok" },
      kb_stats: { error: "MathSkillError: malformed document catalog" },
      profiles: { error: "MathSkillError: malformed document catalog" },
      documents: { error: "MathSkillError: malformed document catalog" },
    });
  });

  test("cards, radar entries and outlines come in small pages", async () => {
    const { call, use } = toolsWith(library);
    const cards = await use("sci_cards", { query: "phase" });
    expect(call).toHaveBeenLastCalledWith(
      "cards",
      expect.objectContaining({ query: "phase", limit: 25, offset: 0 }),
      expect.anything(),
    );
    expect(cards.structuredContent).toMatchObject({
      total: 13_339,
      next_offset: 25,
    });
    expect(cards.structuredContent.cards[0]).toEqual({
      card_id: "card-0",
      document_id: "paper-1",
      section_title: "Phase integral",
      doc_role: "paper",
      origin_kind: "derived_heuristic",
      kb_scope: "global",
      mathematical_form: sentence,
      core_obstacle: sentence,
      transformation_effect: sentence,
      context_domains: ["strong_field_qed"],
      math_branches: ["33_special_functions"],
      techniques: ["stationary_phase"],
      anchor_block_ids: ids(5),
      anchor_count: 40,
    });

    const radar = await use("sci_radar_list", { offset: 25 });
    expect(radar.structuredContent).toMatchObject({
      total: 2000,
      next_offset: 50,
    });
    expect(radar.structuredContent.entries[0]).toEqual({
      radar_id: "radar-25",
      batch_id: "default",
      title: "Preprint 25",
      doc_role: "paper",
      page_count: 12,
      parse_quality: "clean_pdf",
      techniques: [],
      context_domains: ["plasma_physics"],
      kb_scope: "global",
      source: "incoming/25.pdf",
    });

    const outlines = await use("sci_sections");
    expect(outlines.structuredContent).toMatchObject({
      total_documents: PAPERS,
      next_offset: 3,
    });
    expect(outlines.structuredContent.documents).toHaveLength(3);
    expect(outlines.structuredContent.documents[0]).toEqual({
      document_id: "paper-0",
      kb_scope: "global",
      conventions: { document_id: "paper-0", natural_units: true },
      sections: ["Introduction", "Phase integral"].map((section_title) => ({
        section_title,
        page_start: 3,
        page_end: 5,
        parse_quality: "clean_pdf",
        block_ids: ids(3),
        block_count: 30,
      })),
    });

    for (const reply of [cards, radar, outlines])
      expect(text(reply).length).toBeLessThan(40_000);
  });

  test("no page is larger than its maximum", async () => {
    const { call, use } = toolsWith(library);
    for (const [name, limit] of [
      ["sci_project_status", 100],
      ["sci_cards", 50],
      ["sci_radar_list", 100],
      ["sci_sections", 10],
      ["sci_search", 20],
    ] as const) {
      await use(name, { query: "phase", limit: 100_000, offset: 1 });
      expect(call.mock.lastCall?.[1], name).toMatchObject({ limit });
    }
  });

  test("the model cannot point a tool at another library", async () => {
    const { call, use } = toolsWith(library, { globalKbRoot: undefined });
    for (const name of ["sci_search", "sci_route", "sci_ingest"]) {
      await use(name, {
        query: "phase",
        source: "a.pdf",
        project_root: "/elsewhere",
        global_kb_root: "/elsewhere",
      });
      expect(call.mock.lastCall?.[1], name).toMatchObject({
        project_root: PROJECT,
        global_kb_root: undefined,
      });
    }
  });
});

describe("a long task", () => {
  const job = (values: Partial<SciJobRecord> = {}): SciJobRecord => ({
    job_id: "scijob_1",
    kind: "radar_scan",
    project_root: "/library",
    title: "radar_scan",
    status: "running",
    started_at: "2026-12-17T00:00:00+00:00",
    elapsed_ms: 1000,
    cancel_requested: false,
    progress: { phase: "extracting", total: 2000, done: 100 },
    ...values,
  });
  const scan = { source: "/papers", batch_id: "incoming" };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("answers as soon as it has ended", async () => {
    const onEvent = vi.fn();
    let polls = 0;
    const { call, use } = toolsWith(
      (method) =>
        method === "job_submit" || ++polls < 3
          ? job()
          : job({
              status: "succeeded",
              result: {
                batch_id: "incoming",
                kb_scope: "global",
                scanned_files: 1988,
                failed: Array.from({ length: 12 }, (_, i) => ({
                  source: `/papers/${i}.pdf`,
                  error: "empty file",
                })),
              },
            }),
      { onEvent },
    );
    const reply = use("sci_radar_scan", scan);
    await vi.advanceTimersByTimeAsync(3_000);
    const { structuredContent } = await reply;
    expect(call.mock.calls[0]).toMatchObject([
      "job_submit",
      {
        kind: "radar_scan",
        source: path.resolve(PROJECT, "/papers"),
        batch_id: "incoming",
        scope: "global",
        global_kb_root: "/library",
        allowed_external_roots: [PROJECT],
      },
    ]);
    expect(structuredContent).toMatchObject({
      job_id: "scijob_1",
      status: "succeeded",
      result: { scanned_files: 1988, failed_count: 12 },
    });
    expect(structuredContent).not.toHaveProperty("note");
    expect(structuredContent.result.failed).toHaveLength(10);
    expect(onEvent.mock.calls.map(([type]) => type)).toEqual([
      "sci.radar.completed",
      "sci.task.finished",
    ]);
  });

  test("goes on in the background when it takes too long", async () => {
    const onEvent = vi.fn();
    let status: SciJobRecord["status"] = "running";
    const { use } = toolsWith(() => job({ status }), { onEvent });
    const reply = use("sci_card_extract", {});
    await vi.advanceTimersByTimeAsync(151_000);
    const { structuredContent } = await reply;
    expect(structuredContent).toMatchObject({
      job_id: "scijob_1",
      status: "running",
      progress: { done: 100 },
      note: expect.stringContaining("sci_job_status"),
    });
    expect(onEvent).not.toHaveBeenCalled();

    status = "succeeded";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onEvent).toHaveBeenCalledWith("sci.task.finished", {
      jobId: "scijob_1",
      kind: "radar_scan",
      status: "succeeded",
    });
  });

  test("is stopped when the tool call is aborted", async () => {
    let cancelled = false;
    const { call, use } = toolsWith((method) => {
      if (method === "job_cancel") cancelled = true;
      return job(cancelled ? { status: "cancelled" } : {});
    });
    const controller = new AbortController();
    const reply = expect(
      use("sci_radar_scan", scan, controller.signal),
    ).rejects.toThrow("aborted");
    await vi.advanceTimersByTimeAsync(2_500);
    controller.abort();
    await reply;
    expect(call).toHaveBeenCalledWith("job_cancel", { job_id: "scijob_1" });
  });

  test("reports why it failed", async () => {
    const { use } = toolsWith((method) =>
      method === "job_submit"
        ? job()
        : job({ status: "failed", error: "Radar source path does not exist" }),
    );
    const reply = expect(use("sci_radar_scan", scan)).rejects.toThrow(
      "Radar source path does not exist",
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await reply;
  });

  test("of the user cannot be stopped by the model", async () => {
    const answer = (method: string, params: Params) =>
      method === "job_submit" || params.job_id === "scijob_1"
        ? job({ cancel_requested: method === "job_cancel" })
        : job({
            job_id: String(params.job_id),
            kind: params.job_id === "scijob_sum" ? "compute" : "batch_ingest",
          });
    const { call, use } = toolsWith(answer);
    await expect(
      use("sci_job_status", { job_id: "scijob_import", cancel: true }),
    ).rejects.toThrow("literature panel");
    expect(call).not.toHaveBeenCalledWith("job_cancel", expect.anything());

    const started = use("sci_radar_scan", scan);
    await vi.advanceTimersByTimeAsync(151_000);
    await started;
    for (const job_id of ["scijob_1", "scijob_sum"]) {
      await use("sci_job_status", { job_id, cancel: true });
      expect(call).toHaveBeenLastCalledWith(
        "job_cancel",
        { job_id },
        expect.anything(),
      );
    }

    const reader = toolsWith(answer, { tier: "readonly" });
    await expect(
      reader.use("sci_job_status", { job_id: "scijob_sum", cancel: true }),
    ).rejects.toThrow("readonly");
  });

  test("shows up in the list next to the computations", async () => {
    const { use } = toolsWith((_method, params) => ({
      jobs:
        params.group === "library"
          ? [job({ started_at: "2026-12-17T00:00:02+00:00" })]
          : [
              job({
                job_id: "scijob_3",
                kind: "compute",
                started_at: "2026-12-17T00:00:03+00:00",
              }),
              job({
                job_id: "scijob_2",
                kind: "compute",
                started_at: "2026-12-17T00:00:01+00:00",
              }),
            ],
    }));
    const { structuredContent } = await use("sci_job_status");
    expect(
      structuredContent.jobs.map(({ job_id }: SciJobRecord) => job_id),
    ).toEqual(["scijob_3", "scijob_1", "scijob_2"]);
  });

  test("a computation too long for one tool call becomes a job", async () => {
    const { call, use } = toolsWith(() =>
      job({ kind: "compute", progress: undefined }),
    );
    for (const name of ["sci_compute", "sci_run_script"]) {
      const { structuredContent } = await use(name, {
        task: { operation: "simplify" },
        code: "print(1)",
        timeout: 280,
      });
      expect(call).toHaveBeenLastCalledWith(
        "job_submit",
        expect.objectContaining({
          timeout: 280,
          global_kb_root: "/library",
        }),
        expect.anything(),
      );
      expect(structuredContent).toMatchObject({
        status: "running",
        note: expect.stringContaining("sci_job_status"),
      });
    }
  });
});

test("figures too large for one answer are left out, not the answer", async () => {
  const image = { mime_type: "image/png", base64: "A".repeat(1_500_000) };
  const { use } = toolsWith(() => ({
    status: "success",
    run_id: "r1",
    stdout: "done",
    image_previews: [image, image, image],
  }));
  const reply = await use("sci_run_script", { code: "…" });
  expect(reply.content.filter((part) => part.type === "image")).toHaveLength(2);
  expect(reply.structuredContent).toMatchObject({ stdout: "done" });
  expect(JSON.stringify(reply).length).toBeLessThan(4 * 1024 * 1024);
});

test("a heat map too large for the model is left in the run archive", async () => {
  const plot = (points: number) => ({
    status: "success",
    run_id: "r1",
    run_path: "runs/r1.json",
    result: {
      plot_spec: {
        series: [{ data: Array(points).fill([0.1234567890123, 2, 3]) }],
      },
    },
  });
  const { use } = toolsWith((method) =>
    plot(method === "run_read" ? 14_400 : 1600),
  );
  const small = await use("sci_plot");
  expect(text(small)).toBe(JSON.stringify(plot(1600)));

  const large = JSON.parse(text(await use("sci_run_read", { run_id: "r1" })));
  expect(large).toMatchObject({ status: "success", run_path: "runs/r1.json" });
  expect(large.result.plot_spec).toContain("run archive");
});

describe("with the Python kernel", () => {
  const cleanups: Array<() => Promise<unknown>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function start() {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "ts-tools-")),
    );
    cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
    const kernel = new SciRuntimeManager();
    cleanups.push(() => kernel.stop());
    const projectRoot = path.join(root, "project");
    await fs.mkdir(path.join(projectRoot, "papers"), { recursive: true });
    await fs.writeFile(
      path.join(projectRoot, "papers", "damping.md"),
      "# Damping\n\n## Envelope\n\nThe amplitude decays as $e^{-\\gamma t}$.\n",
    );
    // The Host makes the folder of its library; the kernel makes none that is gone.
    const globalKbRoot = path.join(root, "library");
    await fs.mkdir(globalKbRoot);
    const provider = createSciToolProvider(
      kernel,
      context({ projectRoot, globalKbRoot }),
    );
    return {
      root,
      use: (name: string, args: Params = {}) =>
        provider.callTool(name, args) as Promise<ToolReply>,
    };
  }

  test("files of the project go into the global library and can be cited", async () => {
    const { use } = await start();
    const { structuredContent: ingested } = await use("sci_ingest", {
      source: "papers/damping.md",
    });
    expect(ingested).toMatchObject({ kb_scope: "global" });

    const found = await use("sci_search", { query: "amplitude decays" });
    const [block] = found.structuredContent.results;
    expect(block.kb_scope).toBe("global");
    const source_blocks = [block.block_id];
    const computed = await use("sci_compute", {
      task: {
        operation: "simplify",
        symbols: { x: {} },
        expression: "sin(x)**2 + cos(x)**2",
        source_blocks,
      },
    });
    expect(computed.structuredContent).toMatchObject({ status: "success" });
    const script = await use("sci_run_script", {
      code: "print(1 + 1)",
      source_blocks,
    });
    expect(script.structuredContent).toMatchObject({ status: "success" });

    const extracted = await use("sci_card_extract", {
      document_id: ingested.document_id,
    });
    expect(extracted.structuredContent).toMatchObject({
      status: "succeeded",
      result: { cards_created: expect.any(Number) },
    });
  }, 60_000);

  test("a folder of the project can be scanned for candidates", async () => {
    const { root, use } = await start();
    const scan = await use("sci_radar_scan", { source: "papers" });
    expect(scan.structuredContent).toMatchObject({
      status: "succeeded",
      result: { scanned_files: 1, kb_scope: "global" },
    });
    const { structuredContent } = await use("sci_radar_list");
    expect(structuredContent).toMatchObject({
      total: 1,
      entries: [{ source: path.join(root, "project", "papers", "damping.md") }],
    });
  }, 60_000);

  test("the figure of a background job is an image, not text", async () => {
    const { use } = await start();
    const { structuredContent: job } = await use("sci_run_script", {
      code: [
        "import matplotlib.pyplot as plt",
        "fig, ax = plt.subplots()",
        "ax.plot([0, 1], [0, 1])",
        "save_figure(fig, 'line')",
      ].join("\n"),
      async: true,
    });
    const report = () => use("sci_job_status", { job_id: job.job_id });
    await expect
      .poll(async () => (await report()).structuredContent.status, {
        timeout: 40_000,
      })
      .toBe("succeeded");
    const done = await report();
    expect(done.content.map((part) => part.type)).toEqual(["text", "image"]);
    expect(done.content[1]?.data?.length).toBeGreaterThan(1_000);
    expect(text(done).length).toBeLessThan(5_000);
    expect(done.structuredContent).toMatchObject({
      job_id: job.job_id,
      kind: "run_script",
      result: { status: "success" },
    });
  }, 60_000);

  test("a background computation that failed is reported as failed, with its reason", async () => {
    const { use } = await start();
    const { structuredContent: job } = await use("sci_run_script", {
      code: "raise RuntimeError('no convergence')",
      async: true,
    });
    const report = () => use("sci_job_status", { job_id: job.job_id });
    await expect
      .poll(async () => (await report()).structuredContent.status, {
        timeout: 40_000,
      })
      .toBe("failed");
    const outcome = { status: "failed", error: "RuntimeError: no convergence" };
    expect(await report()).toMatchObject({
      isError: true,
      structuredContent: {
        ...outcome,
        result: { status: "error", exit_code: 1, run_id: expect.any(String) },
      },
    });
    expect((await use("sci_job_status")).structuredContent.jobs).toEqual([
      expect.objectContaining(outcome),
    ]);
  }, 60_000);
});
