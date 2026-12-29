import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const isWin = process.platform === "win32";
const python = path.resolve(
  "python",
  "mathskill",
  ".venv",
  ...(isWin ? ["Scripts", "python.exe"] : ["bin", "python3"]),
);

describe("Python kernel staging", () => {
  it("ships bytecode that stays valid after copying, and no test suites", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-python-stage-"),
    );
    try {
      const runtime = path.join(workspace, "runtime");
      const created = spawnSync(
        python,
        ["-m", "venv", "--without-pip", runtime],
        { encoding: "utf8" },
      );
      expect(created.status, created.stderr).toBe(0);
      const sitePackages = isWin
        ? path.join("Lib", "site-packages")
        : path.join(
            "lib",
            (await fs.readdir(path.join(runtime, "lib")))[0] as string,
            "site-packages",
          );
      const write = async (file: string) => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "__version__ = '1'\n");
      };
      for (const name of [
        "sympy",
        "scipy",
        "matplotlib",
        "lancedb",
        "pyarrow",
        "pypdf",
        "yaml",
        "filelock",
      ])
        await write(path.join(runtime, sitePackages, name, "__init__.py"));
      await write(
        path.join(runtime, sitePackages, "scipy", "tests", "test_a.py"),
      );
      if (isWin) {
        await fs.writeFile(
          path.join(runtime, "Scripts", "pip.exe"),
          "fake-launcher",
        );
        await fs.writeFile(
          path.join(runtime, "Scripts", "f2py.exe"),
          "fake-launcher",
        );
      }
      const kernel = path.join(workspace, "python", "mathskill", "src");
      for (const name of ["__init__.py", "sidecar.py"])
        await write(path.join(kernel, "mathskill", name));

      const staged = spawnSync(
        process.execPath,
        [path.resolve("scripts", "stage-python.mjs")],
        {
          cwd: workspace,
          encoding: "utf8",
          env: { ...process.env, TSUNAMI_PYTHON_BUNDLE_SOURCE: runtime },
        },
      );
      expect(staged.status, staged.stderr).toBe(0);

      const destination = path.join(workspace, "dist-python");
      for (const directory of [
        path.join(sitePackages, "scipy"),
        path.join("mathskill-src", "mathskill"),
      ]) {
        const cache = path.join(destination, directory, "__pycache__");
        const [compiled] = await fs.readdir(cache);
        const header = await fs.readFile(path.join(cache, compiled as string));
        // PEP 552: 1 means hash-based and not compared with the source file.
        expect(header.readUInt32LE(4)).toBe(1);
        expect(header.includes(workspace)).toBe(false);
      }
      // Launchers contain the absolute path of the folder they were made in.
      if (!isWin) {
        for (const name of await fs.readdir(path.join(destination, "bin")))
          expect(name).toMatch(/^python/);
      } else {
        for (const name of await fs.readdir(path.join(destination, "Scripts")))
          expect(name.toLowerCase()).toMatch(/^(python|.*\.dll$)/);
      }
      // Packaged mathskill-src includes dist-info metadata so importlib.metadata.version("mathskill") resolves.
      const metadata = await fs.readFile(
        path.join(
          destination,
          "mathskill-src",
          "mathskill-0.1.0.dist-info",
          "METADATA",
        ),
        "utf8",
      );
      expect(metadata).toContain("Name: mathskill");
      expect(metadata).toContain("Version: 0.1.0");
      const manifest = JSON.parse(
        await fs.readFile(path.join(destination, "manifest.json"), "utf8"),
      ) as { versions: { mathskill?: string } };
      expect(manifest.versions.mathskill).toBe("0.1.0");
      const scipy = path.join(destination, sitePackages, "scipy");
      expect((await fs.readdir(scipy)).sort()).toEqual([
        "__init__.py",
        "__pycache__",
      ]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  }, 60_000);
});
