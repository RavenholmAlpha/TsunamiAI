import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installSearchTools } from "../src/runtime/search-tools.js";

// Header-only fixture: deliberately not executable and never launched.
function peFixture(): Buffer {
  const bytes = Buffer.alloc(256);
  bytes.write("MZ", 0);
  bytes.writeUInt32LE(64, 0x3c);
  bytes.writeUInt32LE(0x00004550, 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(112, 84);
  bytes.writeUInt16LE(0x0002, 86);
  bytes.writeUInt16LE(0x20b, 88);
  return bytes;
}

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-search-tools-"),
  );
  roots.push(root);
  const source = path.join(root, "upstream", "search-tools");
  const agent = path.join(root, "agent");
  await fs.mkdir(source, { recursive: true });
  const files: Record<string, string> = {};
  for (const tool of ["rg", "fd"]) {
    const name = tool + (process.platform === "win32" ? ".exe" : "");
    const bytes = Buffer.from(`synthetic-${tool}-not-executable`);
    files[name] = crypto.createHash("sha256").update(bytes).digest("hex");
    await fs.writeFile(path.join(source, name), bytes);
  }
  const manifest = { platform: process.platform, arch: process.arch, files };
  await fs.writeFile(
    path.join(source, "manifest.json"),
    JSON.stringify(manifest),
  );
  return { root, agent, source, manifest };
}

