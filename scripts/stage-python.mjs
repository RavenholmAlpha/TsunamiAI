import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/**
 * Stage the built-in Python scientific kernel (`dist-python/`) for Electron packaging
 * on both Windows (x64) and macOS (arm64 / x64).
 *
 * Production packaging requires `TSUNAMI_PYTHON_BUNDLE_SOURCE` pointing to a reviewed
 * relocatable Python runtime (e.g. python-build-standalone with scientific packages
 * pre-installed). Local development staging may pass `--allow-dev-venv` (or
 * `TSUNAMI_ALLOW_DEV_PYTHON=1`) to stage `python/mathskill/.venv` + `mathskill-src`.
 */

const workspace = process.cwd();
const destination = path.resolve(workspace, "dist-python");
const mathskillSrc = path.resolve(workspace, "python", "mathskill", "src");
const targetPlatform = process.env.TSUNAMI_TARGET_PLATFORM || process.platform;
const targetArch = process.env.TSUNAMI_TARGET_ARCH || process.arch;
const allowDevVenv =
  process.argv.includes("--allow-dev-venv") ||
  process.env.TSUNAMI_ALLOW_DEV_PYTHON === "1";

const SUPPORTED_TARGETS = new Set([
  "win32:x64",
  "darwin:arm64",
  "darwin:x64",
  "linux:x64",
  "linux:arm64",
]);

if (!SUPPORTED_TARGETS.has(`${targetPlatform}:${targetArch}`)) {
  throw new Error(
    `Unsupported Python staging target: ${targetPlatform}/${targetArch}`,
  );
}

try {
  await fs.access(path.join(mathskillSrc, "mathskill", "sidecar.py"));
} catch {
  throw new Error(`Missing built-in mathskill sources at ${mathskillSrc}`);
}

const explicitSource = process.env.TSUNAMI_PYTHON_BUNDLE_SOURCE?.trim();
const devVenvSource = path.resolve(workspace, "python", "mathskill", ".venv");

let runtimeSource = "";
let sourceKind = "standalone";

if (explicitSource) {
  runtimeSource = path.resolve(explicitSource);
  if (runtimeSource === destination) {
    throw new Error("Python bundle source must differ from dist-python");
  }
} else if (allowDevVenv) {
  try {
    await fs.access(devVenvSource);
    runtimeSource = devVenvSource;
    sourceKind = "dev-venv";
  } catch {
    throw new Error(
      `--allow-dev-venv requested, but ${devVenvSource} does not exist.`,
    );
  }
} else {
  throw new Error(
    [
      "Set TSUNAMI_PYTHON_BUNDLE_SOURCE to a reviewed relocatable Python scientific bundle",
      "(python-build-standalone + sympy/scipy/matplotlib/lancedb/pyarrow/pypdf/filelock/PyYAML)",
      `for ${targetPlatform}/${targetArch}.`,
      "For local developer smoke staging only, pass --allow-dev-venv.",
    ].join(" "),
  );
}

function candidateExecutables(root, platform) {
  if (platform === "win32") {
    return [
      path.join(root, "python.exe"),
      path.join(root, "python", "python.exe"),
      path.join(root, "Scripts", "python.exe"),
    ];
  }
  return [
    path.join(root, "bin", "python3"),
    path.join(root, "bin", "python"),
    path.join(root, "python", "bin", "python3"),
  ];
}

