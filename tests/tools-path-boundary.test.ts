import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
  executeTool,
  MAX_FILE_TOOL_DEPTH,
  MAX_FILE_TOOL_ENTRIES,
  MAX_SEARCH_FILE_BYTES,
} from "../src/runtime/tools.js";

it.each(["list_files", "search_files"])(
  "cancels %s during directory opening and closes its handle",
  async (tool) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-traversal-abort-"),
    );
    const controller = new AbortController();
    const originalOpen = fs.opendir.bind(fs);
    let opened: Awaited<ReturnType<typeof fs.opendir>> | undefined;
    try {
      await fs.writeFile(path.join(root, "file.txt"), "needle");
      const open = vi
        .spyOn(fs, "opendir")
        .mockImplementationOnce(async (target, options) => {
          opened = await originalOpen(target, options);
          controller.abort();
          return opened;
        });
      try {
        const result = await executeTool(
          tool,
          { path: ".", query: "needle" },
          {
            cwd: root,
            permissionMode: "auto",
            signal: controller.signal,
            requestApproval: async () => true,
          },
        );
        expect(result.state).toBe("cancelled");
        expect(opened).toBeDefined();
        await expect(opened!.read()).rejects.toMatchObject({
          code: "ERR_DIR_CLOSED",
        });
      } finally {
        open.mockRestore();
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("bounds search depth without dropping shallow sibling matches", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-search-depth-"),
  );
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const boundary = path.join(
      root,
      ...Array.from({ length: MAX_FILE_TOOL_DEPTH }, () => "d"),
    );
    await fs.mkdir(path.join(boundary, "too-deep"), { recursive: true });
    await fs.writeFile(path.join(boundary, "boundary.txt"), "needle boundary");
    await fs.writeFile(
      path.join(boundary, "too-deep", "hidden.txt"),
      "needle hidden",
    );
    await fs.writeFile(path.join(root, "sibling.txt"), "needle sibling");
    const result = await executeTool(
      "search_files",
      { path: ".", query: "needle" },
      context,
    );
    expect(result.state).toBe("succeeded");
    expect(result.text).toContain("needle boundary");
    expect(result.text).toContain("needle sibling");
    expect(result.text).not.toContain("needle hidden");
    expect(result.text).toContain("[search truncated by safety limits]");
    const missing = await executeTool(
      "search_files",
      { path: ".", query: "absent" },
      context,
    );
    expect(missing.text).toContain("[search truncated by safety limits]");
    expect(missing.text).not.toBe("No matches.");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("lists and searches recursively without eager directory arrays", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-stream-directory-"),
  );
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    await fs.mkdir(path.join(root, "nested"));
    await fs.writeFile(
      path.join(root, "nested", "file.txt"),
      "needle streamed\n",
    );
    const eager = vi
      .spyOn(fs, "readdir")
      .mockRejectedValue(new Error("eager enumeration forbidden"));
    const opened: Awaited<ReturnType<typeof fs.opendir>>[] = [];
    const originalOpen = fs.opendir.bind(fs);
    const open = vi
      .spyOn(fs, "opendir")
      .mockImplementation(async (target, options) => {
        const directory = await originalOpen(target, options);
        opened.push(directory);
        return directory;
      });
    try {
      const listed = await executeTool(
        "list_files",
        { path: ".", depth: 2 },
        context,
      );
      const searched = await executeTool(
        "search_files",
        { path: ".", query: "needle" },
        context,
      );
      expect(listed.state).toBe("succeeded");
      expect(listed.text).toContain(path.join("nested", "file.txt"));
      expect(searched.state).toBe("succeeded");
      expect(searched.text).toContain("needle streamed");
      expect(eager).not.toHaveBeenCalled();
      expect(opened.length).toBeGreaterThanOrEqual(4);
      for (const directory of opened)
        await expect(directory.read()).rejects.toMatchObject({
          code: "ERR_DIR_CLOSED",
        });
    } finally {
      eager.mockRestore();
      open.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("bounds files that grow between search stat and open", async () => {
  // The tool opens the real path; macOS reaches its temporary folder through
  // a link.
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-search-growth-")),
  );
  const growing = path.join(root, "a-growing.txt");
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    await fs.writeFile(growing, "needle partial\n");
    await fs.writeFile(path.join(root, "z-small.txt"), "needle complete\n");
    const originalOpen = fs.open.bind(fs);
    let grew = false;
    const open = vi
      .spyOn(fs, "open")
      .mockImplementation(async (target, flags, mode) => {
        if (String(target) === growing && flags === "r" && !grew) {
          grew = true;
          await fs.truncate(growing, MAX_SEARCH_FILE_BYTES * 4);
        }
        return originalOpen(target, flags, mode);
      });
    try {
      const result = await executeTool(
        "search_files",
        { path: ".", query: "needle" },
        context,
      );
      expect(grew).toBe(true);
      expect(result.state).toBe("succeeded");
      expect(result.text).not.toContain("needle partial");
      expect(result.text).toContain("z-small.txt:1: needle complete");
      expect(result.text).toContain("[search truncated by safety limits]");
    } finally {
      open.mockRestore();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("continues searching after oversized files while reporting incomplete results", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-search-large-"),
  );
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const large = path.join(root, "a-large.txt");
    await fs.writeFile(large, "needle");
    await fs.truncate(large, MAX_SEARCH_FILE_BYTES + 1);
    await fs.writeFile(path.join(root, "z-small.txt"), "needle ordinary\n");
    const result = await executeTool(
      "search_files",
      { path: ".", query: "needle" },
      context,
    );
    expect(result.state).toBe("succeeded");
    expect(result.text).toContain("z-small.txt:1: needle ordinary");
    expect(result.text).not.toContain("a-large.txt:");
    expect(result.text).toContain("[search truncated by safety limits]");
    const missing = await executeTool(
      "search_files",
      { path: ".", query: "not-present" },
      context,
    );
    expect(missing.text).toContain("[search truncated by safety limits]");
    expect(missing.text).not.toBe("No matches.");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

const linkType = process.platform === "win32" ? "junction" : "dir";

it("distinguishes empty directories from external-link-only results", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-empty-links-"));
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside-private");
  const context = {
    cwd: workspace,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    await fs.mkdir(workspace);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "secret.txt"), "private-needle");
    expect((await executeTool("list_files", { path: "." }, context)).text).toBe(
      "(empty)",
    );
    expect(
      (
        await executeTool(
          "search_files",
          { path: ".", query: "private-needle" },
          context,
        )
      ).text,
    ).toBe("No matches.");
    await fs.symlink(outside, path.join(workspace, "external"), linkType);
    for (const tool of ["list_files", "search_files"]) {
      const result = await executeTool(
        tool,
        { path: ".", query: "private-needle" },
        context,
      );
      expect(result.state).toBe("succeeded");
      expect(result.text).toContain("[external links skipped]");
      expect(result.text).not.toContain("(empty)");
      expect(result.text).not.toContain("No matches.");
      expect(result.text).not.toContain(outside);
      expect(result.text).not.toContain("secret.txt");
      expect(result.text).not.toContain("private-needle");
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("caps file listing depth/entries and stops search at oversized files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-tool-budget-"));
  const context = {
    cwd: root,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const deep = path.join(
      root,
      ...Array.from({ length: MAX_FILE_TOOL_DEPTH + 4 }, (_, i) => `d${i}`),
    );
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, "leaf.txt"), "leaf");
    await fs.mkdir(path.join(root, "wide"));
    for (let i = 0; i < 200; i++)
      await fs.writeFile(
        path.join(root, "wide", `file-${String(i).padStart(3, "0")}.txt`),
        "needle short result\n",
      );
    expect(MAX_FILE_TOOL_ENTRIES).toBe(5_000);
    expect(MAX_FILE_TOOL_DEPTH).toBe(8);
    const listing = await executeTool(
      "list_files",
      { path: ".", depth: 100_000 },
      context,
    );
    expect(listing.state).toBe("succeeded");
    expect(listing.text).toContain("listing truncated by safety limits");
    expect(listing.text).toContain(path.join("wide", "file-000.txt"));
    expect(listing.text).not.toContain("leaf.txt");
    const cappedListing = await executeTool(
      "list_files",
      { path: ".", depth: MAX_FILE_TOOL_DEPTH },
      context,
    );
    expect(cappedListing.state).toBe("succeeded");
    expect(listing.text).toBe(
      `${cappedListing.text}\n[listing truncated by safety limits]`,
    );
    expect(Buffer.byteLength(listing.text, "utf8")).toBeLessThanOrEqual(
      1024 * 1024 + 64,
    );

    const ordinarySearch = await executeTool(
      "search_files",
      { path: "wide", query: "needle" },
      context,
    );
    expect(ordinarySearch.state).toBe("succeeded");
    expect(ordinarySearch.text).toContain("file-000.txt");
    expect(Buffer.byteLength(ordinarySearch.text, "utf8")).toBeLessThanOrEqual(
      1024 * 1024,
    );

    const large = "needle".repeat(Math.ceil(MAX_SEARCH_FILE_BYTES / 6));
    await fs.writeFile(path.join(root, "wide", "oversized.txt"), large);
    const search = await executeTool(
      "search_files",
      { path: "wide", query: "needle" },
      context,
    );
    expect(search.state).toBe("succeeded");
    expect(search.text).toContain("search truncated by safety limits");
    expect(Buffer.byteLength(search.text, "utf8")).toBeLessThanOrEqual(
      1024 * 1024 + 64,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("does not recurse through external links inside an otherwise allowed tree", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-tool-recursive-links-"),
  );
  const project = path.join(root, "project");
  const inside = path.join(project, "inside");
  const outside = path.join(root, "outside");
  await fs.mkdir(inside, { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(inside, "local.txt"), "needle local");
  await fs.writeFile(
    path.join(outside, "secret.txt"),
    "needle external-secret",
  );
  await fs.symlink(inside, path.join(project, "inside-alias"), linkType);
  await fs.symlink(outside, path.join(project, "outside-link"), linkType);
  const context = {
    cwd: project,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const listed = await executeTool(
      "list_files",
      { path: ".", depth: 3 },
      context,
    );
    expect(listed.state).toBe("succeeded");
    const listedPaths = listed.text.replaceAll("\\", "/");
    expect(listedPaths).not.toContain("outside-link/secret.txt");
    expect(listedPaths).toContain("inside-alias/local.txt");
    expect(listed.text).toContain("[external links skipped]");

    const searched = await executeTool(
      "search_files",
      { path: ".", query: "needle" },
      context,
    );
    expect(searched.state).toBe("succeeded");
    const searchedPaths = searched.text.replaceAll("\\", "/");
    expect(searchedPaths).toContain("local.txt");
    expect(searchedPaths).toContain("inside-alias/local.txt");
    expect(searchedPaths).not.toContain("external-secret");
    expect(searched.text).toContain("[external links skipped]");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("blocks reads and writes through an external directory symlink", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-tool-paths-"));
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  await fs.mkdir(project);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.txt"), "secret");
  await fs.symlink(outside, path.join(project, "linked"), linkType);
  const context = {
    cwd: project,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const read = await executeTool(
      "read_file",
      { path: "linked/secret.txt" },
      context,
    );
    expect(read.state).toBe("failed");
    expect(read.text).toMatch(/outside the project workspace/);

    const list = await executeTool("list_files", { path: "linked" }, context);
    expect(list.state).toBe("failed");
    expect(list.text).toMatch(/outside the project workspace/);
    const search = await executeTool(
      "search_files",
      { path: "linked", query: "secret" },
      context,
    );
    expect(search.state).toBe("failed");
    expect(search.text).toMatch(/outside the project workspace/);

    const write = await executeTool(
      "write_file",
      {
        path: "linked/new/nested.txt",
        content: "must not escape",
      },
      context,
    );
    expect(write.state).toBe("failed");
    expect(write.text).toMatch(/outside the project workspace/);
    await expect(fs.access(path.join(outside, "new"))).rejects.toThrow();
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe(
      "secret",
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("allows contained paths and refuses a symlink leaf for writes", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-tool-paths-internal-"),
  );
  const project = path.join(root, "project");
  const outside = path.join(root, "outside");
  await fs.mkdir(project);
  await fs.mkdir(outside);
  await fs.mkdir(path.join(project, "inside"));
  await fs.writeFile(path.join(outside, "target.txt"), "protected");
  await fs.symlink(
    path.join(project, "inside"),
    path.join(project, "alias"),
    linkType,
  );
  const context = {
    cwd: project,
    permissionMode: "auto" as const,
    signal: new AbortController().signal,
    requestApproval: async () => true,
  };
  try {
    const write = await executeTool(
      "write_file",
      { path: "alias/new.txt", content: "ok" },
      context,
    );
    expect(write.state).toBe("succeeded");
    expect(
      await fs.readFile(path.join(project, "inside", "new.txt"), "utf8"),
    ).toBe("ok");
    const replaced = await executeTool(
      "write_file",
      { path: "inside/new.txt", content: "updated" },
      context,
    );
    if (replaced.state !== "succeeded") throw new Error(replaced.text);
    expect(
      await fs.readFile(path.join(project, "inside", "new.txt"), "utf8"),
    ).toBe("updated");
    await fs.mkdir(path.join(project, "inside", "directory-target"));
    const directoryWrite = await executeTool(
      "write_file",
      {
        path: "inside/directory-target",
        content: "must not replace a directory",
      },
      context,
    );
    expect(directoryWrite.state).toBe("failed");
    expect(directoryWrite.text).toMatch(/regular file/);
    expect(
      (
        await fs.stat(path.join(project, "inside", "directory-target"))
      ).isDirectory(),
    ).toBe(true);

    if (process.platform !== "win32") {
      await fs.symlink(
        path.join(outside, "target.txt"),
        path.join(project, "linked-file.txt"),
      );
      const leafWrite = await executeTool(
        "write_file",
        { path: "linked-file.txt", content: "overwrite" },
        context,
      );
      expect(leafWrite.state).toBe("failed");
      expect(await fs.readFile(path.join(outside, "target.txt"), "utf8")).toBe(
        "protected",
      );
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
