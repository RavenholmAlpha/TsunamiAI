import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pushRemote } from "../src/runtime/host.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function repo(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-push-"));
  roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  return root;
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd });

describe("pushRemote", () => {
  it("returns undefined without remotes", async () => {
    expect(await pushRemote(await repo(), "main")).toBeUndefined();
  });

  it("uses the only remote when it is not called origin", async () => {
    const root = await repo();
    git(root, "remote", "add", "upstream", "https://example.invalid/u.git");
    expect(await pushRemote(root, "main")).toBe("upstream");
  });

  it("prefers origin, then remote.pushDefault", async () => {
    const root = await repo();
    git(root, "remote", "add", "fork", "https://example.invalid/f.git");
    git(root, "remote", "add", "origin", "https://example.invalid/o.git");
    expect(await pushRemote(root, "main")).toBe("origin");
    git(root, "config", "remote.pushDefault", "fork");
    expect(await pushRemote(root, "main")).toBe("fork");
  });
});
