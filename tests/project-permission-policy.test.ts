import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { resolveExecutionConfig } from "../src/runtime/execution-config.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { AppSnapshot, Project } from "../src/shared/contracts.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-permission-"));
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  const project = host.store.createProject({ rootPath: root });
  return { host, client, project, root };
}

/**
 * The engine caps a run request at the project's stored permission ceiling, so a
 * project created as "auto" could never run in "full"/"yolo" until the owner
 * raised the project policy. Without that path the YOLO selector silently kept
 * asking for approvals.
 */
it("lets the owner raise the project ceiling and then honour YOLO", async () => {
  const { host, client, project } = await fixture();

  expect(project.permissionMode).toBe("auto");
  expect(
    resolveExecutionConfig(host.store, project.id, { permissionMode: "yolo" })
      .permissionMode,
  ).toBe("auto");

  const updated = (await client.request("setProjectPermission", {
    projectId: project.id,
    permissionMode: "yolo",
  })) as Project;
  expect(updated).toMatchObject({ id: project.id, permissionMode: "yolo" });

  expect(
    resolveExecutionConfig(host.store, project.id, { permissionMode: "yolo" })
      .permissionMode,
  ).toBe("yolo");
  // Default requests inherit the raised policy.
  expect(resolveExecutionConfig(host.store, project.id).permissionMode).toBe(
    "yolo",
  );
  // A stricter request is still respected.
  expect(
    resolveExecutionConfig(host.store, project.id, { permissionMode: "ask" })
      .permissionMode,
  ).toBe("ask");

  const snapshot = (await client.request("snapshot")) as AppSnapshot;
  expect(
    snapshot.projects.find((item) => item.id === project.id)?.permissionMode,
  ).toBe("yolo");
});

it("rejects invalid modes and unknown projects without changing policy", async () => {
  const { host, client, project } = await fixture();

  await expect(
    client.request("setProjectPermission", {
      projectId: project.id,
      permissionMode: "root",
    }),
  ).rejects.toThrow();
  await expect(
    client.request("setProjectPermission", {
      projectId: "proj_missing",
      permissionMode: "yolo",
    }),
  ).rejects.toThrow();

  expect(resolveExecutionConfig(host.store, project.id).permissionMode).toBe(
    "auto",
  );
  expect((await client.request("snapshot")) as AppSnapshot).toMatchObject({
    projects: expect.arrayContaining([
      expect.objectContaining({ id: project.id, permissionMode: "auto" }),
    ]),
  });
});

it("honours an explicit project mode on creation", async () => {
  const { host, root } = await fixture();
  const nested = path.join(root, "yolo-project");
  await fs.mkdir(nested);
  const created = host.store.createProject({
    rootPath: nested,
    permissionMode: "yolo",
  });
  expect(
    resolveExecutionConfig(host.store, created.id, { permissionMode: "yolo" })
      .permissionMode,
  ).toBe("yolo");
});