function validateExecutableHeader(bytes, platform, label) {
  if (platform === "win32") {
    if (bytes.length < 64 || bytes.toString("ascii", 0, 2) !== "MZ") {
      throw new Error(`Not a Windows PE executable: ${label}`);
    }
    const pe = bytes.readUInt32LE(0x3c);
    if (
      pe < 64 ||
      pe > bytes.length - 26 ||
      bytes.readUInt32LE(pe) !== 0x00004550
    ) {
      throw new Error(`Invalid PE header: ${label}`);
    }
    return;
  }
  if (platform === "darwin") {
    if (bytes.length < 4)
      throw new Error(`Truncated Mach-O executable: ${label}`);
    const magic = bytes.readUInt32BE(0);
    const validMachO = new Set([
      0xfeedfacf, // MH_MAGIC_64
      0xcffaedfe, // MH_CIGAM_64
      0xcafebabe, // FAT_MAGIC
      0xbebafeca, // FAT_CIGAM
      0xcafebabf, // FAT_MAGIC_64
      0xbfbafeca, // FAT_CIGAM_64
    ]);
    if (!validMachO.has(magic)) {
      throw new Error(`Not a macOS Mach-O executable: ${label}`);
    }
    return;
  }
  if (platform === "linux") {
    if (
      bytes.length < 4 ||
      bytes[0] !== 0x7f ||
      bytes[1] !== 0x45 ||
      bytes[2] !== 0x4c ||
      bytes[3] !== 0x46
    ) {
      throw new Error(`Not a Linux ELF executable: ${label}`);
    }
  }
}

let sourceManifest = null;
const manifestPath = path.join(runtimeSource, "manifest.json");
try {
  sourceManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (sourceManifest.platform && sourceManifest.platform !== targetPlatform) {
    throw new Error(
      `Python bundle manifest platform ${sourceManifest.platform} != ${targetPlatform}`,
    );
  }
  if (sourceManifest.arch && sourceManifest.arch !== targetArch) {
    throw new Error(
      `Python bundle manifest arch ${sourceManifest.arch} != ${targetArch}`,
    );
  }
} catch (error) {
  if ((error && error.code) !== "ENOENT") throw error;
}

let sourcePython = null;
for (const candidate of candidateExecutables(runtimeSource, targetPlatform)) {
  try {
    await fs.access(candidate);
    sourcePython = candidate;
    break;
  } catch {
    /* try next layout */
  }
}
if (!sourcePython) {
  throw new Error(
    `Could not locate Python executable in ${runtimeSource} for ${targetPlatform}/${targetArch}`,
  );
}

const resolvedPython = await fs.realpath(sourcePython);
const pyBytes = await fs.readFile(resolvedPython);
validateExecutableHeader(pyBytes, targetPlatform, sourcePython);
const pySha256 = crypto.createHash("sha256").update(pyBytes).digest("hex");

if (
  sourceManifest?.pythonSha256 &&
  String(sourceManifest.pythonSha256).toLowerCase() !== pySha256
) {
  throw new Error("Python bundle SHA-256 verification failed");
}

await fs.rm(destination, { recursive: true, force: true });
await fs.mkdir(destination, { recursive: true });

const copyFilter = (src) => {
  const base = path.basename(src);
  if (
    base === "__pycache__" ||
    base === ".pytest_cache" ||
    base.endsWith(".pyc")
  ) {
    return false;
  }
  // The launchers of pip, f2py and others embed build-machine paths and only work
  // in the folder pip made them for (bin/ on POSIX, Scripts/ on Windows).
  const parentDir = path.dirname(src);
  if (
    parentDir === path.join(runtimeSource, "bin") ||
    parentDir === path.join(runtimeSource, "python", "bin")
  ) {
    return base.startsWith("python");
  }
  if (
    targetPlatform === "win32" &&
    (parentDir === path.join(runtimeSource, "Scripts") ||
      parentDir === path.join(runtimeSource, "python", "Scripts"))
  ) {
    const lower = base.toLowerCase();
    return lower.startsWith("python") || lower.endsWith(".dll");
  }
  // The test suites of the scientific packages; nothing imports them at run time.
  return (
    base !== "tests" || !src.includes(`${path.sep}site-packages${path.sep}`)
  );
};

await fs.cp(runtimeSource, destination, {
  recursive: true,
  verbatimSymlinks: targetPlatform !== "win32",
  filter: copyFilter,
});

const destMathskillSrc = path.join(destination, "mathskill-src");
await fs.cp(mathskillSrc, destMathskillSrc, {
  recursive: true,
  filter: copyFilter,
});

