import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { executeTool, MAX_READ_FILE_BYTES } from "../src/runtime/tools.js";

it("bounds formatted output and reports omitted long lines", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-read-output-"));
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    await fs.writeFile(
      path.join(root, "file.txt"),
      "first\n" + "x".repeat(1024 * 1024) + "\nlast",
    );
    const result = await executeTool(
      "read_file",
      { path: "file.txt" },
      context,
    );
    expect(result.state).toBe("succeeded");
    expect(result.text).toBe(
      "1: first\n[read output truncated by safety limits]",
    );
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(
      1024 * 1024 + 64,
    );
    const tail = await executeTool(
      "read_file",
      { path: "file.txt", startLine: 3, endLine: 3 },
      context,
    );
    expect(tail.text).toBe("3: last");
    const fractional = await executeTool(
      "read_file",
      { path: "file.txt", startLine: 3.5, endLine: 3.9 },
      context,
    );
    expect(fractional.text).toBe("3: last");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("closes a read handle when cancelled during open", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-read-cancel-"));
  const controller = new AbortController();
  const originalOpen = fs.open.bind(fs);
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    await fs.writeFile(
      path.join(root, "file.txt"),
      "content must not be returned",
    );
    const open = vi
      .spyOn(fs, "open")
      .mockImplementationOnce(async (target, flags, mode) => {
        handle = await originalOpen(target, flags, mode);
        controller.abort();
        return handle;
      });
    try {
      const result = await executeTool(
        "read_file",
        { path: "file.txt" },
        {
          cwd: root,
          permissionMode: "auto",
          signal: controller.signal,
          requestApproval: async () => true,
        },
      );
      expect(result.state).toBe("cancelled");
      expect(result.text).not.toContain("content must not be returned");
      expect(handle?.fd).toBe(-1);
    } finally {
      open.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("bounds read_file input and preserves line-range formatting", async () => {
  // The tool opens the real path; macOS reaches its temporary folder through
  // a link.
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-read-budget-")),
  );
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  const target = path.join(root, "file.txt");
  try {
    await fs.writeFile(target, "first\r\nsecond\r\nthird");
    const ordinary = await executeTool(
      "read_file",
      { path: "file.txt", startLine: 2, endLine: 3 },
      context,
    );
    expect(ordinary).toMatchObject({
      state: "succeeded",
      text: "2: second\n3: third",
    });
    expect((await executeTool("read_file", { path: "." }, context)).state).toBe(
      "failed",
    );
    await fs.truncate(target, MAX_READ_FILE_BYTES + 1);
    const oversized = await executeTool(
      "read_file",
      { path: "file.txt" },
      context,
    );
    expect(oversized.state).toBe("failed");
    expect(oversized.text).toContain("4 MiB input limit");
    await fs.writeFile(target, "small");
    const originalOpen = fs.open.bind(fs);
    const handles: Awaited<ReturnType<typeof fs.open>>[] = [];
    const open = vi
      .spyOn(fs, "open")
      .mockImplementation(async (file, flags, mode) => {
        if (String(file) === target)
          await fs.truncate(target, MAX_READ_FILE_BYTES * 2);
        const handle = await originalOpen(file, flags, mode);
        handles.push(handle);
        return handle;
      });
    try {
      const grown = await executeTool(
        "read_file",
        { path: "file.txt" },
        context,
      );
      expect(grown.state).toBe("failed");
      expect(grown.text).toContain("4 MiB input limit");
      expect(handles).toHaveLength(1);
      expect(handles[0]?.fd).toBe(-1);
    } finally {
      open.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
