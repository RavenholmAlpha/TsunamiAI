import { describe, expect, it } from "vitest";
import { normalizeSciPlotSpec } from "../src/shared/sci-plot-normalize.js";

describe("normalizeSciPlotSpec", () => {
  it("normalizes parallel x/y series arrays emitted by LLMs without crashing", () => {
    const spec = normalizeSciPlotSpec({
      title: "Vortex mode spectrum",
      xAxis: "p_perp",
      yAxis: { label: "log10(|M|)", scale: "linear" },
      series: [
        {
          name: "l_g=0, l'=2",
          x: [0.02, 0.08, 0.14],
          y: [-17.808, -16.108, -15.21],
        },
        {
          name: "l_g=1, l'=1",
          x: [0.02, 0.08, 0.14],
          y: [-15.748, -14.316, -13.602],
        },
      ],
    });
    expect(spec).toBeDefined();
    expect(spec?.xAxis?.label).toBe("p_perp");
    expect(spec?.yAxis?.scale).toBe("value");
    expect(spec?.series).toHaveLength(2);
    expect(spec?.series[0]?.data).toEqual([
      [0.02, -17.808],
      [0.08, -16.108],
      [0.14, -15.21],
    ]);
  });

  it("normalizes object points, 1D arrays with shared x, and Matplotlib C0..C9 colors", () => {
    const spec = normalizeSciPlotSpec({
      title: "Mathieu eigenvalues",
      x: [0, 0.5, 1],
      series: [
        { name: "a0", color: "C0", data: [0, -0.12, -0.45] },
        {
          name: "b1",
          color: "C1",
          data: [
            { x: 0, y: 1 },
            { x: 0.5, y: 1.46 },
            { x: 1, y: 1.85 },
          ],
        },
      ],
    });
    expect(spec).toBeDefined();
    expect(spec?.series[0]?.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(spec?.series[1]?.color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(spec?.series[0]?.data).toEqual([
      [0, 0],
      [0.5, -0.12],
      [1, -0.45],
    ]);
    expect(spec?.series[1]?.data).toEqual([
      [0, 1],
      [0.5, 1.46],
      [1, 1.85],
    ]);
  });

  it("returns undefined instead of throwing when series lack plottable data", () => {
    expect(
      normalizeSciPlotSpec({
        title: "Broken plot",
        series: [{ name: "missing data" }, null, { name: "bad", data: "oops" }],
      }),
    ).toBeUndefined();
    expect(normalizeSciPlotSpec(null)).toBeUndefined();
    expect(normalizeSciPlotSpec({ series: [] })).toBeUndefined();
  });
});