describe("packaged search tool integrity", () => {
  it("stages the reviewed Windows bundle and refuses missing source or modified licenses", async () => {
    const f = await fixture();
    const files: Record<string, string> = {};
    for (const name of ["rg.exe", "fd.exe", "LICENSES.txt"]) {
      const bytes = name.endsWith(".exe")
        ? peFixture()
        : Buffer.from(`fixture-${name}`);
      files[name] = crypto.createHash("sha256").update(bytes).digest("hex");
      await fs.writeFile(path.join(f.source, name), bytes);
    }
    await fs.writeFile(
      path.join(f.source, "manifest.json"),
      JSON.stringify({ platform: "win32", arch: "x64", files }),
    );
    const script = path.resolve("scripts/stage-search-tools.mjs");
    const run = (source: string) =>
      spawnSync(process.execPath, [script], {
        cwd: f.root,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          TSUNAMI_SEARCH_TOOLS_SOURCE: source,
        },
        encoding: "utf8",
        timeout: 10000,
      });
    expect(run("").status).not.toBe(0);
    const valid = run(f.source);
    expect(valid.status, valid.stderr).toBe(0);
    expect(
      (await fs.readdir(path.join(f.root, "dist-search-tools"))).sort(),
    ).toEqual(["LICENSES.txt", "fd.exe", "manifest.json", "rg.exe"]);
    const original = await fs.readFile(
      path.join(f.root, "dist-search-tools", "rg.exe"),
    );
    const malformed = [
      Buffer.from("not an exe"),
      peFixture(),
      peFixture(),
      peFixture(),
      peFixture(),
      peFixture(),
    ];
    malformed[1]!.writeUInt16LE(0x14c, 68); // x86
    malformed[2]!.writeUInt16LE(0x2002, 86); // DLL
    malformed[3]!.writeUInt32LE(0xffffffff, 0x3c); // invalid header offset
    malformed[4]!.writeUInt16LE(0x10b, 88); // PE32 rather than PE32+
    malformed[5]!.writeUInt16LE(300, 84); // truncated optional header
    for (const bytes of malformed) {
      await fs.writeFile(path.join(f.source, "rg.exe"), bytes);
      files["rg.exe"] = crypto.createHash("sha256").update(bytes).digest("hex");
      await fs.writeFile(
        path.join(f.source, "manifest.json"),
        JSON.stringify({ platform: "win32", arch: "x64", files }),
      );
      const invalidImage = run(f.source);
      expect(invalidImage.status).not.toBe(0);
      expect(invalidImage.stderr).toMatch(/PE|Windows x64/);
      expect(
        await fs.readFile(path.join(f.root, "dist-search-tools", "rg.exe")),
      ).toEqual(original);
    }
    await fs.writeFile(path.join(f.source, "rg.exe"), original);
    files["rg.exe"] = crypto
      .createHash("sha256")
      .update(original)
      .digest("hex");
    await fs.writeFile(
      path.join(f.source, "manifest.json"),
      JSON.stringify({ platform: "win32", arch: "x64", files }),
    );
    await fs.writeFile(path.join(f.source, "LICENSES.txt"), "tampered");
    const invalid = run(f.source);
    expect(invalid.status).not.toBe(0);
    expect(invalid.stderr).toContain("Integrity check failed: LICENSES.txt");
  });
  it("refuses linked bin directories and validates all destination types before writes", async () => {
    const f = await fixture();
    const outside = path.join(f.root, "outside");
    await fs.mkdir(outside);
    await fs.mkdir(f.agent);
    await fs.writeFile(path.join(outside, "keep.txt"), "unchanged");
    await fs.symlink(
      outside,
      path.join(f.agent, "bin"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(installSearchTools(f.root, f.agent)).rejects.toThrow(
      /regular directory/,
    );
    expect(await fs.readdir(outside)).toEqual(["keep.txt"]);
    const secondAgent = path.join(f.root, "second-agent");
    const bin = path.join(secondAgent, "bin");
    await fs.mkdir(bin, { recursive: true });
    const suffix = process.platform === "win32" ? ".exe" : "";
    await fs.writeFile(path.join(bin, `rg${suffix}`), "existing rg");
    await fs.mkdir(path.join(bin, `fd${suffix}`));
    await expect(installSearchTools(f.root, secondAgent)).rejects.toThrow(
      /regular file/,
    );
    expect(await fs.readFile(path.join(bin, `rg${suffix}`), "utf8")).toBe(
      "existing rg",
    );
  });

  it("preserves installed tools when publication fails and permits retry", async () => {
    const f = await fixture();
    const bin = path.join(f.agent, "bin");
    await fs.mkdir(bin, { recursive: true });
    const names = Object.keys(f.manifest.files);
    for (const name of names)
      await fs.writeFile(path.join(bin, name), `original-${name}`);
    const rename = vi
      .spyOn(fs, "rename")
      .mockRejectedValueOnce(new Error("fixture publish failure"));
    try {
      await expect(installSearchTools(f.root, f.agent)).rejects.toThrow(
        "fixture publish failure",
      );
    } finally {
      rename.mockRestore();
    }
    expect((await fs.readdir(bin)).sort()).toEqual(names.sort());
    for (const name of names)
      expect(await fs.readFile(path.join(bin, name), "utf8")).toBe(
        `original-${name}`,
      );
    await installSearchTools(f.root, f.agent);
    for (const name of names)
      expect(await fs.readFile(path.join(bin, name))).toEqual(
        await fs.readFile(path.join(f.source, name)),
      );
    expect((await fs.readdir(bin)).sort()).toEqual(names.sort());
  });

  it("cleans partial temporary writes without damaging installed tools", async () => {
    const f = await fixture();
    const bin = path.join(f.agent, "bin");
    await fs.mkdir(bin, { recursive: true });
    const names = Object.keys(f.manifest.files);
    for (const name of names)
      await fs.writeFile(path.join(bin, name), `previous-${name}`);
    const originalOpen = fs.open.bind(fs);
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    const open = vi
      .spyOn(fs, "open")
      .mockImplementationOnce(async (target, flags, mode) => {
        handle = await originalOpen(target, flags, mode);
        const write = handle.writeFile.bind(handle);
        vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
          await write(Buffer.from("partial"));
          throw new Error("fixture partial disk write");
        });
        return handle;
      });
    try {
      await expect(installSearchTools(f.root, f.agent)).rejects.toThrow(
        "fixture partial disk write",
      );
      expect(handle?.fd).toBe(-1);
    } finally {
      open.mockRestore();
    }
    expect((await fs.readdir(bin)).sort()).toEqual(names.sort());
    for (const name of names)
      expect(await fs.readFile(path.join(bin, name), "utf8")).toBe(
        `previous-${name}`,
      );
    await installSearchTools(f.root, f.agent);
    for (const name of names)
      expect(await fs.readFile(path.join(bin, name))).toEqual(
        await fs.readFile(path.join(f.source, name)),
      );
  });

  it("installs verified tools in the private Engine bin", async () => {
    const f = await fixture();
    await installSearchTools(f.root, f.agent);
    for (const name of Object.keys(f.manifest.files)) {
      expect(await fs.readFile(path.join(f.agent, "bin", name))).toEqual(
        await fs.readFile(path.join(f.source, name)),
      );
    }
  });
  it("validates all files before installing any tool", async () => {
    const f = await fixture();
    const name = "fd" + (process.platform === "win32" ? ".exe" : "");
    await fs.writeFile(path.join(f.source, name), "tampered");
    await expect(installSearchTools(f.root, f.agent)).rejects.toThrow(
      /integrity/,
    );
    await expect(fs.access(path.join(f.agent, "bin"))).rejects.toThrow();
  });
  it("rejects wrong architecture and missing resources", async () => {
    const f = await fixture();
    await fs.writeFile(
      path.join(f.source, "manifest.json"),
      JSON.stringify({ ...f.manifest, arch: "wrong" }),
    );
    await expect(installSearchTools(f.root, f.agent)).rejects.toThrow(
      /architecture/,
    );
    await expect(
      installSearchTools(path.join(f.root, "missing"), f.agent),
    ).rejects.toThrow();
  });
});
