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

describe("readProjectFile", () => {
  it("reads project files and refuses escapes and binaries", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-read-"));
    roots.push(root);
    const projectDir = path.join(root, "proj");
    await fs.mkdir(path.join(projectDir, "src"), { recursive: true });
    await fs.writeFile(path.join(projectDir, "src", "a.ts"), "export {};\n");
    await fs.writeFile(
      path.join(projectDir, "bin.dat"),
      Buffer.from([1, 0, 2]),
    );
    await fs.writeFile(path.join(root, "secret.txt"), "nope");
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
    const client = new HostClient(dataDir);
    try {
      await host.start();
      const project = (await client.request("createProject", {
        rootPath: projectDir,
        name: "Read",
      })) as { id: string };
      await expect(
        client.request("readProjectFile", {
          projectId: project.id,
          path: "src/a.ts",
        }),
      ).resolves.toMatchObject({
        path: "src/a.ts",
        text: "export {};\n",
        truncated: false,
      });
      await expect(
        client.request("readProjectFile", {
          projectId: project.id,
          path: "../secret.txt",
        }),
      ).rejects.toThrow(/outside the project/);
      await expect(
        client.request("readProjectFile", {
          projectId: project.id,
          path: "bin.dat",
        }),
      ).rejects.toThrow(/Binary/);
    } finally {
      client.close();
      await host.stop();
    }
  }, 60_000);
});
