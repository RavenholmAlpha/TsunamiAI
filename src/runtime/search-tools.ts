import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** Packaged tools are verified before being copied into Engine's private bin. */
export async function installSearchTools(
  resourcesPath: string,
  agentDir: string,
): Promise<void> {
  const source = path.join(resourcesPath, "upstream", "search-tools");
  const manifest: unknown = JSON.parse(
    await fs.readFile(path.join(source, "manifest.json"), "utf8"),
  );
  if (!manifest || typeof manifest !== "object")
    throw new Error("Invalid search tool manifest");
  const config = manifest as Record<string, unknown>;
  if (config.platform !== process.platform || config.arch !== process.arch)
    throw new Error(
      "Search tool manifest does not match this platform and architecture",
    );
  if (
    !config.files ||
    typeof config.files !== "object" ||
    Array.isArray(config.files)
  )
    throw new Error("Missing search tool file hashes");
  const files = config.files as Record<string, unknown>;
  const verified: Array<{ name: string; bytes: Buffer }> = [];
  for (const tool of ["rg", "fd"]) {
    const name = tool + (process.platform === "win32" ? ".exe" : "");
    const expected = files[name];
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/i.test(expected))
      throw new Error(`Missing SHA-256 for bundled search tool ${name}`);
    const bytes = await fs.readFile(path.join(source, name));
    if (
      !bytes.length ||
      crypto.createHash("sha256").update(bytes).digest("hex") !==
        expected.toLowerCase()
    )
      throw new Error(`Bundled search tool integrity check failed: ${name}`);
    verified.push({ name, bytes });
  }
  const bin = path.join(agentDir, "bin");
  await fs.mkdir(bin, { recursive: true });
  const binStat = await fs.lstat(bin);
  if (!binStat.isDirectory() || binStat.isSymbolicLink())
    throw new Error("Search tool bin must be a regular directory, not a link");
  for (const file of verified) {
    try {
      const target = await fs.lstat(path.join(bin, file.name));
      if (!target.isFile() || target.isSymbolicLink())
        throw new Error(
          "Search tool target must be a regular file, not a link",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  for (const file of verified) {
    const target = path.join(bin, file.name);
    const temporary = path.join(
      bin,
      `.${file.name}.${crypto.randomUUID()}.tmp`,
    );
    const handle = await fs.open(temporary, "wx", 0o700);
    try {
      try {
        await handle.writeFile(file.bytes);
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
}
