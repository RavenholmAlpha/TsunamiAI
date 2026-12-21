import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe.skipIf(process.platform !== "darwin")("Mac build script", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-mac-build-"));
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  /** Run the script on a Mac of the given kind with the Node.js of this test. */
  async function build(
    mac: "arm64" | "x64",
    { args = [] as string[], folder = "project" } = {},
  ) {
    // The folder of this repository may have a name that the script refuses.
    const project = path.join(root, folder);
    const script = path.join(project, "scripts", "build-mac-installer.sh");
    await fs.mkdir(path.dirname(script), { recursive: true });
    await fs.copyFile("scripts/build-mac-installer.sh", script);
    await fs.copyFile(".nvmrc", path.join(project, ".nvmrc"));
    await fs.writeFile(
      path.join(root, "sysctl"),
      `#!/bin/sh\necho ${mac === "arm64" ? 1 : 0}\n`,
      { mode: 0o755 },
    );
    // Nothing may be downloaded or built before the script has refused.
    for (const tool of ["curl", "npm", "npx"])
      await fs.writeFile(
        path.join(root, tool),
        `#!/bin/sh\necho "started ${tool}"\nexit 99\n`,
        { mode: 0o755 },
      );
    return spawnSync("bash", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${root}:${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin`,
        TSUNAMI_PKG_CACHE: path.join(root, "cache"),
      },
    });
  }
  const own = process.arch === "arm64" ? "arm64" : "x64";
  const other = own === "arm64" ? "x64" : "arm64";

  it("refuses to build for the other kind of Mac", async () => {
    const result = await build(own, { args: [other] });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`can only build for ${own}`);
    expect(result.stdout).not.toContain("started");
  });

  it("refuses a Node.js that does not match the Mac", async () => {
    const result = await build(other);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Node.js is the ${own} version`);
    expect(result.stdout).not.toContain("started");
  });

  it("refuses a folder in which npm hides a part of every path", async () => {
    const result = await build(own, { folder: randomUUID() });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("UUID");
    expect(result.stdout).not.toContain("started");
  });

  it("starts with the downloads otherwise", async () => {
    const result = await build(own);
    expect(result.status).toBe(99);
    expect(result.stdout).toContain("started curl");
  });
});
