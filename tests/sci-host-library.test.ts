import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { readSourceFile } from "../src/renderer/sci/sourceFile.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { HostMethod, RunEvent } from "../src/shared/contracts.js";
import type {
  SciBlockRecord,
  SciCardPage,
  SciDocumentPage,
  SciJobRecord,
  SciRadarPage,
} from "../src/shared/sci-contracts.js";
import { writeFakeKernel } from "./sci-kernel-fixture.js";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startHost() {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-library-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const events: RunEvent[] = [];
  client.onEvent((event) => {
    if (event.type.startsWith("sci.")) events.push(event);
  });
  await client.connect();
  const ended = (job: SciJobRecord) =>
    expect
      .poll(
        async () =>
          (
            (await client.request("sciJobStatus", {
              jobId: job.job_id,
            })) as SciJobRecord
          ).status,
        { timeout: 60_000 },
      )
      .toMatch(/succeeded|failed|cancelled/)
      .then(
        () =>
          client.request("sciJobStatus", {
            jobId: job.job_id,
          }) as Promise<SciJobRecord>,
      );
  return { root, host, client, events, ended };
}

async function createProject(client: HostClient, rootPath: string) {
  await fs.mkdir(rootPath, { recursive: true });
  return (await client.request("createProject", { rootPath })) as {
    id: string;
  };
}

async function writePapers(directory: string, titles: string[]) {
  await fs.mkdir(directory, { recursive: true });
  for (const title of titles)
    await fs.writeFile(
      path.join(directory, `${title}.md`),
      [
        `# ${title}`,
        "",
        "## Phase integral",
        "",
        `The oscillatory integral for ${title} is regularised by a contour`,
        "deformation, so that the Bessel expansion $J_n(z)$ converges.",
        "",
        "$$ \\int_0^\\infty e^{-a x} J_0(b x) dx = \\frac{1}{\\sqrt{a^2+b^2}} $$",
        "",
      ].join("\n"),
    );
}

const finishedEvents = (events: RunEvent[], job: SciJobRecord) =>
  events.filter(
    (event) =>
      event.type === "sci.task.finished" && event.payload.jobId === job.job_id,
  );

