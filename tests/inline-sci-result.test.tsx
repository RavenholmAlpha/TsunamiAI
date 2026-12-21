import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, test } from "vitest";
import {
  InlineSciToolResult,
  parseInlineSciResult,
} from "../src/renderer/sci/InlineSciToolResult.js";
import type { SciRuntimeManager } from "../src/runtime/sci/sci-runtime.js";
import { createSciToolProvider } from "../src/runtime/sci/sci-tools.js";

// The tools refuse a project whose folder is not there.
const project = fs.mkdtempSync(path.join(os.tmpdir(), "ts-"));
afterAll(() => fs.rmSync(project, { recursive: true, force: true }));

/** The card of the conversation for a sci_plot call whose kernel answers with a heat map of that size. */
async function cardOfHeatMap(side: number, language: "zh-CN" | "en-US") {
  const axis = Array.from({ length: side }, (_, index) => index / side);
  const kernel = {
    stopped: false,
    call: async () => ({
      status: "success",
      run_id: "run-heat",
      run_path: "runs/run-heat.json",
      scientific_status: "computed_not_independently_validated",
      result: {
        plot_spec: {
          title: "W(xi, chi)",
          chartType: "heatmap",
          series: [
            {
              name: "W",
              data: axis.flatMap((x) => axis.map((y) => [x, y, x * y])),
            },
          ],
        },
      },
    }),
  } as unknown as SciRuntimeManager;
  const tools = createSciToolProvider(kernel, {
    projectId: "project",
    projectRoot: project,
    sessionId: "session",
    runId: "run",
    tier: "full",
  });
  const reply = (await tools.callTool("sci_plot", {})) as {
    content: Array<{ text?: string }>;
  };
  // The conversation keeps the text of the answer.
  const kept = reply.content.map((part) => part.text ?? "").join("");
  const summary = parseInlineSciResult("sci_plot", kept);
  if (!summary) throw new Error("the conversation shows no card");
  return renderToStaticMarkup(
    <InlineSciToolResult summary={summary} language={language} />,
  );
}

test("a plot too large for the conversation says where its chart is", async () => {
  const small = await cardOfHeatMap(20, "zh-CN");
  expect(small).toContain("sci-chart");
  expect(small).not.toContain("留档");

  const large = await cardOfHeatMap(80, "zh-CN");
  expect(large).not.toContain("sci-chart");
  expect(large).toContain("run-heat");
  expect(large).toContain(
    "图表数据太大，没有随对话保存；完整的图在这次计算的留档里，可在绘图台查看。",
  );
  expect(await cardOfHeatMap(80, "en-US")).toContain(
    "The chart data was too large to keep in the conversation; the archived run has the whole chart, see it in Compute &amp; Plot.",
  );
});
