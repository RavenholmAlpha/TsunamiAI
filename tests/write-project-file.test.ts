import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("writeProjectFile", () => {
  it("saves files, detects conflicts and refuses escapes", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-write-"));
    roots.push(root);
    const projectDir = path.join(root, "proj");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    const file = path.join(projectDir, "src", "a.ts");
    await fs.writeFile(file, "export {};\n");
    await fs.writeFile(path.join(root, "secret.txt"), "nope");
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
    const client = new HostClient(dataDir);
    try {
      await host.start();
      const project = (await client.request("createProject", {
        rootPath: projectDir,
        name: "Write",
      })) as { id: string };
      const opened = (await client.request("readProjectFile", {
        projectId: project.id,
        path: "src/a.ts",
      })) as { mtimeMs: number };
      expect(typeof opened.mtimeMs).toBe("number");

      const saved = (await client.request("writeProjectFile", {
        projectId: project.id,
        path: "src/a.ts",
        text: "export const a = 1;\n",
        expectedMtimeMs: opened.mtimeMs,
      })) as { mtimeMs: number; size: number };
      expect(await fs.readFile(file, "utf8")).toBe("export const a = 1;\n");
      expect(saved.size).toBe(20);

      // Stale mtime means the file changed on disk since it was opened.
      await expect(
        client.request("writeProjectFile", {
          projectId: project.id,
          path: "src/a.ts",
          text: "lost\n",
          expectedMtimeMs: opened.mtimeMs - 10_000,
        }),
      ).rejects.toThrow(/changed on disk/);
      expect(await fs.readFile(file, "utf8")).toBe("export const a = 1;\n");

      await expect(
        client.request("writeProjectFile", {
          projectId: project.id,
          path: "../secret.txt",
          text: "pwned",
          expectedMtimeMs: saved.mtimeMs,
        }),
      ).rejects.toThrow(/outside the project/);
      expect(await fs.readFile(path.join(root, "secret.txt"), "utf8")).toBe(
        "nope",
      );

      await expect(
        client.request("writeProjectFile", {
          projectId: project.id,
          path: "src/a.ts",
          text: 42,
        }),
      ).rejects.toThrow(/Invalid/);
    } finally {
      client.close();
      await host.stop();
    }
  }, 60_000);
});
