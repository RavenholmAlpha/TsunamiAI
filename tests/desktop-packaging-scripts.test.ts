import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { installSearchTools } from "../src/runtime/search-tools.js";

const sha256 = (data: Buffer | string) =>
  crypto.createHash("sha256").update(data).digest("hex");

describe("Windows signing manifest hook (scripts/sign-win.mjs)", () => {
  it("refreshes search-tools and python-engine SHA-256 digests after Authenticode signing", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-win-sign-"));
    try {
      const appOutDir = path.join(root, "win-unpacked");
      const resourcesDir = path.join(appOutDir, "resources");
      const toolsDir = path.join(resourcesDir, "upstream", "search-tools");
      const pythonDir = path.join(resourcesDir, "upstream", "python-engine");
      await fs.mkdir(toolsDir, { recursive: true });
      await fs.mkdir(pythonDir, { recursive: true });

      const origRg = Buffer.from("unsigned-rg-binary");
      const origFd = Buffer.from("unsigned-fd-binary");
      const origPy = Buffer.from("unsigned-python-binary");
      await fs.writeFile(
        path.join(toolsDir, "manifest.json"),
        JSON.stringify(
          {
            platform: process.platform,
            arch: process.arch,
            files: {
              "rg.exe": sha256(origRg),
              "fd.exe": sha256(origFd),
              "LICENSES.txt": sha256("licenses"),
            },
          },
          null,
          2,
        ),
      );
      await fs.writeFile(
        path.join(pythonDir, "manifest.json"),
        JSON.stringify(
          {
            platform: "win32",
            arch: "x64",
            pythonRelativePath: "python.exe",
            pythonSha256: sha256(origPy),
          },
          null,
          2,
        ),
      );

      // Simulate Authenticode signing modifying the binaries in appOutDir/resources.
      const signedRg = Buffer.concat([
        origRg,
        Buffer.from("-authenticode-sig"),
      ]);
      const signedFd = Buffer.concat([
        origFd,
        Buffer.from("-authenticode-sig"),
      ]);
      const signedPy = Buffer.concat([
        origPy,
        Buffer.from("-authenticode-sig"),
      ]);
      await fs.writeFile(path.join(toolsDir, "rg.exe"), signedRg);
      await fs.writeFile(path.join(toolsDir, "fd.exe"), signedFd);
      await fs.writeFile(path.join(pythonDir, "python.exe"), signedPy);

      const { afterPack } = await import(
        pathToFileURL(path.resolve("scripts/sign-win.mjs")).href
      );

      // Non-Windows platforms are skipped.
      await afterPack({ electronPlatformName: "darwin", appOutDir });
      const beforeWin = JSON.parse(
        await fs.readFile(path.join(toolsDir, "manifest.json"), "utf8"),
      ) as { files: Record<string, string> };
      expect(beforeWin.files["rg.exe"]).toBe(sha256(origRg));

      // Windows afterPack updates both manifests.
      await afterPack({ electronPlatformName: "win32", appOutDir });
      const updatedTools = JSON.parse(
        await fs.readFile(path.join(toolsDir, "manifest.json"), "utf8"),
      ) as { files: Record<string, string> };
      expect(updatedTools.files["rg.exe"]).toBe(sha256(signedRg));
      expect(updatedTools.files["fd.exe"]).toBe(sha256(signedFd));
      expect(updatedTools.files["LICENSES.txt"]).toBe(sha256("licenses"));

      const updatedPython = JSON.parse(
        await fs.readFile(path.join(pythonDir, "manifest.json"), "utf8"),
      ) as { pythonSha256: string };
      expect(updatedPython.pythonSha256).toBe(sha256(signedPy));

      if (process.platform === "win32") {
        await installSearchTools(resourcesDir, path.join(root, "agent"));
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("macOS signing helper (scripts/sign-mac.mjs)", () => {
  it("ignores data files, broken symlinks, and missing paths cleanly via lstatSync", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-mac-ignore-"),
    );
    try {
      const { shouldIgnoreMacFile } = await import(
        pathToFileURL(path.resolve("scripts/sign-mac.mjs")).href
      );
      const dataFile = path.join(root, "module.pyc");
      await fs.writeFile(dataFile, Buffer.from([0xcb, 0x0d, 0x0d, 0x0a]));
      expect(shouldIgnoreMacFile(dataFile)).toBe(true);

      const machOFile = path.join(root, "tool");
      await fs.writeFile(machOFile, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0]));
      expect(shouldIgnoreMacFile(machOFile)).toBe(false);

      expect(shouldIgnoreMacFile(path.join(root, "does-not-exist"))).toBe(true);
      expect(shouldIgnoreMacFile(root)).toBe(false);

      const brokenLink = path.join(root, "broken-link");
      try {
        await fs.symlink(path.join(root, "missing-target"), brokenLink);
        expect(shouldIgnoreMacFile(brokenLink)).toBe(true);
      } catch {
        // Unprivileged Windows environments without Developer Mode may disallow symlinks.
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe("packaging scripts and workflows consistency", () => {
  it("resolves Electron version dynamically from package.json", async () => {
    const { resolveElectronVersion } = await import(
      pathToFileURL(path.resolve("scripts/rebuild-electron.mjs")).href
    );
    const pkg = JSON.parse(
      await fs.readFile(path.resolve("package.json"), "utf8"),
    ) as {
      devDependencies: { electron: string };
      build: { afterPack?: string };
    };
    expect(resolveElectronVersion()).toBe(pkg.devDependencies.electron);
    expect(pkg.build.afterPack).toBe("./scripts/sign-win.mjs");

    const fakeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-elver-"));
    try {
      await fs.writeFile(
        path.join(fakeRoot, "package.json"),
        JSON.stringify({ devDependencies: { electron: "^39.2.1" } }),
      );
      expect(resolveElectronVersion(fakeRoot)).toBe("39.2.1");
    } finally {
      await fs.rm(fakeRoot, { recursive: true, force: true });
    }
  });

  it("keeps build scripts and workflows aligned with pyproject.toml and CI checks", async () => {
    const [winPs1, releaseYml, ciYml] = await Promise.all([
      fs.readFile(path.resolve("scripts/build-win-installer.ps1"), "utf8"),
      fs.readFile(
        path.resolve(".github/workflows/release-installers.yml"),
        "utf8",
      ),
      fs.readFile(path.resolve(".github/workflows/ci.yml"), "utf8"),
    ]);

    expect(winPs1).toContain("pyproject.toml");
    expect(winPs1).toContain("--only-binary=:all:");
    expect(winPs1).toContain("fetch-upstream.mjs --build");
    expect(winPs1).toContain("playwright install --only-shell chromium");

    expect(releaseYml).not.toContain("SCI_PY_PACKAGES");
    expect(releaseYml).toContain("pyproject.toml");
    expect(releaseYml).toContain("--only-binary=:all:");
    expect(releaseYml).toContain("playwright install --only-shell chromium");
    expect(
      (releaseYml.match(/TSUNAMI_ALLOW_MISSING_UPDATE_KEY=1/g) ?? []).length,
    ).toBeGreaterThanOrEqual(2);

    expect(ciYml).toContain("npm run check:upstream");
    expect(ciYml).toContain("npm run verify:built-host");
    expect(ciYml).toContain("playwright install --only-shell chromium");
    expect(ciYml).not.toContain("playwright install chromium");
  });
});