describe("library requests without a project", () => {
  test("import, page, check, rebuild and scan in the background", async () => {
    const { root, client, events, ended } = await startHost();
    const papers = path.join(root, "papers");
    await writePapers(papers, ["Alpha Vortex", "Beta Vortex", "Gamma Photon"]);
    await fs.writeFile(path.join(papers, "broken.pdf"), "not a PDF");

    const started = (await client.request("sciBatchIngest", {
      sources: [papers],
    })) as SciJobRecord;
    expect(started).toMatchObject({
      job_id: expect.stringMatching(/^scijob_/),
      kind: "batch_ingest",
      status: expect.stringMatching(/queued|running/),
    });
    const imported = await ended(started);
    expect(imported).toMatchObject({
      status: "succeeded",
      progress: { total: 4, done: 4, ingested: 3, failed: 1 },
      result: {
        ingested_count: 3,
        failed_count: 1,
        cancelled: false,
        kb_scope: "global",
      },
    });

    // The kernel is asked about once a second, so the events follow the end of the job.
    await expect
      .poll(() => finishedEvents(events, started).length, { timeout: 10_000 })
      .toBe(1);
    expect(events.map(({ type, projectId }) => [type, projectId])).toEqual([
      ["sci.ingest.completed", undefined],
      ["sci.task.finished", undefined],
    ]);
    expect(events[0]?.payload).toMatchObject({
      batch: true,
      jobId: started.job_id,
      kbScope: "global",
      ingestedCount: 3,
      skippedCount: 0,
      failedCount: 1,
      cancelled: false,
      blocksAdded: imported.result?.blocks_added,
      cardsCreated: imported.result?.cards_created,
    });
    expect(events[1]?.payload).toEqual({
      jobId: started.job_id,
      kind: "batch_ingest",
      status: "succeeded",
    });

    const documents = (params: Record<string, unknown>) =>
      client.request("sciDocuments", params) as Promise<SciDocumentPage>;
    const all = await documents({});
    expect(all.total).toBe(3);
    expect(all.documents).toHaveLength(3);
    const second = await documents({ limit: 1, offset: 1 });
    expect(second.total).toBe(3);
    expect(second.documents).toEqual(all.documents.slice(1, 2));
    const matching = await documents({ query: "vortex ALPHA" });
    expect(matching.total).toBe(1);
    expect(matching.documents[0]?.title).toBe("Alpha Vortex");

    const cards = (await client.request("sciCards", {
      limit: 1,
      query: "photon",
    })) as SciCardPage;
    expect(cards.cards).toHaveLength(1);
    expect(cards.total).toBeGreaterThanOrEqual(1);
    const sections = (await client.request("sciSections", {
      limit: 2,
    })) as {
      sections: Array<{ document_id: string }>;
      total_documents: number;
    };
    expect(sections.total_documents).toBe(3);
    expect(
      new Set(sections.sections.map((section) => section.document_id)).size,
    ).toBe(2);

    const check = await ended(
      (await client.request("sciCheck", {})) as SciJobRecord,
    );
    expect(check).toMatchObject({
      kind: "check",
      status: "succeeded",
      result: { ok: true, issues: [] },
    });
    const rebuild = await ended(
      (await client.request("sciRebuild", {})) as SciJobRecord,
    );
    expect(rebuild).toMatchObject({
      kind: "rebuild",
      status: "succeeded",
      result: { ok: true, documents: 3 },
    });

    await client.request("sciUpdateExternalRoots", { roots: [papers] });
    const scan = await ended(
      (await client.request("sciRadarScan", {
        source: papers,
        batchId: "incoming",
      })) as SciJobRecord,
    );
    expect(scan).toMatchObject({ kind: "radar_scan", status: "succeeded" });
    const radar = (await client.request("sciRadarList", {
      batchId: "incoming",
      query: "beta",
    })) as SciRadarPage;
    expect(radar.total).toBe(1);
    expect(radar.entries[0]?.title).toContain("Beta");
    await expect
      .poll(() => events.at(-1)?.payload, { timeout: 10_000 })
      .toEqual({ jobId: scan.job_id, kind: "radar_scan", status: "succeeded" });
    expect(events.at(-2)).toMatchObject({
      type: "sci.radar.completed",
      payload: { batchId: "incoming", kbScope: "global" },
    });

    const { jobs } = (await client.request("sciJobStatus", {
      group: "library",
    })) as { jobs: SciJobRecord[] };
    expect(jobs.map((job) => job.job_id)).toEqual([
      scan.job_id,
      rebuild.job_id,
      check.job_id,
      started.job_id,
    ]);
    expect(jobs.some((job) => "result" in job)).toBe(false);
    for (const job of jobs) expect(finishedEvents(events, job)).toHaveLength(1);
  }, 120_000);

  test("a library folder the user chose is not made again once it is gone", async () => {
    const { root, client, ended } = await startHost();
    const chosen = path.join(root, "volume", "library");
    await fs.mkdir(chosen, { recursive: true });
    await client.request("setSetting", {
      key: "sciGlobalKbPath",
      value: chosen,
    });
    const papers = path.join(root, "papers");
    await writePapers(papers, ["Alpha Vortex"]);
    await ended(
      (await client.request("sciBatchIngest", {
        sources: [papers],
      })) as SciJobRecord,
    );
    expect(await client.request("sciKbStats", {})).toMatchObject({
      global: { documents: 1 },
    });

    // As when the disk of the library is disconnected while the application runs.
    await fs.rm(path.join(root, "volume"), { recursive: true });

    const gone = `The library folder does not exist: ${chosen}`;
    await expect(client.request("sciKbStats", {})).rejects.toThrow(gone);
    await expect(
      client.request("sciIngest", {
        source: path.join(papers, "Alpha Vortex.md"),
      }),
    ).rejects.toThrow(gone);
    expect(
      await ended(
        (await client.request("sciBatchIngest", {
          sources: [papers],
        })) as SciJobRecord,
      ),
    ).toMatchObject({ status: "failed", error: gone });
    await expect(fs.stat(path.join(root, "volume"))).rejects.toThrow("ENOENT");
  }, 120_000);

  test("a library folder typed in the settings is made when it is chosen, and only then", async () => {
    const { root, client } = await startHost();
    for (const name of ["HOME", "USERPROFILE"]) vi.stubEnv(name, root);
    const choose = (value: string) =>
      client.request("setSetting", { key: "sciGlobalKbPath", value });
    const chosen = path.join(root, "new", "library");
    expect(await choose("~/new/library")).toMatchObject({
      sciGlobalKbPath: chosen,
    });
    expect(await client.request("sciKbStats", {})).toMatchObject({
      global: { documents: 0 },
    });

    await fs.rm(path.join(root, "new"), { recursive: true });
    // The settings page saves all its fields, also those that did not change.
    await choose(chosen);
    await expect(fs.stat(path.join(root, "new"))).rejects.toThrow("ENOENT");

    await fs.writeFile(path.join(root, "file"), "");
    const impossible = path.join(root, "file", "library");
    await expect(choose(impossible)).rejects.toThrow(
      `The library folder cannot be made: ${impossible} (ENOTDIR)`,
    );
    await expect(choose("library")).rejects.toThrow(
      "The library folder needs its complete path: library",
    );
    expect(await client.request("sciDoctor", {})).toMatchObject({
      status: "success",
      sidecarReady: true,
      global_kb_root: chosen,
      global_kb_error: `The library folder does not exist: ${chosen}`,
    });
  }, 60_000);

  test("a setting of the kernel can be left empty, and emptied again", async () => {
    const { root, client } = await startHost();
    const set = (key: string, value: string) =>
      client.request("setSetting", { key, value });
    const library = path.join(root, "library");
    expect(await set("sciGlobalKbPath", library)).toMatchObject({
      sciGlobalKbPath: library,
    });
    // The settings page sends every field, as the user left it.
    for (const key of [
      "sciPythonPath",
      "sciEmbeddingProfile",
      "sciGlobalKbPath",
    ])
      expect(await set(key, "")).not.toHaveProperty(key);
    await expect(set("language", "")).rejects.toThrow(
      "value must be a non-empty string",
    );
  });

  test("stop a waiting import without touching the library", async () => {
    const { root, client, events, ended } = await startHost();
    await writePapers(path.join(root, "a"), ["First"]);
    await writePapers(path.join(root, "b"), ["Second"]);
    const first = (await client.request("sciBatchIngest", {
      sources: [path.join(root, "a")],
    })) as SciJobRecord;
    const second = (await client.request("sciBatchIngest", {
      sources: [path.join(root, "b")],
    })) as SciJobRecord;
    expect(second.status).toBe("queued");
    expect(
      await client.request("sciJobCancel", { jobId: second.job_id }),
    ).toMatchObject({ job_id: second.job_id, cancel_requested: true });

    expect((await ended(first)).status).toBe("succeeded");
    const cancelled = await ended(second);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.result).toBeUndefined();
    await expect
      .poll(() => finishedEvents(events, second), { timeout: 10_000 })
      .toMatchObject([{ payload: { status: "cancelled" } }]);
    expect(
      events
        .filter((event) => event.type === "sci.ingest.completed")
        .map((event) => event.payload.jobId),
    ).toEqual([first.job_id]);
    const { total } = (await client.request(
      "sciDocuments",
      {},
    )) as SciDocumentPage;
    expect(total).toBe(1);
  }, 120_000);
});

