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
    fs.readSync(descriptor, magic, 0, 4, 0);
    return MACH_O.has(magic.toString("hex"));
  } finally {
    fs.closeSync(descriptor);
  }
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
    const entitlements = options.optionsForFile(file)?.entitlements;
    execFileSync("codesign", [
      ...["--sign", identity, "--force", "--options", "runtime"],
      ...(entitlements ? ["--entitlements", entitlements] : []),
      timestamp ? `--timestamp=${timestamp}` : "--timestamp",
      ...(options.keychain ? ["--keychain", options.keychain] : []),
      file,
    ]);
    manifest.files[name] = crypto
      .createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
  }
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

  await signAsync({
    ...options,
    identity,
    optionsForFile: (file) => ({ ...options.optionsForFile(file), timestamp }),
    // Data files are covered by the signature of the app. The library would sign
    // every binary file separately, including thousands of compiled Python files.
    ignore: (file) =>
      options.ignore(file) ||
      path.dirname(file) === tools ||
      (fs.statSync(file).isFile() && !isProgramCode(file)),
  });
}
