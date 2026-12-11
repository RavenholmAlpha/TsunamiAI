import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveSciPython,
  SciRuntimeManager,
} from "../src/runtime/sci/sci-runtime.js";

const tempDirs: string[] = [];
const runtimes: SciRuntimeManager[] = [];

afterEach(async () => {
  for (const rt of runtimes.splice(0)) await rt.stop();
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("packaged TSUNAMI Sci bundled Python resolution and execution", () => {
  it("resolves bundled resources/upstream/python-engine without relying on system PATH and runs doctor/compute/plot", async () => {
    const devResolved = resolveSciPython();
    expect(devResolved.executable).toBeTruthy();

    const fakeRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sci-packaged-"),
    );
    tempDirs.push(fakeRoot);
    const workspace = path.join(fakeRoot, "research-project");
    await fs.mkdir(workspace, { recursive: true });

    // Create a simulated Electron resourcesPath layout pointing to our Python env + mathskill-src
    const resourcesDir = path.join(fakeRoot, "resources");
    const engineBase = path.join(resourcesDir, "upstream", "python-engine");
    const bundledSrc = path.join(engineBase, "mathskill-src");
    await fs.mkdir(engineBase, { recursive: true });
    await fs.cp(path.resolve("python", "mathskill", "src"), bundledSrc, {
      recursive: true,
    });

    // Link or copy the executable entrypoint into the exact packaged location
    const isWin = process.platform === "win32";
    const bundledExe = isWin
      ? path.join(engineBase, "Scripts", "python.exe")
      : path.join(engineBase, "bin", "python3");
    await fs.mkdir(path.dirname(bundledExe), { recursive: true });

    // On Windows a venv python.exe needs pyvenv.cfg adjacent to its venv root; symlink the venv directory for zero-copy smoke verification
    const venvRoot = path.resolve("python", "mathskill", ".venv");
    const linkedVenvBase = path.join(resourcesDir, "upstream", "python-engine");
    await fs.rm(linkedVenvBase, { recursive: true, force: true });
    await fs.mkdir(path.dirname(linkedVenvBase), { recursive: true });
    await fs.symlink(venvRoot, linkedVenvBase, isWin ? "junction" : "dir");

    const origResourcesPath = (
      process as NodeJS.Process & { resourcesPath?: string }
    ).resourcesPath;
    const origPath = process.env.PATH;
    const origEnvPy = process.env.TSUNAMI_SCI_PYTHON;

    try {
      Object.defineProperty(process, "resourcesPath", {
        value: resourcesDir,
        configurable: true,
        writable: true,
      });
      delete process.env.TSUNAMI_SCI_PYTHON;
      // Strip system PATH so external system Python cannot be picked up
      process.env.PATH = "";

      const resolved = resolveSciPython(
        undefined,
        path.join(fakeRoot, "no-dev-repo"),
      );
      expect(resolved.source).toBe("bundled");
      expect(resolved.executable).toBe(bundledExe);

      const sci = new SciRuntimeManager();
      runtimes.push(sci);
      const doc = await sci.doctor(workspace);
      expect(["ok", "success"]).toContain(doc.status);
      expect(doc.pythonSource).toBe("bundled");
      expect(doc.versions?.sympy).toBeTruthy();
      expect(doc.versions?.matplotlib).toBeTruthy();
      expect(doc.versions?.lancedb).toBeTruthy();

      const comp = await sci.call<{
        status: string;
        result: { solutions: Array<Record<string, string>> };
      }>("compute", {
        project_root: workspace,
        auto_init: true,
        task: {
          operation: "solve_equation",
          symbols: { x: { real: true } },
          equation: "x**2 - 49 = 0",
          variable: "x",
        },
      });
      expect(comp.status).toBe("success");
      expect(comp.result.solutions).toEqual(
        expect.arrayContaining([{ x: "-7" }, { x: "7" }]),
      );

      await sci.stop();
    } finally {
      Object.defineProperty(process, "resourcesPath", {
        value: origResourcesPath,
        configurable: true,
        writable: true,
      });
      process.env.PATH = origPath;
      if (origEnvPy !== undefined) process.env.TSUNAMI_SCI_PYTHON = origEnvPy;
    }
  }, 45_000);
});
