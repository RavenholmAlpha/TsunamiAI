import fs from "node:fs";
import path from "node:path";
import { type BuildFailure, build } from "esbuild";

const isInside = (root: string, file: string) =>
  !path.relative(root, file).startsWith("..");

/** Everything below a directory. Links are listed but not followed. */
export function* walk(directory: string): Generator<fs.Dirent> {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    yield entry;
    if (entry.isDirectory()) yield* walk(path.join(directory, entry.name));
  }
}

/** Links that break when the package is copied to another place. */
export function linkProblems(root: string): string[] {
  const problems: string[] = [];
  for (const entry of walk(root)) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(entry.parentPath, entry.name);
    const target = fs.readlinkSync(link);
    const reason = path.isAbsolute(target)
      ? "is an absolute path"
      : !isInside(root, path.resolve(entry.parentPath, target))
        ? "is outside of the package"
        : !fs.existsSync(link)
          ? "does not exist"
          : undefined;
    if (reason)
      problems.push(
        `${path.relative(root, link)} is a link to ${target}, which ${reason}`,
      );
  }
  return problems.sort();
}

/** The oldest macOS that a program or library accepts; nothing for other files. */
function neededSystem(file: string): number[] {
  const descriptor = fs.openSync(file, "r");
  const read = (position: number, length: number) => {
    const bytes = Buffer.alloc(length);
    fs.readSync(descriptor, bytes, 0, length, position);
    return bytes;
  };
  try {
    // A universal file starts with a list of the programs that it contains.
    const start = read(0, 8);
    const programs =
      start.readUInt32BE(0) === 0xcafebabe
        ? Array.from({ length: start.readUInt32BE(4) }, (_, index) =>
            read(8 + index * 20 + 8, 4).readUInt32BE(0),
          )
        : [0];
    let needed = [0, 0];
    for (const program of programs) {
      const header = read(program, 32);
      if (header.readUInt32LE(0) !== 0xfeedfacf) continue;
      const commands = read(program + 32, header.readUInt32LE(20));
      for (
        let at = 0;
        at < commands.length;
        at += commands.readUInt32LE(at + 4)
      ) {
        const command = commands.readUInt32LE(at);
        // LC_BUILD_VERSION, or LC_VERSION_MIN_MACOSX in older files
        if (command !== 0x32 && command !== 0x24) continue;
        const version = commands.readUInt32LE(at + (command === 0x32 ? 12 : 8));
        const system = [version >>> 16, (version >>> 8) & 0xff];
        if (isNewer(system, needed)) needed = system;
      }
    }
    return needed;
  } finally {
    fs.closeSync(descriptor);
  }
}

const isNewer = ([major = 0, minor = 0]: number[], than: number[]) =>
  major > (than[0] ?? 0) || (major === than[0] && minor > (than[1] ?? 0));

/**
 * Programs and libraries of a Mac app that need a newer macOS than the app asks
 * for. pip picks packages for the macOS of the computer that builds the app.
 */
export function systemVersionProblems(
  root: string,
  promised: string,
): string[] {
  const oldest = promised.split(".").map(Number);
  return [...walk(root)]
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .flatMap((file) => {
      const needed = neededSystem(file);
      return isNewer(needed, oldest)
        ? [
            `${path.relative(root, file)} needs macOS ${needed.join(".")}, but the app says that it runs on macOS ${promised}`,
          ]
        : [];
    })
    .sort();
}

/**
 * Imports below the given folders that the package itself cannot satisfy. Lazy
 * imports count too: most of them run only for one provider or one feature.
 */
export async function importProblems(
  root: string,
  folders: string[],
): Promise<string[]> {
  // Module resolution follows links, so compare with the real path.
  const directory = fs.realpathSync(root);
  const modules = folders
    .flatMap((folder) => [...walk(path.join(directory, folder))])
    .filter((entry) => entry.isFile() && /\.[cm]?js$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
  try {
    const { metafile } = await build({
      absWorkingDir: directory,
      entryPoints: modules.map((file, index) => ({
        in: file,
        out: String(index),
      })),
      bundle: true,
      write: false,
      outdir: "unused",
      metafile: true,
      platform: "node",
      format: "esm",
      // Resolve like Node does.
      conditions: ["node"],
      mainFields: ["main"],
      resolveExtensions: [".js", ".json", ".node"],
      loader: { ".node": "empty" },
      // Electron contains the first two. Playwright needs chromium-bidi only for
      // browsers that this app never starts.
      external: ["electron", "original-fs", "chromium-bidi"],
      logLevel: "silent",
    });
    return Object.entries(metafile.inputs).flatMap(([file, { imports }]) =>
      isInside(directory, path.resolve(directory, file))
        ? imports
            .filter(
              (item) =>
                !item.external &&
                !isInside(directory, path.resolve(directory, item.path)),
            )
            .map(
              (item) =>
                `${file}: imports ${item.path}, which is outside of the package`,
            )
        : [],
    );
  } catch (error) {
    const { errors } = error as Partial<BuildFailure>;
    if (!errors) throw error;
    return errors.map(({ location, text }) => `${location?.file}: ${text}`);
  }
}
