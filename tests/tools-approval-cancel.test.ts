import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { executeTool } from "../src/runtime/tools.js";

it.each([false, true])(
  "preserves write targets when cancelled during validation (exists=%s)",
  async (exists) => {
    // The tool works on the real path; macOS reaches its temporary folder
    // through a link.
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-write-abort-")),
    );
    const target = path.join(root, "target.txt");
    const controller = new AbortController();
    try {
      if (exists) await fs.writeFile(target, "original");
      const originalStat = fs.lstat.bind(fs);
      const stat = vi
        .spyOn(fs, "lstat")
        .mockImplementation(async (file, options) => {
          try {
            return await originalStat(file, options);
          } finally {
            if (String(file) === target) controller.abort();
          }
        });
      try {
        const result = await executeTool(
          "write_file",
          { path: "target.txt", content: "replacement" },
          {
            cwd: root,
            permissionMode: "auto",
            signal: controller.signal,
            requestApproval: async () => true,
          },
        );
        expect(result.state).toBe("cancelled");
      } finally {
        stat.mockRestore();
      }
      if (exists) expect(await fs.readFile(target, "utf8")).toBe("original");
      else await expect(fs.access(target)).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("handles an approval rejection after cancellation has already completed", async () => {
  const controller = new AbortController();
  let rejectApproval!: (error: Error) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const decision = new Promise<boolean>((_resolve, reject) => {
    rejectApproval = reject;
  });
  const pending = executeTool(
    "write_file",
    { path: "never-written.txt", content: "unexpected" },
    {
      cwd: os.tmpdir(),
      permissionMode: "ask",
      signal: controller.signal,
      requestApproval: () => {
        started();
        return decision;
      },
    },
  );
  await ready;
  controller.abort();
  expect((await pending).state).toBe("cancelled");
  rejectApproval(new Error("late approval failure"));
  await new Promise<void>((resolve) => setImmediate(resolve));
});

it.each(["write_file", "run_command"])(
  "does not execute %s after cancellation during approval",
  async (tool) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-late-approval-"),
    );
    const controller = new AbortController();
    let approve!: (decision: boolean) => void;
    let approvalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      approvalStarted = resolve;
    });
    const decision = new Promise<boolean>((resolve) => {
      approve = resolve;
    });
    try {
      const pending = executeTool(
        tool,
        tool === "write_file"
          ? { path: "marker.txt", content: "unexpected" }
          : {
              command:
                process.platform === "win32"
                  ? "Set-Content -Path marker.txt -Value unexpected"
                  : "printf unexpected > marker.txt",
            },
        {
          cwd: root,
          permissionMode: "ask",
          signal: controller.signal,
          requestApproval: () => {
            approvalStarted();
            return decision;
          },
        },
      );
      await started;
      controller.abort();
      const result = await pending;
      approve(true);
      expect(result.state).toBe("cancelled");
      expect(result.text).toBe("Tool cancelled before execution");
      await expect(fs.access(path.join(root, "marker.txt"))).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
