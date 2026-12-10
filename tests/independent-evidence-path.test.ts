import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  independentEvidencePath,
  independentEvidenceRunDirectory,
} from "./independent-evidence-path.js";

describe("isolated independent evidence routing", () => {
  it("creates a unique per-process run directory under the repair output root", () => {
    const root = path.resolve(
      "output/quality-repair-round2/independent-evidence",
    );
    const run = independentEvidenceRunDirectory();
    const relative = path.relative(root, run);
    expect(
      relative && !relative.startsWith("..") && !path.isAbsolute(relative),
    ).toBe(true);
    expect(independentEvidencePath("ui", "layout.json")).toBe(
      path.join(run, "ui", "layout.json"),
    );
  });
  it("rejects traversal and every normalized frozen output path", () => {
    expect(() =>
      independentEvidencePath(
        "..",
        "..",
        "..",
        "maturity-independent",
        "bad.json",
      ),
    ).toThrow("escapes its run directory");
    expect(() =>
      independentEvidencePath(
        path.resolve("output/maturity-independent/desktop-cancel.json"),
      ),
    ).toThrow("escapes its run directory");
  });
});
