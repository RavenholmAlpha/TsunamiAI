import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkstationTreeChart } from "../src/renderer/WorkstationTreeChart.js";
import { buildWorkstationCanvas } from "../src/renderer/workstationCanvas.js";
import type { Workstation } from "../src/runtime/workstations.js";

const desk: Workstation = {
  sessionId: "s1",
  title: "Build memory graph",
  projectId: "p1",
  projectName: "Tsunami",
  projectRoot: "C:/Tsunami",
  status: "running",
  mode: "execute",
  isChild: false,
  live: true,
  locks: [],
  results: 0,
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("workstation relationship chart", () => {
  it("labels the relationship and keeps a labelled navigation combobox", () => {
    const html = renderToStaticMarkup(
      <WorkstationTreeChart
        canvas={buildWorkstationCanvas([desk])}
        projectName="Tsunami"
        title="Agent relationships"
        relationLabel="Line = dispatched sub-agent"
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Agent relationships");
    expect(html).toContain("Line = dispatched sub-agent");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Agent relationships"');
    expect(html).not.toContain("<select");
  });

  it("shows the selected agent in the navigation control", () => {
    const html = renderToStaticMarkup(
      <WorkstationTreeChart
        canvas={buildWorkstationCanvas([desk])}
        projectName="Tsunami"
        title="Agent relationships"
        relationLabel="Line = dispatched sub-agent"
        selectedId="s1"
        onSelect={() => {}}
      />,
    );
    expect(html).toContain("Build memory graph");
  });
});
