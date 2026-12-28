import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type MemorySource = "vault" | "local";
export type MemoryStatus = "active" | "forgotten" | "superseded";
export type MemoryConfidenceStatus = "low" | "medium" | "high";
export type MemoryConfirmationStatus =
  | "unknown"
  | "inferred"
  | "verified"
  | "user_confirmed";

export interface MemoryEntry {
  id: string;
  projectId?: string;
  sessionId?: string;
  key: string;
  content: string;
  kind: string;
  scope?: string;
  source: MemorySource;
  confidence: number;
  confidenceStatus: MemoryConfidenceStatus;
  confirmationStatus: MemoryConfirmationStatus;
  status: MemoryStatus;
  metadata: Record<string, unknown>;
  artifactIds: string[];
  externalId?: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface RememberInput {
  projectId?: string;
  sessionId?: string;
  key: string;
  content: string;
  kind?: string;
  scope?: string;
  confidence?: number;
  confirmationStatus?: MemoryConfirmationStatus;
  metadata?: Record<string, unknown>;
}

export interface MemoryQuery {
  projectId?: string;
  sessionId?: string;
  key?: string;
  scope?: string;
  includeForgotten?: boolean;
  limit?: number;
}

export interface MemorySearchQuery extends MemoryQuery {
  query: string;
}

export interface MemoryUpdate {
  key?: string;
  content?: string;
  kind?: string;
  scope?: string;
  confidence?: number;
  confirmationStatus?: MemoryConfirmationStatus;
  metadata?: Record<string, unknown>;
  status?: MemoryStatus;
}

export interface MemoryArtifact {
  id: string;
  memoryId: string;
  kind: string;
  title?: string;
  mimeType?: string;
  contentHash: string;
  sizeBytes: number;
  source: MemorySource;
  createdAt: string;
}

export interface AttachArtifactInput {
  kind: string;
  title?: string;
  mimeType?: string;
  content: string | Buffer;
}

export interface MemorySnapshot {
  entries: MemoryEntry[];
  total: number;
  source: MemorySource;
  generatedAt: string;
}

export interface MemoryService {
  remember(input: RememberInput): MemoryEntry;
  recall(query?: MemoryQuery): MemoryEntry[];
  search(query: MemorySearchQuery): MemoryEntry[];
  update(id: string, patch: MemoryUpdate): MemoryEntry;
  forget(id: string): MemoryEntry;
  snapshot(query?: MemoryQuery): MemorySnapshot;
  attachArtifact(memoryId: string, input: AttachArtifactInput): MemoryArtifact;
}

type SqlDatabase = InstanceType<typeof Database>;
type MemoryRow = {
  id: string;
  project_id: string | null;
  session_id: string | null;
  memory_key: string;
  content: string;
  kind: string;
  scope: string | null;
  source: MemorySource;
  confidence: number;
  confidence_status: MemoryConfidenceStatus;
  confirmation_status: MemoryConfirmationStatus;
  status: MemoryStatus;
  metadata_json: string;
  external_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};
type ArtifactRow = {
  id: string;
  memory_id: string;
  kind: string;
  title: string | null;
  mime_type: string | null;
  content_hash: string;
  size_bytes: number;
  source: MemorySource;
  created_at: string;
};

/**
 * Small, structured SQLite memory index used as TSUNAMI's durable fallback.
 * VaultAdapter mirrors successful writes to embedded Vault and marks them as
 * `vault`; keeping this index local makes recall/search deterministic even
 * when the optional upstream package is unavailable during startup.
 */
export class MemoryStore {
  readonly db: SqlDatabase;

