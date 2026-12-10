import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  MAX_SKILL_DISCOVERY_DEPTH,
  MAX_SKILL_FILE_BYTES,
  MAX_SKILL_FILES,
  SkillsManager,
} from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";

it("keeps digest compatibility and bounds files that grow after validation", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-digest-stream-"),
  );
  const source = path.join(root, "source");
  const data = path.join(root, "data");
  const store = new RuntimeStore(data);
  const manager = new SkillsManager(store, data);
  try {
    await fs.mkdir(source);
    const manifest =
      "---\nname: stream-digest\ndescription: fixture\n---\nBody.";
    const payload = Buffer.alloc(150_000, 123);
    await fs.writeFile(path.join(source, "SKILL.md"), manifest);
    await fs.writeFile(path.join(source, "payload.bin"), payload);
    await manager.installLocal(source, "global");
    const installed = path.join(data, "skills", "stream-digest");
    const hash = createHash("sha256");
    for (const name of ["SKILL.md", "payload.bin"].sort((a, b) =>
      a.localeCompare(b),
    )) {
      hash.update(name + "\0");
      hash.update(name === "SKILL.md" ? Buffer.from(manifest) : payload);
    }
    const metadata = JSON.parse(
      await fs.readFile(path.join(installed, ".tsunami-source.json"), "utf8"),
    );
    expect(metadata.digest).toBe(hash.digest("hex"));
    const originalOpen = fs.open.bind(fs);
    const largeFile = path.join(installed, "payload.bin");
    let grew = false;
    const open = vi
      .spyOn(fs, "open")
      .mockImplementation(async (target, flags, mode) => {
        if (String(target) === largeFile && flags === "r" && !grew) {
          grew = true;
          await fs.truncate(largeFile, MAX_SKILL_FILE_BYTES + 1);
        }
        return originalOpen(target, flags, mode);
      });
    try {
      await expect(manager.updateLocal(source, "global")).rejects.toThrow(
        /byte limit while hashing/,
      );
      expect(grew).toBe(true);
    } finally {
      open.mockRestore();
    }
    expect(await fs.readdir(path.dirname(installed))).toEqual([
      "stream-digest",
    ]);
    expect(await fs.readFile(path.join(installed, "SKILL.md"), "utf8")).toBe(
      manifest,
    );
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["before", "during"] as const)(
  "rejects installed file growth %s staging before hashing it",
  async (timing) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-installed-budget-"),
    );
    const source = path.join(root, "source");
    const data = path.join(root, "data");
    const store = new RuntimeStore(data);
    const manager = new SkillsManager(store, data);
    try {
      await fs.mkdir(source);
      const manifest =
        "---\nname: installed-budget\ndescription: fixture\n---\nOriginal.";
      await fs.writeFile(path.join(source, "SKILL.md"), manifest);
      await manager.installLocal(source, "global");
      const installed = path.join(data, "skills", "installed-budget");
      const largeFile = path.join(installed, "user-data.bin");
      const grow = async () => {
        const handle = await fs.open(largeFile, "w");
        try {
          await handle.truncate(MAX_SKILL_FILE_BYTES + 1);
        } finally {
          await handle.close();
        }
      };
      if (timing === "before") await grow();
      const originalCopy = fs.cp.bind(fs);
      const copy = vi
        .spyOn(fs, "cp")
        .mockImplementationOnce(async (from, to, options) => {
          await originalCopy(from, to, options);
          if (timing === "during") await grow();
        });
      const read = vi.spyOn(fs, "readFile");
      try {
        await expect(manager.updateLocal(source, "global")).rejects.toThrow(
          /file exceeds/,
        );
        expect(
          read.mock.calls.some(([target]) => String(target) === largeFile),
        ).toBe(false);
      } finally {
        read.mockRestore();
        copy.mockRestore();
      }
      expect((await fs.stat(largeFile)).size).toBe(MAX_SKILL_FILE_BYTES + 1);
      expect(await fs.readFile(path.join(installed, "SKILL.md"), "utf8")).toBe(
        manifest,
      );
      expect(await fs.readdir(path.dirname(installed))).toEqual([
        "installed-budget",
      ]);
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("rejects oversized manifests before reading them on install and update", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-skill-manifest-limit-"),
  );
  const source = path.join(root, "source");
  const data = path.join(root, "data");
  const store = new RuntimeStore(data);
  const manager = new SkillsManager(store, data);
  try {
    await fs.mkdir(source);
    const manifest = path.join(source, "SKILL.md");
    const handle = await fs.open(manifest, "w");
    try {
      await handle.truncate(MAX_SKILL_FILE_BYTES + 1);
    } finally {
      await handle.close();
    }
    const read = vi.spyOn(fs, "readFile");
    try {
      await expect(manager.installLocal(source, "global")).rejects.toThrow(
        /file exceeds/,
      );
      await expect(manager.updateLocal(source, "global")).rejects.toThrow(
        /file exceeds/,
      );
      expect(
        read.mock.calls.some(([target]) => String(target) === manifest),
      ).toBe(false);
      expect(store.listSkills()).toEqual([]);
    } finally {
      read.mockRestore();
    }
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects deep empty content trees on install and preserves the installed skill on update", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-skill-depth-"));
  const data = path.join(root, "data");
  const source = path.join(root, "source");
  const store = new RuntimeStore(data);
  const manager = new SkillsManager(store, data);
  try {
    await fs.mkdir(source);
    const manifest =
      "---\nname: depth-fixture\ndescription: fixture\n---\nOriginal body.";
    await fs.writeFile(path.join(source, "SKILL.md"), manifest);
    await manager.installLocal(source, "global");
    const nested = path.join(
      source,
      ...Array.from({ length: MAX_SKILL_DISCOVERY_DEPTH + 1 }, () => "d"),
    );
    await fs.mkdir(nested, { recursive: true });
    await expect(manager.installLocal(source, "project", root)).rejects.toThrow(
      /tree.*depth limit/,
    );
    await expect(
      fs.access(path.join(root, ".tsunami", "skills", "depth-fixture")),
    ).rejects.toThrow();
    await expect(manager.updateLocal(source, "global")).rejects.toThrow(
      /tree.*depth limit/,
    );
    expect(
      await fs.readFile(
        path.join(data, "skills", "depth-fixture", "SKILL.md"),
        "utf8",
      ),
    ).toBe(manifest);
    expect(
      (await fs.readdir(path.join(data, "skills"))).some(
        (name) => name.includes(".staging-") || name.includes(".previous-"),
      ),
    ).toBe(false);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects an oversized local skill tree before copying it into managed storage", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-skill-budget-"),
  );
  const data = path.join(root, "data");
  const source = path.join(root, "source");
  const store = new RuntimeStore(data);
  const manager = new SkillsManager(store, data);
  try {
    const many = path.join(source, "too-many");
    await fs.mkdir(path.join(many, "scripts"), { recursive: true });
    await fs.writeFile(
      path.join(many, "SKILL.md"),
      `---\nname: too-many\ndescription: fixture\n---\n`,
    );
    for (let i = 0; i < MAX_SKILL_FILES; i++)
      await fs.writeFile(path.join(many, "scripts", `f${i}.txt`), "x");
    await expect(manager.installLocal(many, "global")).rejects.toThrow(
      /file installation limit/,
    );
    await expect(
      fs.access(path.join(data, "skills", "too-many")),
    ).rejects.toThrow();

    const large = path.join(source, "large");
    await fs.mkdir(large, { recursive: true });
    await fs.writeFile(
      path.join(large, "SKILL.md"),
      `---\nname: large\ndescription: fixture\n---\n`,
    );
    await fs.writeFile(
      path.join(large, "payload.bin"),
      Buffer.alloc(MAX_SKILL_FILE_BYTES + 1),
    );
    await expect(manager.installLocal(large, "global")).rejects.toThrow(
      /file exceeds/,
    );
    await expect(
      fs.access(path.join(data, "skills", "large")),
    ).rejects.toThrow();
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