test("a project's computations and reviews cite the global library", async () => {
  const { root, host, client, ended } = await startHost();
  await writePapers(path.join(root, "papers"), ["Cited Paper"]);
  await ended(
    (await client.request("sciBatchIngest", {
      sources: [path.join(root, "papers")],
    })) as SciJobRecord,
  );
  const project = await createProject(client, path.join(root, "project"));
  const { results } = (await client.request("sciSearch", {
    projectId: project.id,
    query: "oscillatory integral",
  })) as { results: SciBlockRecord[] };
  const block = results[0]!;
  expect(block.kb_scope).toBe("global");
  const citing = {
    operation: "simplify",
    symbols: { x: {} },
    expression: "sin(x)**2 + cos(x)**2",
    source_blocks: [block.block_id],
  };

  expect(
    await client.request("sciCompute", { projectId: project.id, task: citing }),
  ).toMatchObject({ status: "success" });
  expect(
    await client.request("sciPlot", {
      projectId: project.id,
      task: {
        symbols: { x: { real: true } },
        variable: "x",
        range: [0, 1],
        expression: "x",
        render_image: false,
        source_blocks: [block.block_id],
      },
    }),
  ).toMatchObject({ status: "success" });
  expect(
    await client.request("sciRunScript", {
      projectId: project.id,
      code: "print(1 + 1)",
      sourceBlocks: [block.block_id],
    }),
  ).toMatchObject({ status: "success" });
  const job = await ended(
    (await client.request("sciJobSubmit", {
      projectId: project.id,
      kind: "compute",
      task: citing,
    })) as SciJobRecord,
  );
  expect(job).toMatchObject({ status: "succeeded" });

  await client.request("sciReviewSignoff", {
    projectId: project.id,
    blockId: block.block_id,
    kind: "transcription",
    status: "checked",
    scope: "The displayed integral",
    evidence: "Compared with the paper",
  });
  // The review belongs to the library that holds the paper, so every project sees it.
  const other = await createProject(client, path.join(root, "other"));
  for (const { id: projectId } of [project, other])
    expect(
      await client.request("sciReviewList", {
        projectId,
        blockId: block.block_id,
      }),
    ).toMatchObject({ reviews: [{ block_id: block.block_id }] });

  // A review that cannot be read is named, so that its block does not pass for one without reviews.
  const reviews = path.join(host.dataDir, "sci-global-kb", "catalog/reviews");
  const [file] = await fs.readdir(reviews);
  await fs.truncate(path.join(reviews, file!), 120);
  const damaged = `catalog/reviews/${file}`;
  expect(
    await client.request("sciReviewList", { projectId: project.id }),
  ).toMatchObject({ reviews: [], unreadable: [{ file: damaged }] });
  expect(
    await client.request("sciShow", {
      projectId: project.id,
      blockId: block.block_id,
    }),
  ).toMatchObject({ review_events: [], unreadable_reviews: [damaged] });
}, 120_000);

