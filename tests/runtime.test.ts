import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SecretStore } from "../src/runtime/secrets.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("RuntimeStore", () => {
  it("persists projects, sessions, messages, goals and ordered events", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-store-test-"),
    );
    roots.push(root);
    const store = new RuntimeStore(root);
    const project = store.createProject({ rootPath: root, name: "Fixture" });
    const session = store.createSession(project.id, "Test");
    store.addMessage(session.id, "user", "hello");
    const goal = store.createGoal(project.id, "finish fixture", ["tests pass"]);
    store.updateGoal(goal.id, { status: "active", progress: "step 1" });
    const snapshot = store.snapshot({
      status: "ready",
      endpoint: "test",
      version: "0.1.0",
    });
    expect(snapshot.projects[0]?.rootPath).toBe(root);
    expect(snapshot.messages[0]?.text).toBe("hello");
    expect(snapshot.goals[0]?.status).toBe("active");
    expect(snapshot.events.map((event) => event.sequence)).toEqual([
      1, 2, 3, 4,
    ]);
    expect(store.runtimeStats(project.id)).toMatchObject({
      runs: 0,
      tokens: 0,
      approvals: 0,
    });
    store.close();
  });
});

describe("SecretStore", () => {
  it("round trips a credential without exposing it in the returned metadata", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-secret-test-"),
    );
    roots.push(root);
    const secrets = new SecretStore(root);
    await secrets.set("fixture", "secret-value");
    expect(await secrets.get("fixture")).toBe("secret-value");
    const file = await fs.readFile(path.join(root, "secrets.json"), "utf8");
    expect(file).not.toContain("secret-value");
  });
});
