import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("node-pty install", () => {
  it("makes the macOS spawn-helper executable, which the npm package does not", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-node-pty-"));
    roots.push(root);
    const helpers = ["darwin-arm64", "darwin-x64"].map((target) =>
      path.join(
        root,
        "node_modules/node-pty/prebuilds",
        target,
        "spawn-helper",
      ),
    );
    for (const helper of helpers) {
      await fs.mkdir(path.dirname(helper), { recursive: true });
      await fs.writeFile(helper, "", { mode: 0o644 });
    }
    const result = spawnSync(
      process.execPath,
      [path.resolve("scripts/prepare-node-pty.mjs")],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      },
    );
    expect(result.status, result.stderr).toBe(0);
    for (const helper of helpers)
      expect((await fs.stat(helper)).mode & 0o777).toBe(0o755);
  });

  it("runs after every documented way to install the native modules", async () => {
    const { scripts } = JSON.parse(
      await fs.readFile("package.json", "utf8"),
    ) as { scripts: Record<string, string> };
    for (const name of ["postinstall", "rebuild:node", "rebuild:electron"])
      expect(scripts[name], name).toContain(
        "node scripts/prepare-node-pty.mjs",
      );
  });
});