describe("with a kernel that", () => {
  const submitted = `{ job_id: "scijob_1", kind: params.kind, project_root: "/kb", status: "running", started_at: "", elapsed_ms: 0 }`;

  async function startWith(onRequest: string) {
    const context = await startHost();
    const kernel = await writeFakeKernel(
      path.join(context.root, "kernel"),
      onRequest,
    );
    await context.client.request("setSetting", {
      key: "sciPythonPath",
      value: kernel,
    });
    const note = async (name: string) =>
      JSON.parse(
        await fs.readFile(path.join(path.dirname(kernel), name), "utf8"),
      ) as Record<string, unknown>;
    return { ...context, note };
  }

  test("sees every request: pages are bounded and other projects stay out", async () => {
    const { root, client, note, host } = await startWith(
      `write(method, JSON.stringify(params)); reply(method === "job_submit" ? ${submitted} : {})`,
    );
    const project = await createProject(client, path.join(root, "project"));
    const library = path.join(host.dataDir, "sci-global-kb");
    const asked = async (
      method: Parameters<HostClient["request"]>[0],
      params: Record<string, unknown>,
      kernelMethod: string,
    ) => {
      await client.request(method, params);
      return note(kernelMethod);
    };

    for (const [method, kernelMethod, limit] of [
      ["sciDocuments", "documents", 100],
      ["sciCards", "cards", 100],
      ["sciRadarList", "radar_list", 100],
      ["sciSections", "sections", 5],
    ] as const) {
      const maximum = method === "sciSections" ? 50 : 500;
      expect(await asked(method, {}, kernelMethod)).toEqual({
        global_kb_root: library,
        auto_init: true,
        limit,
        offset: 0,
      });
      expect(
        await asked(
          method,
          { projectId: project.id, limit: maximum, offset: 700 },
          kernelMethod,
        ),
      ).toMatchObject({
        project_root: path.join(root, "project"),
        limit: maximum,
        offset: 700,
      });
      for (const page of [
        { limit: 0 },
        { limit: maximum + 1 },
        { limit: 1.5 },
        { offset: -1 },
      ])
        await expect(client.request(method, page)).rejects.toThrow(
          "Invalid parameter",
        );
    }
    expect(
      await asked("sciCards", { documentId: "p", query: "a b" }, "cards"),
    ).toMatchObject({ document_id: "p", query: "a b" });

    // Whatever is written without naming a library goes to the global one.
    expect(
      await asked(
        "sciBatchIngest",
        { projectId: project.id, scope: "federated", sources: ["/papers"] },
        "job_submit",
      ),
    ).toMatchObject({ kind: "batch_ingest", scope: "global" });
    expect(
      await asked(
        "sciRebuild",
        { projectId: project.id, scope: "project" },
        "job_submit",
      ),
    ).toMatchObject({ kind: "rebuild", scope: "project" });
    const extract = await asked(
      "sciCardExtract",
      { projectId: project.id, scope: "federated" },
      "job_submit",
    );
    expect(extract).toMatchObject({ kind: "card_extract" });
    expect(extract).not.toHaveProperty("scope");

    expect(
      await asked("sciJobStatus", { group: "library" }, "job_status"),
    ).toMatchObject({ group: "library", global_kb_root: library });
    expect(
      await asked("sciJobCancel", { jobId: "scijob_1" }, "job_cancel"),
    ).toMatchObject({ job_id: "scijob_1" });
  }, 30_000);

  test("is not asked to scan a folder that is not authorized", async () => {
    const { root, client, note, host } = await startWith(
      `write(method, JSON.stringify(params)); reply(method === "job_submit" ? ${submitted} : {})`,
    );
    const papers = path.join(root, "papers");
    await fs.mkdir(path.join(root, "papers-2"), { recursive: true });
    await fs.mkdir(papers);

    for (const source of [papers, path.join(root, "papers-2")]) {
      const refused = await client
        .request("sciRadarScan", { source })
        .catch((reason: Error) => reason);
      expect((refused as Error).message).toContain("+ 授权目录");
      expect((refused as Error).message).toContain("+ Authorize folder");
      await client.request("sciUpdateExternalRoots", { roots: [papers] });
    }
    await expect(note("job_submit")).rejects.toThrow("ENOENT");

    for (const source of [
      papers,
      path.join(papers, "2024"),
      // The kernel says of a folder that does not exist that it does not exist.
      path.join(root, "missing"),
      path.join(host.dataDir, "sci-global-kb", "inbox"),
      "inbox",
    ]) {
      await client.request("sciRadarScan", { source });
      expect(await note("job_submit")).toMatchObject({
        kind: "radar_scan",
        source,
        allowed_external_roots: [papers],
      });
    }
  }, 30_000);

  test("is never asked to do what cannot work", async () => {
    const { client, note } = await startWith(
      `write("asked", JSON.stringify(method)); reply({})`,
    );
    for (const [method, params, message] of [
      ["sciBatchIngest", { sources: [] }, "At least one file or folder path"],
      ["sciBatchIngest", {}, "At least one file or folder path"],
      ["sciBatchIngest", { sources: ["/a"], docRole: "novel" }, "docRole"],
      ["sciBatchIngest", { sources: ["/a"], scope: "project" }, "projectId"],
      ["sciRadarScan", {}, "source"],
      ["sciRadarScan", { source: "/a", batchId: "two words" }, "batchId"],
      ["sciCardExtract", { documentId: "../a" }, "documentId"],
      ["sciCheck", { scope: "everything" }, "scope"],
      ["sciEmbed", {}, "profileId"],
      ["sciEmbed", { profileId: "p", target: "papers" }, "target"],
      ["sciJobSubmit", { kind: "batch_ingest" }, "kind"],
      ["sciJobStatus", { group: "everything" }, "group"],
      ["sciJobCancel", {}, "jobId"],
    ] as const) {
      const error = await client
        .request(method, params)
        .then(() => undefined)
        .catch((reason: Error) => reason);
      expect(error?.message, method).toContain(message);
      if (method !== "sciJobStatus")
        expect(error?.message, method).toContain('"not_started"');
    }
    await expect(note("asked")).rejects.toThrow("ENOENT");
  }, 30_000);

  test.each([
    ["dies", "process.exit(9)", "code=9"],
    [
      "has forgotten the task",
      'fail("Unknown scientific job_id: scijob_1")',
      "Unknown scientific job_id",
    ],
  ])(
    "%s reports the task as failed once",
    async (_what, then, message) => {
      const { client, events } = await startWith(`
        if (method === "job_submit") reply(${submitted});
        else if (count === 1) reply({ ...${submitted}, kind: "batch_ingest" });
        else ${then}`);
      const job = (await client.request("sciBatchIngest", {
        sources: ["/papers"],
      })) as SciJobRecord;
      await expect
        .poll(() => events.length, { timeout: 10_000 })
        .toBeGreaterThan(0);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "sci.task.finished",
        payload: {
          jobId: job.job_id,
          kind: "batch_ingest",
          status: "failed",
          error: expect.stringContaining(message),
          lost: true,
        },
      });
    },
    30_000,
  );

  test("cannot read the reviews does not look like a library without any", async () => {
    const { root, client } = await startWith(
      `method === "reviews_list" ? fail("Cannot read JSON") : reply({})`,
    );
    const project = await createProject(client, path.join(root, "project"));
    await expect(
      client.request("sciReviewList", { projectId: project.id }),
    ).rejects.toThrow("Cannot read JSON");
  }, 30_000);

  test("may draw figures that are too large for one answer", async () => {
    const { root, client } = await startWith(`
      const large = "A".repeat(2_700_000);
      const result = {
        status: "success",
        run_id: "r1",
        preview_png_base64: large,
        image_previews: [{ base64: large }, { base64: large }],
      };
      reply(method === "job_status" ? { job_id: "scijob_1", status: "succeeded", result } : result)`);
    const project = await createProject(client, path.join(root, "project"));
    const answer = { status: "success", run_id: "r1" };
    for (const [method, params] of [
      ["sciCompute", { task: {} }],
      ["sciPlot", { task: {} }],
      ["sciRunScript", { code: "draw()" }],
    ] as const)
      expect(
        await client.request(method, { projectId: project.id, ...params }),
        method,
      ).toEqual(answer);
    expect(
      await client.request("sciJobStatus", { jobId: "scijob_1" }),
    ).toMatchObject({ status: "succeeded", result: answer });
  }, 30_000);

  test("is busy does not hold up the end of the Host", async () => {
    const { root, host, client, events } = await startWith(`
      if (method === "job_submit" || method === "job_status") reply(${submitted})`);
    const project = await createProject(client, path.join(root, "project"));
    await client.request("sciRebuild", {});
    const computation = expect(
      client.request("sciRunScript", {
        projectId: project.id,
        code: "while True: pass",
      }),
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const started = Date.now();
    await host.stop();
    expect(Date.now() - started).toBeLessThan(5_000);
    await computation;
    expect(events).toEqual([]);
  }, 30_000);
});

