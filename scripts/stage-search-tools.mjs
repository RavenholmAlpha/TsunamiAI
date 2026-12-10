import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// Use an explicitly reviewed local bundle. Never discover executables from PATH
// or download a mutable latest release during packaging.
const source = process.env.TSUNAMI_SEARCH_TOOLS_SOURCE;
if (!source)
  throw new Error(
    "Set TSUNAMI_SEARCH_TOOLS_SOURCE to a reviewed tool bundle containing manifest.json, rg.exe, fd.exe and LICENSES.txt.",
  );
const root = path.resolve(source);
const destination = path.resolve("dist-search-tools");
if (root === destination)
  throw new Error("Search tool source must differ from staging destination");
const manifest = JSON.parse(
  await fs.readFile(path.join(root, "manifest.json"), "utf8"),
);
if (manifest.platform !== "win32" || manifest.arch !== "x64")
  throw new Error("Windows x64 search tool bundle required");
const payloads = [];
for (const name of ["rg.exe", "fd.exe", "LICENSES.txt"]) {
  const expected = manifest.files?.[name];
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/i.test(expected))
    throw new Error(`Missing SHA-256 for ${name}`);
  const bytes = await fs.readFile(path.join(root, name));
  if (
    !bytes.length ||
    crypto.createHash("sha256").update(bytes).digest("hex") !==
      expected.toLowerCase()
  )
    throw new Error(`Integrity check failed: ${name}`);
  if (name.endsWith(".exe")) {
    if (bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ")
      throw new Error(`Not a Windows PE executable: ${name}`);
    const pe = bytes.readUInt32LE(0x3c);
    if (
      pe < 64 ||
      pe > bytes.length - 26 ||
      bytes.readUInt32LE(pe) !== 0x00004550
    )
      throw new Error(`Invalid PE header: ${name}`);
    const machine = bytes.readUInt16LE(pe + 4);
    const flags = bytes.readUInt16LE(pe + 22);
    const optionalSize = bytes.readUInt16LE(pe + 20);
    if (
      machine !== 0x8664 ||
      optionalSize < 112 ||
      pe + 24 + optionalSize > bytes.length ||
      bytes.readUInt16LE(pe + 24) !== 0x20b ||
      !(flags & 0x0002) ||
      flags & 0x2000
    )
      throw new Error(
        `Expected Windows x64 executable image (not DLL): ${name}`,
      );
  }
  payloads.push({ name, bytes });
}
await fs.mkdir(destination, { recursive: true });
for (const { name, bytes } of payloads)
  await fs.writeFile(path.join(destination, name), bytes);
await fs.writeFile(
  path.join(destination, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log("Staged verified Windows x64 rg/fd search tool bundle");
