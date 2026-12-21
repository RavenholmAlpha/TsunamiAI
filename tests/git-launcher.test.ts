import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

/** A GitService that has not looked for Git yet. */
async function freshGit() {
  vi.resetModules();
  const { GitService } = await import("../src/runtime/git.js");
  return new GitService();
}

describe.runIf(process.platform === "darwin")("Git on macOS", () => {
  it("starts the Git of the developer tools without Apple's launcher", async () => {
    vi.stubEnv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
    vi.stubEnv("CPATH", undefined);
    const git = await freshGit();
    // The launcher /usr/bin/git sets CPATH for the Git it starts.
    const result = await git.run(os.tmpdir(), [
      "-c",
      "alias.launcher=!echo ${CPATH:-none}",
      "launcher",
    ]);
    expect(result).toMatchObject({ ok: true, stdout: "none\n" });
  });

  it("never opens Apple's installation dialog when the tools are missing", async () => {
    vi.stubEnv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
    vi.stubEnv("DEVELOPER_DIR", "/nonexistent");
    const git = await freshGit();
    const result = await git.run(os.tmpdir(), ["--version"]);
    expect(result.ok).toBe(false);
    // The launcher would answer with an error of xcrun.
    expect(result.stderr).toContain("ENOENT");
  });

  it("uses another Git that comes first in PATH", async () => {
    const bin = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-git-"));
    try {
      await fs.writeFile(path.join(bin, "git"), "#!/bin/sh\necho own git\n", {
        mode: 0o755,
      });
      vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
      const git = await freshGit();
      expect((await git.run(os.tmpdir(), ["--version"])).stdout).toBe(
        "own git\n",
      );
    } finally {
      await fs.rm(bin, { recursive: true, force: true });
    }
  });
});
