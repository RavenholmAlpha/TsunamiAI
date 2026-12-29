import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { signAsync } from "@electron/osx-sign";

// The first four bytes of 64-bit and of universal programs and libraries.
const MACH_O = new Set(["cffaedfe", "cafebabe", "cafebabf"]);

function isProgramCode(file) {
  const descriptor = fs.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    const bytesRead = fs.readSync(descriptor, magic, 0, 4, 0);
    return bytesRead === 4 && MACH_O.has(magic.toString("hex"));
  } finally {
    fs.closeSync(descriptor);
  }
}

/**
 * Skip symlinks (broken or otherwise) and non-Mach-O data files so codesign
 * only signs actual Mach-O executables/libraries and bundles.
 */
export function shouldIgnoreMacFile(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return true;
  }
  if (stat.isSymbolicLink()) return true;
  return stat.isFile() && !isProgramCode(file);
}

function sha256File(file) {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(file))
    .digest("hex");
}

/** The mac.sign hook of electron-builder. */
export async function sign(options) {
  const identity = options.identity ?? "-";
  if (identity === "-")
    console.warn(
      "  • No Developer ID certificate is available, so the app is signed ad hoc. " +
        "It works on this Mac; after a download macOS blocks it until the user allows it " +
        "in System Settings > Privacy & Security. See README.md.",
    );
  const timestamp = identity === "-" ? "none" : undefined;

  const codesignFile = (file) => {
    const entitlements = options.optionsForFile(file)?.entitlements;
    execFileSync("codesign", [
      ...["--sign", identity, "--force", "--options", "runtime"],
      ...(entitlements ? ["--entitlements", entitlements] : []),
      timestamp ? `--timestamp=${timestamp}` : "--timestamp",
      ...(options.keychain ? ["--keychain", options.keychain] : []),
      file,
    ]);
  };

  // The Host compares the search tools with the hashes in their manifest, and a
  // signature changes the files. Update the manifest before the app is sealed.
  const tools = path.join(
    options.app,
    "Contents/Resources/upstream/search-tools",
  );
  const manifestFile = path.join(tools, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  for (const name of ["rg", "fd"]) {
    const file = path.join(tools, name);
    codesignFile(file);
    manifest.files[name] = sha256File(file);
  }
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

  // Sign the bundled Python interpreter before sealing the app and refresh
  // python-engine/manifest.json's pythonSha256 so the manifest matches the
  // signed Mach-O binary and is covered by the app bundle signature.
  const preSignedFiles = new Set();
  const pythonDir = path.join(
    options.app,
    "Contents/Resources/upstream/python-engine",
  );
  const pythonManifestFile = path.join(pythonDir, "manifest.json");
  if (fs.existsSync(pythonManifestFile)) {
    const pythonManifest = JSON.parse(
      fs.readFileSync(pythonManifestFile, "utf8"),
    );
    if (
      typeof pythonManifest.pythonRelativePath === "string" &&
      pythonManifest.pythonRelativePath
    ) {
      const candidate = path.join(
        pythonDir,
        ...pythonManifest.pythonRelativePath.split("/"),
      );
      if (fs.existsSync(candidate)) {
        const resolvedPython = fs.realpathSync(candidate);
        if (isProgramCode(resolvedPython)) {
          codesignFile(resolvedPython);
          pythonManifest.pythonSha256 = sha256File(resolvedPython);
          fs.writeFileSync(
            pythonManifestFile,
            `${JSON.stringify(pythonManifest, null, 2)}\n`,
          );
          preSignedFiles.add(candidate);
          preSignedFiles.add(resolvedPython);
        }
      }
    }
  }

  await signAsync({
    ...options,
    identity,
    optionsForFile: (file) => ({ ...options.optionsForFile(file), timestamp }),
    // Data files are covered by the signature of the app. The library would sign
    // every binary file separately, including thousands of compiled Python files.
    ignore: (file) =>
      options.ignore(file) ||
      path.dirname(file) === tools ||
      preSignedFiles.has(file) ||
      shouldIgnoreMacFile(file),
  });
}