// Stage dist-info metadata alongside mathskill-src so importlib.metadata.version("mathskill")
// resolves in packaged builds (instead of falling back to "unavailable").
async function readMathskillMetadata() {
  const defaults = {
    name: "mathskill",
    version: "0.1.0",
    description: "Local evidence-backed mathematical research framework",
  };
  const pyprojectPath = path.resolve(
    workspace,
    "python",
    "mathskill",
    "pyproject.toml",
  );
  try {
    const raw = await fs.readFile(pyprojectPath, "utf8");
    const projectSection =
      raw.match(/\[project\][\s\S]*?(?=\n\[|$)/)?.[0] ?? raw;
    const field = (key) =>
      projectSection.match(
        new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m"),
      )?.[1];
    return {
      name: field("name") ?? defaults.name,
      version: field("version") ?? defaults.version,
      description: field("description") ?? defaults.description,
    };
  } catch {
    return defaults;
  }
}

const mathskillMeta = await readMathskillMetadata();
const distInfoDir = path.join(
  destMathskillSrc,
  `${mathskillMeta.name}-${mathskillMeta.version}.dist-info`,
);
await fs.mkdir(distInfoDir, { recursive: true });
await fs.writeFile(
  path.join(distInfoDir, "METADATA"),
  [
    "Metadata-Version: 2.1",
    `Name: ${mathskillMeta.name}`,
    `Version: ${mathskillMeta.version}`,
    `Summary: ${mathskillMeta.description}`,
    "",
  ].join("\n"),
  "utf8",
);

const relativePython = path
  .relative(runtimeSource, sourcePython)
  .split(path.sep)
  .join("/");
const stagedPython = path.join(destination, ...relativePython.split("/"));

let versions = {};
if (targetPlatform === process.platform && targetArch === process.arch) {
  // The installed kernel must not write into the app, so all bytecode is shipped.
  // Python would reject timestamped bytecode because packaging changes file times.
  const compiled = spawnSync(
    stagedPython,
    [
      ...["-m", "compileall", "-q", "-j", "0", "-s", destination],
      ...["--invalidation-mode", "unchecked-hash", destination],
    ],
    { encoding: "utf8" },
  );
  if (compiled.status !== 0) {
    console.warn(
      `Some Python modules could not be compiled and will load more slowly:\n${compiled.stdout}${compiled.stderr}`,
    );
  }
  const probe = spawnSync(
    stagedPython,
    [
      "-c",
      [
        "import importlib.metadata, json, sys, sympy, scipy, matplotlib, lancedb, pyarrow, pypdf, yaml, filelock, mathskill",
        "print(json.dumps({",
        "  'python': sys.version.split()[0],",
        "  'mathskill': importlib.metadata.version('mathskill'),",
        "  'sympy': getattr(sympy, '__version__', 'unknown'),",
        "  'scipy': getattr(scipy, '__version__', 'unknown'),",
        "  'matplotlib': getattr(matplotlib, '__version__', 'unknown'),",
        "  'lancedb': getattr(lancedb, '__version__', 'unknown'),",
        "  'pyarrow': getattr(pyarrow, '__version__', 'unknown'),",
        "  'pypdf': getattr(pypdf, '__version__', 'unknown'),",
        "}))",
      ].join("\n"),
    ],
    {
      env: {
        ...process.env,
        PYTHONPATH: destMathskillSrc,
        PYTHONNOUSERSITE: "1",
        PYTHONDONTWRITEBYTECODE: "1",
        MPLBACKEND: "Agg",
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  if (probe.status !== 0) {
    throw new Error(
      `Staged Python smoke check failed: ${probe.stderr || probe.stdout}`,
    );
  }
  versions = JSON.parse(probe.stdout.trim());
}

const outManifest = {
  platform: targetPlatform,
  arch: targetArch,
  sourceKind,
  pythonRelativePath: relativePython,
  pythonSha256: pySha256,
  mathskillSrc: "mathskill-src",
  versions,
  stagedAt: new Date().toISOString(),
};

await fs.writeFile(
  path.join(destination, "manifest.json"),
  JSON.stringify(outManifest, null, 2) + "\n",
);

console.log(
  `Staged TSUNAMI Sci Python kernel (${sourceKind}, ${targetPlatform}/${targetArch}) at ${destination}`,
);
