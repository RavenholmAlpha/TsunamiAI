import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// Use an explicitly reviewed local bundle. Never discover executables from PATH
// or download a mutable latest release during packaging.
const source = process.env.TSUNAMI_SEARCH_TOOLS_SOURCE;
if (!source)
  throw new Error(
    "Set TSUNAMI_SEARCH_TOOLS_SOURCE to a reviewed tool bundle containing manifest.json, rg/fd binaries, and LICENSES.txt.",
  );
const root = path.resolve(source);
const destination = path.resolve("dist-search-tools");
if (root === destination)
  throw new Error("Search tool source must differ from staging destination");
const manifest = JSON.parse(
  await fs.readFile(path.join(root, "manifest.json"), "utf8"),
);

const SUPPORTED_TARGETS = new Set([
  "win32:x64",
  "darwin:arm64",
  "darwin:x64",
  "linux:x64",
  "linux:arm64",
]);
const key = `${manifest.platform}:${manifest.arch}`;
if (!SUPPORTED_TARGETS.has(key))
  throw new Error(
    `Unsupported search tool bundle target: ${manifest.platform}/${manifest.arch}`,
  );
if (
  process.env.TSUNAMI_TARGET_PLATFORM &&
  manifest.platform !== process.env.TSUNAMI_TARGET_PLATFORM
) {
  throw new Error(
    `Search tool manifest platform ${manifest.platform} does not match target ${process.env.TSUNAMI_TARGET_PLATFORM}`,
  );
}
if (
  process.env.TSUNAMI_TARGET_ARCH &&
  manifest.arch !== process.env.TSUNAMI_TARGET_ARCH
) {
  throw new Error(
    `Search tool manifest arch ${manifest.arch} does not match target ${process.env.TSUNAMI_TARGET_ARCH}`,
  );
}

const isWin = manifest.platform === "win32";
const binaryNames = isWin ? ["rg.exe", "fd.exe"] : ["rg", "fd"];
const requiredFiles = [...binaryNames, "LICENSES.txt"];

function validateWindowsPeX64(bytes, name) {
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

function validateDarwinMachO(bytes, name) {
  if (bytes.length < 16)
    throw new Error(`Not a macOS Mach-O executable: ${name}`);
  const magic = bytes.readUInt32BE(0);
  const validMachO = new Set([
    0xfeedfacf, // MH_MAGIC_64
    0xcffaedfe, // MH_CIGAM_64
    0xcafebabe, // FAT_MAGIC
    0xbebafeca, // FAT_CIGAM
    0xcafebabf, // FAT_MAGIC_64
    0xbfbafeca, // FAT_CIGAM_64
  ]);
  if (!validMachO.has(magic))
    throw new Error(`Not a macOS Mach-O executable: ${name}`);
}

function validateLinuxElf(bytes, name) {
  if (
    bytes.length < 16 ||
    bytes[0] !== 0x7f ||
    bytes[1] !== 0x45 ||
    bytes[2] !== 0x4c ||
    bytes[3] !== 0x46
  )
    throw new Error(`Not a Linux ELF executable: ${name}`);
}

const payloads = [];
for (const name of requiredFiles) {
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
  if (binaryNames.includes(name)) {
    if (manifest.platform === "win32") validateWindowsPeX64(bytes, name);
    else if (manifest.platform === "darwin") validateDarwinMachO(bytes, name);
    else if (manifest.platform === "linux") validateLinuxElf(bytes, name);
  }
  payloads.push({ name, bytes, executable: binaryNames.includes(name) });
}
await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(destination, { recursive: true });
for (const { name, bytes, executable } of payloads) {
  const target = path.join(destination, name);
  await fs.writeFile(target, bytes, {
    mode: executable && !isWin ? 0o755 : 0o644,
  });
}
await fs.writeFile(
  path.join(destination, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  `Staged verified ${manifest.platform} ${manifest.arch} rg/fd search tool bundle`,
);
