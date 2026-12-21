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

    // Simulate the installed layout: the venv's files next to a real copy of the
    // kernel sources. pyvenv.cfg has to be adjacent to the linked executables.
    const resourcesDir = path.join(fakeRoot, "resources");
    const engineBase = path.join(resourcesDir, "upstream", "python-engine");
    const bundledSrc = path.join(engineBase, "mathskill-src");
    await fs.cp(path.resolve("python", "mathskill", "src"), bundledSrc, {
      recursive: true,
      filter: (source) => path.basename(source) !== "__pycache__",
    });
    const isWin = process.platform === "win32";
    const venvRoot = path.resolve("python", "mathskill", ".venv");
    for (const name of isWin ? ["Scripts", "Lib"] : ["bin", "lib"])
      await fs.symlink(
        path.join(venvRoot, name),
        path.join(engineBase, name),
        isWin ? "junction" : "dir",
      );
    await fs.copyFile(
      path.join(venvRoot, "pyvenv.cfg"),
      path.join(engineBase, "pyvenv.cfg"),
    );
    const bundledExe = isWin
      ? path.join(engineBase, "Scripts", "python.exe")
      : path.join(engineBase, "bin", "python3");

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

      // Documents are extracted in worker processes of the bundled kernel.
      const note = path.join(workspace, "note.md");
      await fs.writeFile(
        note,
        "# Graf\n\nGraf addition of Bessel functions.\n",
      );
      const library = path.join(fakeRoot, "kb");
      await fs.mkdir(library);
      const imported = await sci.call<{ ingested_count: number }>(
        "batch_ingest",
        { global_kb_root: library, sources: [note] },
      );
      expect(imported.ingested_count).toBe(1);

      // Anything written into the installed app would invalidate its signature.
      const shipped = await fs.readdir(bundledSrc, { recursive: true });
      expect(shipped.filter((name) => name.includes("__pycache__"))).toEqual(
        [],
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
