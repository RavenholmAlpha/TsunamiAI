import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { MAX_HOST_RESPONSE_BYTES, RuntimeHost } from "../src/runtime/host.js";
import type { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";
import type {
  SciReportFigure,
  SciSolveReport,
} from "../src/shared/sci-report-contracts.js";

const cleanups: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A real Host with a project, and the report tools of a run in it. */
async function fixture() {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ts-export-")),
  );
  cleanups.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  cleanups.push(() => host.stop());
  const client = new HostClient(host.dataDir);
  cleanups.push(async () => client.close());
  const projectRoot = path.join(root, "project");
  await fs.mkdir(projectRoot);
  const project = (await client.request("createProject", {
    rootPath: projectRoot,
  })) as { id: string };
  const provider = createSciToolProvider({} as unknown as SciRuntimeManager, {
    projectId: project.id,
    projectRoot,
    sessionId: "sess_export",
    runId: "run_export",
    tier: "full",
  });
  return { client, project, projectRoot, provider };
}

test("exports a report whose page is larger than an answer of the Host may be", async () => {
  const { client, project, projectRoot, provider } = await fixture();

  // One step of 200 000 characters with some 6000 formulas, as the model writes it.
  const init = (await provider.callTool("sci_report_init", {
    title: "圆偏振场中的谐波率",
    question: "求 $W_n$。",
  })) as { structuredContent: { report_id: string } };
  const reportId = init.structuredContent.report_id;
  const sentence =
    "由 Jacobi–Anger 展开 $e^{-iz\\sin\\phi}=\\sum_n J_n(z)e^{-in\\phi}$ 可知第 $n$ 次谐波满足 $q+nk=q'+k'$。\n\n";
  await provider.callTool("sci_report_upsert_step", {
    step_id: "step-001",
    title: "长推导",
    method_choice_reason: "逐项展开。",
    derivation_markdown: `${sentence.repeat(Math.ceil(200_000 / sentence.length))}END-OF-STEP`,
  });

  const exported = (await client.request("sciReportExportHtml", {
    projectId: project.id,
    reportId,
  })) as { absolutePath: string; relativePath: string; bytes: number };
  // The window gets where the page is and how large, not the page.
  expect(exported).toEqual({
    ok: true,
    reportId,
    format: "html",
    absolutePath: path.join(projectRoot, exported.relativePath),
    relativePath: expect.stringMatching(
      new RegExp(`^runs/reports/${reportId}/[^/]+\\.html$`),
    ),
    bytes: expect.any(Number),
  });
  expect(exported.bytes).toBeGreaterThan(MAX_HOST_RESPONSE_BYTES);
  const page = await fs.readFile(exported.absolutePath, "utf8");
  expect(Buffer.byteLength(page)).toBe(exported.bytes);
  expect(page).toContain("END-OF-STEP");
  expect(page.endsWith("</html>")).toBe(true);
}, 60_000);

test("opens a report with more plots than an answer of the Host may carry", async () => {
  const { client, project, projectRoot, provider } = await fixture();
  const init = (await provider.callTool("sci_report_init", {
    title: "三个谱",
    question: "画出三个二维谱。",
  })) as { structuredContent: { report_id: string } };
  const reportId = init.structuredContent.report_id;
  // As large as the spectra of a computation are: every point with 17 digits.
  const size = 120;
  const data = Array.from({ length: size * size }, (_, index) => [
    (index % size) / 7,
    Math.floor(index / size) / 7,
    Math.exp(-index / 999),
  ]);
  await fs.mkdir(path.join(projectRoot, "runs"), { recursive: true });
  const runs = ["spectrum-1", "spectrum-2", "spectrum-3"];
  for (const run of runs) {
    await fs.writeFile(
      path.join(projectRoot, "runs", `${run}.json`),
      JSON.stringify({
        task: { title: run },
        result: {
          status: "success",
          plot_specs: [
            {
              title: run,
              chartType: "heatmap",
              series: [{ name: "W", type: "heatmap", data }],
            },
          ],
        },
      }),
    );
    // The second time it is a correction, which keeps what was there before.
    for (const reason of ["积分。", "重算。"])
      await provider.callTool("sci_report_upsert_step", {
        step_id: run,
        title: run,
        method_choice_reason: reason,
        run_ids: [run],
      });
  }

  const { report } = (await client.request("sciReportRead", {
    projectId: project.id,
    reportId,
  })) as { report: SciSolveReport };
  const figures = report.steps.flatMap((step) => step.figures ?? []);
  expect(figures.map(({ runId }) => runId)).toEqual(runs);
  // The window asks for what did not fit.
  const asked = figures.filter(({ plotSpec }) => !plotSpec);
  expect(asked.length).toBeGreaterThan(0);
  for (const { figureId, plotOmitted } of figures) {
    const { figure } = (await client.request("sciReportFigure", {
      projectId: project.id,
      reportId,
      figureId,
    })) as { figure: SciReportFigure };
    expect(figure.plotSpec?.series[0]?.data).toHaveLength(data.length);
    expect(Boolean(plotOmitted)).toBe(
      asked.some((left) => left.figureId === figureId),
    );
  }
  await expect(
    client.request("sciReportFigure", {
      projectId: project.id,
      reportId,
      figureId: "spectrum-9-fig-1",
    }),
  ).rejects.toThrow("Figure not found: spectrum-9-fig-1");
}, 60_000);
