import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadExtensions } from "../engine/packages/coding-agent/dist/core/extensions/loader.js";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function fixture() {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-compat-tools-")),
  );
  roots.push(root);
  const project = path.join(root, "project");
  await fs.mkdir(project);
  /** The tools as the Engine registers them; commands run for real. */
  const load = async (projectRoot = project) => {
    const file = path.join(root, `extension-${crypto.randomUUID()}.mjs`);
    await fs.writeFile(
      file,
      buildPermissionExtension({
        projectRoot,
        permissionMode: "auto",
        includeCompatibilityTools: true,
        mutatingVaultTools: [],
      }),
    );
    const { extensions, errors } = await loadExtensions([file], projectRoot);
    expect(errors).toEqual([]);
    return async (
      name: string,
      params: Record<string, unknown> = {},
      signal?: AbortSignal,
    ) => {
      const { definition } = extensions[0]!.tools.get(name)!;
      const { content } = await definition.execute(
        "call",
        params,
        signal,
        undefined,
        undefined as never,
      );
      return (content[0] as { text: string }).text;
    };
  };
  return { root, project, load };
}

describe("compatibility tools", () => {
  it("accept the absolute path of a file in a project opened through a link", async () => {
    const { root, project, load } = await fixture();
    const link = path.join(root, "link");
    await fs.symlink(
      project,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    const call = await load(link);
    // The Engine tells the model the folder without links.
    const file = path.join(project, "notes", "a.md");
    expect(await call("write_file", { path: file, content: "text" })).toBe(
      `Wrote ${path.join("notes", "a.md")}`,
    );
    expect(await call("read_file", { path: file })).toBe("text");
    expect(await call("read_file", { path: "notes/a.md" })).toBe("text");
    // Whoever allowed a file outside the project was asked before the tool runs.
    const outside = path.join(`${link}-other`, "a.md");
    expect(await call("write_file", { path: outside, content: "x" })).toBe(
      `Wrote ${outside}`,
    );
  });

  it("read_file gives a long file in parts", async () => {
    const { project, load } = await fixture();
    await fs.writeFile(
      path.join(project, "long.txt"),
      "0123456789\n".repeat(500_000),
    );
    const call = await load();
    const part = await call("read_file", { path: "long.txt" });
    expect(part.length).toBeLessThan(60_000);
    expect(part).toContain("Use offset=2001 to continue");
    expect(
      await call("read_file", { path: "long.txt", offset: 500_000, limit: 1 }),
    ).toMatch(/^0123456789\n/);
  });

  it("read_file names the file in its advice as the model can use it", async () => {
    const { root, load } = await fixture();
    const project = path.join(root, "量子\u3000项目");
    await fs.mkdir(project);
    const file = path.join(project, "oneline.txt");
    await fs.writeFile(file, "x".repeat(200_000));
    const call = await load(project);
    expect(await call("read_file", { path: "oneline.txt" })).toContain(
      "Use bash: sed -n '1p' oneline.txt | head -c",
    );
    expect(await call("read_file", { path: file })).toContain(
      `Use bash: sed -n '1p' ${file} | head -c`,
    );
  });

  it.skipIf(process.platform === "win32")(
    "run_command finds programs in the order of PATH, like bash does",
    async () => {
      const { root, load } = await fixture();
      const bin = path.join(root, "bin");
      await fs.mkdir(bin);
      await fs.writeFile(path.join(bin, "python3"), "#!/bin/sh\necho own\n", {
        mode: 0o755,
      });
      vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
      const call = await load();
      expect(await call("run_command", { command: "python3" })).toBe("own\n");
    },
  );

  describe.skipIf(process.platform === "win32")("run_command", () => {
    const running = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    /** A command that waits for a program it has started. */
    async function waiting() {
      const { project, load } = await fixture();
      const file = path.join(project, "pid");
      return {
        call: await load(),
        command: "echo begin; sleep 60 & echo $! > pid; wait",
        started: () =>
          vi.waitFor(async () => {
            const pid = Number(await fs.readFile(file, "utf8"));
            expect(pid).toBeGreaterThan(0);
            return pid;
          }),
      };
    }

    it("ends everything the command started when the run is stopped", async () => {
      const { call, command, started } = await waiting();
      const controller = new AbortController();
      const result = call("run_command", { command }, controller.signal);
      const pid = await started();
      expect(running(pid)).toBe(true);
      controller.abort();
      expect(await result).toBe("begin\n\n\nCommand aborted");
      await expect.poll(() => running(pid)).toBe(false);
    });

    it("ends everything after the time limit and says so", async () => {
      const { call, command, started } = await waiting();
      const result = call("run_command", { command, timeoutMs: 1_500 });
      const pid = await started();
      expect(await result).toBe(
        "begin\n\n\nCommand timed out after 1.5 seconds",
      );
      await expect.poll(() => running(pid)).toBe(false);
    });

    it("does not wait for a program left in the background", async () => {
      const { call, started } = await waiting();
      const command = "sleep 60 & echo $! > pid; echo ready";
      expect(await call("run_command", { command })).toBe("ready\n");
      process.kill(await started());
    });

    it("keeps characters whole that arrive in two parts", async () => {
      const { call } = await waiting();
      const command = "printf '\\350\\256'; sleep 0.3; printf '\\272文'";
      expect(await call("run_command", { command })).toBe("论文");
    });
  });

  it("git_status and git_diff show Chinese file names", async () => {
    const { project, load } = await fixture();
    const git = (...args: string[]) =>
      expect(spawnSync("git", args, { cwd: project }).status).toBe(0);
    git("init", "-q");
    await fs.writeFile(path.join(project, "论文.md"), "旧\n");
    git("add", "-A");
    await fs.writeFile(path.join(project, "论文.md"), "新\n");
    const call = await load();
    expect(await call("git_status")).toContain("论文.md");
    expect(await call("git_diff")).toContain("b/论文.md");
    expect(await call("git_diff", { staged: true })).toContain("b/论文.md");
  });
});
