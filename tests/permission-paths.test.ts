import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";

interface Decision {
  needsApproval: boolean;
  invalid?: string;
}
interface Extension {
  decision(event: { toolName: string; input: { path: string } }): Decision;
}
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-path-policy-"));
  roots.push(root);
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  await fs.mkdir(project);
  await fs.mkdir(outside);
  const load = async (projectRoot = project) => {
    const file = path.join(root, `permission-${crypto.randomUUID()}.mjs`);
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot,
        permissionMode: "auto",
        includeCompatibilityTools: false,
        mutatingVaultTools: [],
      }),
    );
    return (await import(pathToFileURL(file).href)) as Extension;
  };
  return { root, project, outside, load };
}

function decide(ext: Extension, value: string, toolName = "read") {
  return ext.decision({ toolName, input: { path: value } });
}

const linkType = process.platform === "win32" ? "junction" : "dir";

describe("generated physical-path permission boundary", () => {
  it("requires approval for external links and new files beneath them", async () => {
    const f = await fixture();
    await fs.writeFile(path.join(f.outside, "secret.txt"), "secret");
    await fs.symlink(f.outside, path.join(f.project, "linked"), linkType);
    const ext = await f.load();
    for (const tool of [
      "read",
      "write",
      "edit",
      "grep",
      "find",
      "ls",
      "read_file",
      "write_file",
    ]) {
      const result = decide(ext, "linked/secret.txt", tool);
      expect(result.invalid).toBeUndefined();
      expect(result.needsApproval, tool).toBe(true);
    }
    expect(
      decide(ext, "linked/new/nested/file.txt", "write").needsApproval,
    ).toBe(true);
  });

  it("allows internal links, absent local files, and a linked project root", async () => {
    const f = await fixture();
    const folder = path.join(f.project, "folder");
    await fs.mkdir(folder);
    await fs.symlink(folder, path.join(f.project, "linked"), linkType);
    const alias = path.join(f.root, "project-alias");
    await fs.symlink(f.project, alias, linkType);
    for (const ext of [await f.load(), await f.load(alias)]) {
      for (const value of [
        "folder/missing.txt",
        "linked/new/file.txt",
        "new/child/file.txt",
      ]) {
        expect(decide(ext, value, "write")).toMatchObject({
          needsApproval: false,
        });
        expect(decide(ext, value, "write").invalid).toBeUndefined();
      }
    }
  });

  it("resolves home, at-prefix and file URLs before judging containment", async () => {
    const f = await fixture();
    const ext = await f.load();
    for (const value of [
      "~",
      "~/outside.txt",
      "@" + f.outside,
      pathToFileURL(f.outside).href,
    ]) {
      const result = decide(ext, value);
      expect(result.invalid, value).toBeUndefined();
      expect(result.needsApproval, value).toBe(true);
    }
    expect(decide(ext, "@local.txt").needsApproval).toBe(false);
    expect(
      decide(ext, pathToFileURL(path.join(f.project, "local.txt")).href)
        .needsApproval,
    ).toBe(false);
    expect(decide(ext, "@").invalid).toBeDefined();
    expect(decide(ext, "file:///%zz").invalid).toBeDefined();
  });

  it("rejects dangling links instead of treating them as new directories", async () => {
    const f = await fixture();
    await fs.symlink(
      path.join(f.root, "missing"),
      path.join(f.project, "dangling"),
      linkType,
    );
    const ext = await f.load();
    expect(decide(ext, "dangling/new.txt", "write").invalid).toBeDefined();
  });

  it("keeps compatibility paths literal instead of expanding native aliases", async () => {
    const f = await fixture();
    const ext = await f.load();
    expect(decide(ext, "~/local.txt", "read_file").needsApproval).toBe(false);
    expect(decide(ext, "@local.txt", "write_file").needsApproval).toBe(false);
  });

  it.skipIf(process.platform !== "win32")(
    "normalizes Windows shell-drive paths",
    async () => {
      const f = await fixture();
      const ext = await f.load();
      const drive = f.outside.charAt(0).toLowerCase();
      const suffix = f.outside.slice(3).replaceAll("\\", "/");
      for (const value of [
        `/${drive}/${suffix}`,
        `/mnt/${drive}/${suffix}`,
        `/cygdrive/${drive}/${suffix}`,
      ]) {
        expect(decide(ext, value).invalid).toBeUndefined();
        expect(decide(ext, value).needsApproval, value).toBe(true);
      }
    },
  );
});
