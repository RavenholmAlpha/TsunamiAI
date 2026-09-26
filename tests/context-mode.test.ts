import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";
import {
  CONTEXT_MODES,
  DEFAULT_CONTEXT_MODE,
  isContextMode,
  isRunnableContextMode,
} from "../src/shared/contracts.js";

const roots: string[] = [];

async function makeDataDir(): Promise<string> {
  const root = await fsp.mkdtemp(
    path.join(os.tmpdir(), "tsunami-context-mode-"),
  );
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0))
    await fsp.rm(root, { recursive: true, force: true });
});

/** Creates the pre-context-mode database shape that shipped before this change. */
async function createLegacyDatabase(dataDir: string): Promise<void> {
  await fsp.mkdir(dataDir, { recursive: true });
  const legacy = new Database(path.join(dataDir, "tsunami.db"));
  legacy.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE,
      permission_mode TEXT NOT NULL DEFAULT 'auto', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'execute', status TEXT NOT NULL DEFAULT 'idle',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
  `);
  const now = new Date().toISOString();
  legacy
    .prepare(
      "INSERT INTO projects(id,name,root_path,permission_mode,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
    .run("proj_legacy", "legacy", dataDir, "auto", now, now);
  legacy
    .prepare(
      "INSERT INTO sessions(id,project_id,title,mode,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(
      "sess_legacy",
      "proj_legacy",
      "old session",
      "execute",
      "idle",
      now,
      now,
    );
  legacy.close();
}

it("migrates an existing sessions table to context_mode defaulting to native", async () => {
  const dataDir = await makeDataDir();
  await createLegacyDatabase(dataDir);
  const store = new RuntimeStore(dataDir);
  try {
    const columns = store.db
      .prepare("PRAGMA table_info(sessions)")
      .all() as Array<{ name?: string }>;
    expect(columns.map((column) => column.name)).toContain("context_mode");
    const raw = store.db
      .prepare("SELECT context_mode FROM sessions WHERE id = ?")
      .get("sess_legacy") as { context_mode: string };
    expect(raw.context_mode).toBe(DEFAULT_CONTEXT_MODE);
    expect(store.getSession("sess_legacy")?.contextMode).toBe("native");
    // Rows that lost the value (or carry junk) read back as native as well.
    store.db
      .prepare("UPDATE sessions SET context_mode = ? WHERE id = ?")
      .run("broken", "sess_legacy");
    expect(store.getSession("sess_legacy")?.contextMode).toBe("native");
  } finally {
    store.close();
  }
});

it("defaults new sessions to native and persists the chosen context mode", async () => {
  const dataDir = await makeDataDir();
  const store = new RuntimeStore(dataDir);
  try {
    const project = store.createProject({ rootPath: dataDir });
    const byDefault = store.createSession(project.id, "default");
    expect(byDefault.mode).toBe("execute");
    expect(byDefault.contextMode).toBe("native");
    expect(store.getSession(byDefault.id)?.contextMode).toBe("native");

    const smooth = store.createSession(project.id, "smooth", "plan", "smooth");
    expect(smooth.contextMode).toBe("smooth");
    expect(smooth.mode).toBe("plan");
    expect(store.getSession(smooth.id)?.contextMode).toBe("smooth");
    expect(
      store.listSessions(project.id).find((item) => item.id === smooth.id)
        ?.contextMode,
    ).toBe("smooth");
    expect(
      (
        store.db
          .prepare("SELECT context_mode FROM sessions WHERE id = ?")
          .get(smooth.id) as { context_mode: string }
      ).context_mode,
    ).toBe("smooth");

    const created = store
      .listEvents()
      .filter((event) => event.type === "session.created")
      .map((event) => event.payload.contextMode);
    expect(created).toEqual(["native", "smooth"]);
  } finally {
    store.close();
  }
});

it("rejects an unknown context mode instead of storing it", async () => {
  const dataDir = await makeDataDir();
  const store = new RuntimeStore(dataDir);
  try {
    const project = store.createProject({ rootPath: dataDir });
    expect(() =>
      store.createSession(
        project.id,
        "bad",
        "execute",
        "aggressive" as unknown as (typeof CONTEXT_MODES)[number],
      ),
    ).toThrow(/Unsupported context mode/);
    expect(store.listSessions(project.id)).toHaveLength(0);
  } finally {
    store.close();
  }
});

it("keeps both context strategies runnable while native stays the default", async () => {
  expect(CONTEXT_MODES).toEqual(["native", "smooth"]);
  expect(isContextMode("smooth")).toBe(true);
  expect(isContextMode("compact")).toBe(false);
  expect(isRunnableContextMode("native")).toBe(true);
  expect(isRunnableContextMode("smooth")).toBe(true);
});
