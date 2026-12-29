import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function sha256File(filePath) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(filePath))
    .digest("hex");
}

/**
 * Recompute SHA-256 digests in bundled Windows manifests after electron-builder's
 * CopyFileTransformer Authenticode-signs extraResources `.exe` binaries
 * (`rg.exe`, `fd.exe`, and `python.exe`).
 */
export function updateWindowsSigningManifests(resourcesDir) {
  const searchToolsUpdated = [];
  let pythonUpdated = false;

  const toolsDir = path.join(resourcesDir, "upstream", "search-tools");
  const toolsManifestPath = path.join(toolsDir, "manifest.json");
  if (fs.existsSync(toolsManifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(toolsManifestPath, "utf8"));
    if (
      manifest &&
      typeof manifest === "object" &&
      manifest.files &&
      typeof manifest.files === "object"
    ) {
      for (const name of ["rg.exe", "fd.exe"]) {
        const binaryPath = path.join(toolsDir, name);
        if (!fs.existsSync(binaryPath)) continue;
        manifest.files[name] = sha256File(binaryPath);
        searchToolsUpdated.push(name);
      }
      fs.writeFileSync(
        toolsManifestPath,
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    }
  }

  const pythonDir = path.join(resourcesDir, "upstream", "python-engine");
  const pythonManifestPath = path.join(pythonDir, "manifest.json");
  if (fs.existsSync(pythonManifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(pythonManifestPath, "utf8"));
    if (
      manifest &&
      typeof manifest === "object" &&
      typeof manifest.pythonRelativePath === "string" &&
      manifest.pythonRelativePath
    ) {
      const candidate = path.join(
        pythonDir,
        ...manifest.pythonRelativePath.split("/"),
      );
      if (fs.existsSync(candidate)) {
        const resolved = fs.realpathSync(candidate);
        manifest.pythonSha256 = sha256File(resolved);
        fs.writeFileSync(
          pythonManifestPath,
          `${JSON.stringify(manifest, null, 2)}\n`,
        );
        pythonUpdated = true;
      }
    }
  }

  return { searchToolsUpdated, pythonUpdated };
}

/**
 * The afterPack hook of electron-builder.
 * On Windows, `WinPackager.createTransformerForExtraFiles` Authenticode-signs
 * `.exe` files under `resources/upstream/` during extraResources copy (before
 * `afterPack`). Updating the manifests here keeps `search-tools/manifest.json`
 * and `python-engine/manifest.json` in sync before `afterSign` (`packaged-check`)
 * and NSIS packaging run.
 */
export async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const resourcesDir = path.join(context.appOutDir, "resources");
  updateWindowsSigningManifests(resourcesDir);
}

export default afterPack;
