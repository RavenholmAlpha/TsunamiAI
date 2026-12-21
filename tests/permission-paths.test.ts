import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";
import type { PermissionMode } from "../src/shared/contracts.js";

interface Decision {
  needsApproval: boolean;
  invalid?: string;
  target?: string;
}
interface Extension {
  decision(event: {
    toolName: string;
    input: { path: string } | { source: string };
  }): Decision;
  default(engine: {
    on(event: string, handler: (event: unknown) => void): void;
  }): void;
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
  await fs.writeFile(path.join(project, "present.txt"), "");
  await fs.mkdir(outside);
  const load = async (
    projectRoot = project,
    permissionMode: PermissionMode = "auto",
  ) => {
    const file = path.join(root, `permission-${crypto.randomUUID()}.mjs`);
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot,
        permissionMode,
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

  it("judges absolute paths by place, not by spelling", async () => {
    const f = await fixture();
    const alias = path.join(f.root, "project-alias");
    await fs.symlink(f.project, alias, linkType);
    const upper = path.join(f.root, "PROJECT");
    const names = [f.project, await fs.realpath(f.project), alias];
    // APFS ignores case by default.
    if (
      await fs.access(upper).then(
        () => true,
        () => false,
      )
    )
      names.push(upper);
    for (const root of names) {
      const ext = await f.load(root);
      for (const tool of ["read", "write", "read_file", "write_file"]) {
        for (const name of names)
          for (const file of ["present.txt", "new/absent.txt"])
            expect(
              decide(ext, path.join(name, file), tool),
              `${tool} ${path.join(name, file)} in ${root}`,
            ).toMatchObject({ needsApproval: false, invalid: undefined });
        expect(
          decide(ext, path.join(f.outside, "x.txt"), tool).needsApproval,
        ).toBe(true);
        expect(decide(ext, `${root}-other/x.txt`, tool).needsApproval).toBe(
          true,
        );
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

  it("judges the place that a name with another kind of space leads to", async () => {
    const f = await fixture();
    const wide = "\u3000";
    await fs.mkdir(path.join(f.project, `图${wide}表`));
    await fs.mkdir(path.join(f.root, `外${wide}部`));
    await fs.symlink(
      path.join(f.root, `外${wide}部`),
      path.join(f.project, `链${wide}接`),
      linkType,
    );
    const ext = await f.load();
    for (const tool of ["read", "write", "read_file", "write_file"]) {
      for (const inside of [`图${wide}表/a.md`, "图 表/a.md"])
        for (const value of [inside, path.join(f.project, inside)])
          expect(decide(ext, value, tool), `${tool} ${value}`).toMatchObject({
            needsApproval: false,
            invalid: undefined,
          });
      for (const outside of [
        path.join(f.root, "外 部", "a.md"),
        `链${wide}接/a.md`,
        "链 接/a.md",
      ])
        expect(decide(ext, outside, tool).needsApproval, outside).toBe(true);
    }
  });

  it("judges the file that a read finds under a name in another case", async (context) => {
    const f = await fixture();
    // A file system that tells the cases apart finds nothing under these names.
    await fs
      .access(path.join(f.project, "PRESENT.TXT"))
      .catch(() => context.skip());
    const curly = "\u2019";
    await fs.writeFile(path.join(f.outside, "secret.txt"), "secret");
    await fs.symlink(
      f.outside,
      path.join(f.project, `Bob${curly}s dir`),
      linkType,
    );
    await fs.symlink(
      f.outside,
      path.join(f.project, "Shots 9.00\u202FAM.d"),
      linkType,
    );
    await fs.mkdir(path.join(f.project, "Cal's dir"));
    await fs.symlink(
      f.outside,
      path.join(f.project, `Cal${curly}s dir`),
      linkType,
    );
    await fs.writeFile(path.join(f.project, `It${curly}s here.md`), "");
    // The project may also be stored in another case than the disk has it.
    for (const root of [f.project, path.join(f.root, "PROJECT")]) {
      const ext = await f.load(root);
      for (const tool of ["read", "read_file"]) {
        for (const outside of [
          "bob's dir/secret.txt",
          "BOB'S DIR/SECRET.TXT",
          "shots 9.00 am.d/secret.txt",
          "Cal's dir/secret.txt",
          "cal's dir/secret.txt",
        ])
          expect(
            decide(ext, outside, tool),
            `${tool} ${outside} in ${root}`,
          ).toMatchObject({ needsApproval: true, invalid: undefined });
        for (const inside of [
          "it's here.md",
          "IT'S HERE.MD",
          "cal's dir/absent.txt",
        ])
          expect(
            decide(ext, inside, tool),
            `${tool} ${inside} in ${root}`,
          ).toMatchObject({ needsApproval: false, invalid: undefined });
      }
      for (const tool of ["write", "edit", "write_file"])
        expect(
          decide(ext, `BOB${curly}S DIR/new.txt`, tool).needsApproval,
          `${tool} in ${root}`,
        ).toBe(true);
    }
    // Beside this project lies a folder whose name differs from its own only in the apostrophe.
    const mine = path.join(f.root, "Eve's project");
    const beside = path.join(f.root, `Eve${curly}s project`);
    await fs.mkdir(mine);
    await fs.mkdir(beside);
    await fs.writeFile(path.join(beside, "only-there.txt"), "");
    const ext = await f.load(mine);
    for (const tool of ["read", "read_file"])
      expect(decide(ext, "Only-There.txt", tool), tool).toMatchObject({
        needsApproval: true,
        invalid: undefined,
      });
  });

  it("finds the name that is typed in another case and with another space", async (context) => {
    const f = await fixture();
    // A file system that tells the cases apart has no file of these names.
    await fs
      .access(path.join(f.project, "PRESENT.TXT"))
      .catch(() => context.skip());
    const hard = "\u00A0";
    await fs.writeFile(path.join(f.project, `a${hard}b.txt`), "");
    await fs.symlink(
      f.outside,
      path.join(f.project, `nb${hard}link`),
      linkType,
    );
    for (const root of [f.project, path.join(f.root, "PROJECT")]) {
      const ext = await f.load(root);
      for (const tool of ["read", "write", "edit", "read_file", "write_file"]) {
        expect(
          decide(ext, "A B.TXT", tool),
          `${tool} in ${root}`,
        ).toMatchObject({
          needsApproval: false,
          invalid: undefined,
          target: path.join(root, `a${hard}b.txt`),
        });
        expect(
          decide(ext, "NB LINK/new.txt", tool).needsApproval,
          `${tool} in ${root}`,
        ).toBe(true);
      }
    }
  });

  it.skipIf(process.platform === "win32")(
    "judges a name also where a folder can be entered but not listed",
    async () => {
      const f = await fixture();
      await fs.writeFile(path.join(f.outside, "secret.txt"), "secret");
      await fs.symlink(f.outside, path.join(f.project, "Bob\u2019s dir"));
      const ext = await f.load();
      for (const folder of [f.root, f.project]) {
        const { mode } = await fs.stat(folder);
        await fs.chmod(folder, 0o311);
        try {
          for (const tool of ["read", "read_file"]) {
            expect(
              decide(ext, "absent.txt", tool),
              `${tool} with ${folder} closed`,
            ).toMatchObject({ needsApproval: false, invalid: undefined });
            expect(
              decide(ext, "Bob's dir/secret.txt", tool),
              `${tool} with ${folder} closed`,
            ).toMatchObject({ needsApproval: true, invalid: undefined });
          }
        } finally {
          await fs.chmod(folder, mode);
        }
      }
    },
  );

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

  it("reads what the app itself points the model to without a question", async () => {
    const f = await fixture();
    const skills = path.join(f.root, "skills");
    const skill = path.join(skills, "sci-research");
    await fs.mkdir(skill, { recursive: true });
    await fs.symlink(f.outside, path.join(skill, "linked"), linkType);
    const [own, alone] = [
      path.join(skill, "SKILL.md"),
      path.join(skills, "one.md"),
    ];
    for (const file of [own, alone]) await fs.writeFile(file, "");
    const log = path.join(os.tmpdir(), "tsunami-bash-0123456789abcdef.log");
    const ext = await f.load();
    ext.default({
      on: (name, handler) => {
        if (name !== "before_agent_start") return;
        handler({
          systemPromptOptions: {
            skills: [own, alone].map((filePath) => ({
              filePath,
              baseDir: path.dirname(filePath),
            })),
          },
        });
      },
    });
    for (const tool of ["read", "read_file", "grep", "ls"])
      for (const file of [own, skill, alone, log])
        expect(decide(ext, file, tool).needsApproval, `${tool} ${file}`).toBe(
          false,
        );
    for (const file of [
      path.join(skill, "linked", "secret.txt"),
      path.join(skills, "another", "SKILL.md"),
      path.join(os.tmpdir(), "tsunami-bash-0123456789abcdef.log.txt"),
      path.join(os.tmpdir(), "other.log"),
    ])
      expect(decide(ext, file).needsApproval, file).toBe(true);
    for (const file of [own, log])
      expect(decide(ext, file, "write").needsApproval, file).toBe(true);
  });

  it("asks before a file from outside goes into the library, also with full access", async () => {
    const f = await fixture();
    const ext = await f.load(f.project, "full");
    const ingest = (source: string) =>
      ext.decision({ toolName: "sci_ingest", input: { source } }).needsApproval;
    expect(ingest("present.txt")).toBe(false);
    expect(ingest(path.join(f.outside, "paper.pdf"))).toBe(true);
    expect(ingest("~/paper.pdf")).toBe(true);
  });
});