  constructor(readonly dataDir: string) {
    const resolved = path.resolve(dataDir);
    fs.mkdirSync(resolved, { recursive: true });
    this.db = new Database(path.join(resolved, "memory.db"));
    // Set busy_timeout before enabling WAL so concurrent openers wait instead of failing.
    this.db.pragma("busy_timeout = 5000");
    for (let attempt = 0; ; attempt++) {
      try {
        this.db.pragma("journal_mode = WAL");
        break;
      } catch (error) {
        const code = (error as { code?: string }).code ?? "";
        if (
          attempt >= 10 ||
          (!code.startsWith("SQLITE_IOERR") && code !== "SQLITE_BUSY")
        )
          throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
    this.db.pragma("foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        session_id TEXT,
        memory_key TEXT NOT NULL,
        content TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope TEXT,
        source TEXT NOT NULL,
        confidence REAL NOT NULL,
        confidence_status TEXT NOT NULL,
        confirmation_status TEXT NOT NULL DEFAULT 'unknown',
        status TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        external_id TEXT,
        version INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_project_updated
        ON memories(project_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_session_updated
        ON memories(session_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_key
        ON memories(memory_key);
      CREATE TABLE IF NOT EXISTS memory_artifacts (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT,
        mime_type TEXT,
        content_hash TEXT NOT NULL,
        content BLOB NOT NULL,
        size_bytes INTEGER NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_memory_artifacts_memory
        ON memory_artifacts(memory_id, created_at DESC);
    `);
    const columns = this.db
      .prepare("PRAGMA table_info(memories)")
      .all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "confirmation_status")) {
      this.db
        .prepare(
          "ALTER TABLE memories ADD COLUMN confirmation_status TEXT NOT NULL DEFAULT 'unknown'",
        )
        .run();
    }
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  remember(input: RememberInput): MemoryEntry {
    const now = new Date().toISOString();
    const confidence = normalizeConfidence(input.confidence);
    const id = `mem_${crypto.randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO memories(
          id, project_id, session_id, memory_key, content, kind, scope, source,
          confidence, confidence_status, confirmation_status, status,
          metadata_json, external_id, version, created_at, updated_at
        ) VALUES (@id,@projectId,@sessionId,@key,@content,@kind,@scope,'local',
          @confidence,@confidenceStatus,@confirmationStatus,'active',@metadata,null,1,@createdAt,@updatedAt)`,
      )
      .run({
        id,
        projectId: input.projectId ?? null,
        sessionId: input.sessionId ?? null,
        key: input.key,
        content: input.content,
        kind: input.kind ?? "fact",
        scope: input.scope ?? null,
        confidence,
        confidenceStatus: confidenceStatus(confidence),
        confirmationStatus: input.confirmationStatus ?? "unknown",
        metadata: JSON.stringify(input.metadata ?? {}),
        createdAt: now,
        updatedAt: now,
      });
    return this.getRequired(id);
  }

  recall(query: MemoryQuery = {}): MemoryEntry[] {
    const { sql, binds } = this.where(query);
    const limit = normalizeLimit(query.limit);
    const rows = this.db
      .prepare(`SELECT * FROM memories ${sql} ORDER BY updated_at DESC LIMIT ?`)
      .all(...binds, limit) as MemoryRow[];
    return rows.map((row) => this.toEntry(row));
  }

  search(query: MemorySearchQuery): MemoryEntry[] {
    const term = query.query.trim();
    if (!term) return this.recall(query);
    const { sql, binds } = this.where(query);
    const like = `%${term}%`;
    const limit = normalizeLimit(query.limit);
    const textCondition =
      "(memory_key LIKE ? OR content LIKE ? OR kind LIKE ? OR COALESCE(scope,'') LIKE ?)";
    const searchSql = sql
      ? `${sql} AND ${textCondition}`
      : `WHERE ${textCondition}`;
    const rows = this.db
      .prepare(
        `SELECT * FROM memories ${searchSql}
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(...binds, like, like, like, like, limit) as MemoryRow[];
    return rows.map((row) => this.toEntry(row));
  }

  update(id: string, patch: MemoryUpdate): MemoryEntry {
    const current = this.getRequired(id);
    const confidence = normalizeConfidence(
      patch.confidence ?? current.confidence,
    );
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE memories SET
          memory_key = @key,
          content = @content,
          kind = @kind,
          scope = @scope,
          confidence = @confidence,
          confidence_status = @confidenceStatus,
          confirmation_status = @confirmationStatus,
          status = @status,
          metadata_json = @metadata,
          version = version + 1,
          updated_at = @updatedAt
         WHERE id = @id`,
      )
      .run({
        id,
        key: patch.key ?? current.key,
        content: patch.content ?? current.content,
        kind: patch.kind ?? current.kind,
        scope: patch.scope ?? current.scope ?? null,
        confidence,
        confidenceStatus: confidenceStatus(confidence),
        confirmationStatus:
          patch.confirmationStatus ?? current.confirmationStatus,
        status: patch.status ?? current.status,
        metadata: JSON.stringify(patch.metadata ?? current.metadata),
        updatedAt: now,
      });
    return this.getRequired(id);
  }

  forget(id: string): MemoryEntry {
    return this.update(id, { status: "forgotten" });
  }

  attachArtifact(memoryId: string, input: AttachArtifactInput): MemoryArtifact {
    this.getRequired(memoryId);
    const buffer = Buffer.isBuffer(input.content)
      ? input.content
      : Buffer.from(input.content, "utf8");
    const now = new Date().toISOString();
    const artifact: MemoryArtifact = {
      id: `mart_${crypto.randomUUID()}`,
      memoryId,
      kind: input.kind,
      ...(input.title ? { title: input.title } : {}),
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      contentHash: crypto.createHash("sha256").update(buffer).digest("hex"),
      sizeBytes: buffer.byteLength,
      source: "local",
      createdAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO memory_artifacts(
          id,memory_id,kind,title,mime_type,content_hash,content,size_bytes,source,created_at
        ) VALUES (@id,@memoryId,@kind,@title,@mimeType,@contentHash,@content,@sizeBytes,'local',@createdAt)`,
      )
      .run({
        id: artifact.id,
        memoryId,
        kind: artifact.kind,
        title: artifact.title ?? null,
        mimeType: artifact.mimeType ?? null,
        contentHash: artifact.contentHash,
        content: buffer,
        sizeBytes: artifact.sizeBytes,
        createdAt: now,
      });
    return artifact;
  }

  snapshot(query: MemoryQuery = {}): MemorySnapshot {
    const entries = this.recall(query);
    const source: MemorySource = entries.some(
      (entry) => entry.source === "vault",
    )
      ? "vault"
      : "local";
    return {
      entries,
      total: entries.length,
      source,
      generatedAt: new Date().toISOString(),
    };
  }

  get(id: string): MemoryEntry | undefined {
    const row = this.db
      .prepare("SELECT * FROM memories WHERE id = ?")
      .get(id) as MemoryRow | undefined;
    return row ? this.toEntry(row) : undefined;
  }

  markVault(id: string, externalId?: string): MemoryEntry {
    this.getRequired(id);
    this.db
      .prepare(
        "UPDATE memories SET source = 'vault', external_id = ?, updated_at = ? WHERE id = ?",
      )
      .run(externalId ?? null, new Date().toISOString(), id);
    return this.getRequired(id);
  }

  markLocal(id: string): MemoryEntry {
    this.getRequired(id);
    this.db
      .prepare(
        "UPDATE memories SET source = 'local', external_id = NULL, updated_at = ? WHERE id = ?",
      )
      .run(new Date().toISOString(), id);
    return this.getRequired(id);
  }

  markArtifactVault(id: string): MemoryArtifact {
    const row = this.db
      .prepare("SELECT * FROM memory_artifacts WHERE id = ?")
      .get(id) as ArtifactRow | undefined;
    if (!row) throw new Error(`Memory artifact not found: ${id}`);
    this.db
      .prepare("UPDATE memory_artifacts SET source = 'vault' WHERE id = ?")
      .run(id);
    return this.toArtifact({ ...row, source: "vault" });
  }

  getArtifactContent(id: string): Buffer | undefined {
    const row = this.db
      .prepare("SELECT content FROM memory_artifacts WHERE id = ?")
      .get(id) as { content?: Buffer } | undefined;
    return row?.content;
  }

  private getRequired(id: string): MemoryEntry {
    const row = this.db
      .prepare("SELECT * FROM memories WHERE id = ?")
      .get(id) as MemoryRow | undefined;
    if (!row) throw new Error(`Memory not found: ${id}`);
    return this.toEntry(row);
  }

  private where(query: MemoryQuery): { sql: string; binds: unknown[] } {
    const conditions: string[] = [];
    const binds: unknown[] = [];
    if (!query.includeForgotten) conditions.push("status = 'active'");
    if (query.projectId) {
      conditions.push("project_id = ?");
      binds.push(query.projectId);
    }
    if (query.sessionId) {
      conditions.push("session_id = ?");
      binds.push(query.sessionId);
    }
    if (query.key) {
      conditions.push("memory_key = ?");
      binds.push(query.key);
    }
    if (query.scope) {
      conditions.push("scope = ?");
      binds.push(query.scope);
    }
    return {
      sql: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
      binds,
    };
  }

  private toEntry(row: MemoryRow): MemoryEntry {
    const artifactRows = this.db
      .prepare(
        "SELECT id FROM memory_artifacts WHERE memory_id = ? ORDER BY created_at DESC",
      )
      .all(row.id) as Array<{ id: string }>;
    let metadata: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.metadata_json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        metadata = parsed as Record<string, unknown>;
    } catch {
      metadata = {};
    }
    return {
      id: row.id,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      ...(row.session_id ? { sessionId: row.session_id } : {}),
      key: row.memory_key,
      content: row.content,
      kind: row.kind,
      ...(row.scope ? { scope: row.scope } : {}),
      source: row.source,
      confidence: row.confidence,
      confidenceStatus: row.confidence_status,
      confirmationStatus: row.confirmation_status,
      status: row.status,
      metadata,
      artifactIds: artifactRows.map((artifact) => artifact.id),
      ...(row.external_id ? { externalId: row.external_id } : {}),
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private toArtifact(row: ArtifactRow): MemoryArtifact {
    return {
      id: row.id,
      memoryId: row.memory_id,
      kind: row.kind,
      ...(row.title ? { title: row.title } : {}),
      ...(row.mime_type ? { mimeType: row.mime_type } : {}),
      contentHash: row.content_hash,
      sizeBytes: row.size_bytes,
      source: row.source,
      createdAt: row.created_at,
    };
  }
}

function normalizeConfidence(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function confidenceStatus(value: number): MemoryConfidenceStatus {
  if (value >= 0.8) return "high";
  if (value >= 0.5) return "medium";
  return "low";
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 50;
  return Math.max(1, Math.min(200, Math.floor(limit)));
}