describe("a file of a library", () => {
  test("can be read however large it is", async () => {
    const { root, host, client } = await startHost();
    const project = await createProject(client, path.join(root, "project"));
    const paper = randomBytes(7_000_001);
    const figure = randomBytes(1_000);
    const library = path.join(host.dataDir, "sci-global-kb");
    for (const [file, content] of [
      [path.join(library, "sources", "paper.pdf"), paper],
      [path.join(root, "project", "runs", "plots", "r1.png"), figure],
      [path.join(library, "sources", "paper.tex"), "\\section{Phase}"],
      [path.join(root, "secret.pdf"), "secret"],
    ] as const) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    await fs.symlink(
      path.join(root, "secret.pdf"),
      path.join(library, "sources", "link.pdf"),
    );
    const read = (relativePath: string) =>
      readSourceFile(
        (method, params) => client.request(method as HostMethod, params),
        {
          projectId: project.id,
          relativePath,
        },
      );

    const pdf = await read("sources/paper.pdf");
    expect(pdf).toMatchObject({
      kb_scope: "global",
      mime_type: "application/pdf",
      bytes: paper.length,
    });
    expect(paper.equals(Buffer.from(pdf.base64 ?? "", "base64"))).toBe(true);
    const png = await read("runs/plots/r1.png");
    expect(png).toMatchObject({ kb_scope: "project", mime_type: "image/png" });
    expect(png.base64).toBe(figure.toString("base64"));
    expect(await read("sources/paper.tex")).toMatchObject({
      mime_type: "text/plain",
      text: "\\section{Phase}",
    });
    for (const outside of [
      "../secret.pdf",
      path.join(root, "secret.pdf"),
      "sources/link.pdf",
      "sources/missing.pdf",
      "sources",
    ])
      await expect(read(outside), outside).rejects.toThrow(
        "Source file not found",
      );
  }, 30_000);
});
