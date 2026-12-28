import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  ApprovalSummary,
  AppSnapshot,
  ContextMode,
  EffectiveExecutionConfig,
  Goal,
  GoalRunSummary,
  Language,
  McpServerSummary,
  Message,
  PermissionMode,
  Project,
  ProviderConfig,
  QueuedMessage,
  QueuedMessageInput,
  RunChange,
  RunEvent,
  RunSummary,
  RuntimeStats,
  ScheduleSummary,
  Session,
  SessionMessagePage,
  SessionMetaPatch,
  SkillSummary,
  ThemeMode,
  ToolState,
} from "../shared/contracts.js";
import {
  CONTEXT_MODES,
  DEFAULT_CONTEXT_MODE,
  isContextMode,
  isThinkingLevel,
} from "../shared/contracts.js";
import type { RunOverrides } from "./agent-engine.js";
import {
  publicEffectiveConfig,
  resolveExecutionConfig,
  validateBudget,
} from "./execution-config.js";
import { isExecutionBudget, readBudget, sessionGoalId } from "./goal-budget.js";
import { goalActions, readGoalQuality } from "./goal-quality.js";
import { McpResponseLimitError, stringifyBounded } from "./mcp-response.js";
import { canonicalPath } from "./paths.js";
import { computeNextOccurrence, parseSchedule } from "./scheduler-service.js";

export const MAX_DURABLE_EVENT_PAYLOAD_BYTES = 4 * 1024 * 1024;
export const MAX_STORED_TOOL_MESSAGE_BYTES = 1024 * 1024;
export const HISTORY_PAGE_BYTES = 512 * 1024;
export const MESSAGE_CHUNK_BYTES = 64 * 1024;

type SqlDatabase = InstanceType<typeof Database>;

interface StoredEvent {
  event_id: string;
  sequence: number;
  timestamp: string;
  project_id: string | null;
  session_id: string | null;
  run_id: string | null;
  agent_id: string | null;
  type: string;
  schema_version: number;
  payload_json: string;
}

export type ApprovalRecord = ApprovalSummary;

export interface TrustedToolExecution {
  runId: string;
  sessionId: string;
  toolCallId: string;
  tool: string;
  args: Record<string, unknown>;
  command: string;
  startedAt: string;
  endedAt: string;
  outputRef: string;
  exitCode: number | null;
  isError: boolean;
  worktreeDigest?: string;
  versionStatus: "known" | "unverified";
}

export function canonicalToolArgs(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object")
      return Object.fromEntries(
        Object.keys(input)
          .sort()
          .map((key) => [
            key,
            normalize((input as Record<string, unknown>)[key]),
          ]),
      );
    return input;
  };
  return JSON.stringify(normalize(value));
}

export interface RecoveredRun {
  runId: string;
  status: "interrupted" | "unknown";
}

/** How a run was launched; persisted so a crashed run can be resumed. */
export interface RunLaunchConfig {
  effectiveConfig?: EffectiveExecutionConfig;
  mode: string;
  permissionMode: PermissionMode;
  providerId?: string;
  goalId?: string;
  overrides?: RunOverrides;
}

export interface StoredAgentGroup {
  id: string;
  projectId: string;
  parentSessionId?: string;
  permissionMode: PermissionMode;
  depth: number;
  status: "running" | "finished" | "aborted";
  tasks: unknown[];
}

/** Why an answer is not complete; it ends the text that the user has of it. */
const UNFINISHED: Record<
  "cancelled" | "interrupted" | "unknown" | "cutOff",
  Record<Language, string>
> = {
  cancelled: {
    "zh-CN": "（已停止，回答没有完成。）",
    "en-US": "(Stopped. The answer is not complete.)",
  },
  interrupted: {
    "zh-CN": "（后台服务意外结束，这次任务没有完成。可以重新发送。）",
    "en-US":
      "(The background service ended unexpectedly, so this task is not complete. You can send it again.)",
  },
  unknown: {
    "zh-CN":
      "（后台服务意外结束，当时有工具正在执行，无法确定它是否已经生效。请先检查结果，再决定是否重新发送。）",
    "en-US":
      "(The background service ended unexpectedly while a tool was at work, and it is not certain whether the tool took effect. Check that before you send the task again.)",
  },
  cutOff: {
    "zh-CN":
      "（回答达到了模型的输出长度上限，在这里被截断。发送“继续”可以接着写。）",
    "en-US":
      "(The answer reached the output limit of the model and breaks off here. Send “continue” to go on.)",
  },
};

/** A text that broke off, and why: below it, and not inside the code block that it has left open. */
export function brokenOff(
  text: string,
  reason: keyof typeof UNFINISHED,
  language: Language,
): string {
  // Within a list, a fence is indented; one that closes the block is too, or it would end the list.
  let open: { indent: string; fence: string } | undefined;
  for (const line of text.split("\n")) {
    const [, indent = "", fence, info] =
      /^([ \t]*)(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line) ?? [];
    if (!fence) continue;
    if (!open) open = { indent, fence };
    else if (fence.startsWith(open.fence) && !info?.trim()) open = undefined;
  }
  return [
    open ? `${text}\n${open.indent}${open.fence}` : text,
    UNFINISHED[reason][language],
  ]
    .filter(Boolean)
    .join("\n\n");
}

export class RuntimeStore {
  readonly db: SqlDatabase;
  readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.db = new Database(path.join(this.dataDir, "tsunami.db"));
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
    this.migrate();
    this.migrateLegacyEngineNames();
  }

  /**
   * Data written before the engine rename used "pi" for the session
   * directory, event type prefix and event source. Move it once so resume,
   * forks and recovery keep finding it.
   */
  private migrateLegacyEngineNames(): void {
    const legacyDir = path.join(this.dataDir, "pi");
    const engineDir = path.join(this.dataDir, "engine");
    if (fs.existsSync(legacyDir) && !fs.existsSync(engineDir)) {
      fs.renameSync(legacyDir, engineDir);
    }
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE app_events SET type = 'engine.' || substr(type, 4) WHERE type LIKE 'pi.%'",
        )
        .run();
      this.db
        .prepare(
          `UPDATE app_events SET payload_json = replace(payload_json, '"source":"pi"', '"source":"engine"') WHERE payload_json LIKE '%"source":"pi"%'`,
        )
        .run();
    })();
  }

  getDocument<T>(namespace: string, id: string): T | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM runtime_documents WHERE namespace = ? AND id = ?",
      )
      .get(namespace, id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }
  saveTrustedToolExecution(record: TrustedToolExecution): void {
    this.db
      .transaction(() => {
        const event = this.getEvent(record.outputRef);
        if (
          !event ||
          event.type !== "engine.tool_execution_end" ||
          event.runId !== record.runId ||
          event.sessionId !== record.sessionId ||
          event.payload.toolCallId !== record.toolCallId ||
          event.timestamp !== record.endedAt
        )
          throw new Error("Tool execution evidence source mismatch");
        const data = JSON.stringify(record);
        const existing = this.db
          .prepare(
            "SELECT data FROM trusted_tool_executions WHERE run_id=? AND tool_call_id=?",
          )
          .get(record.runId, record.toolCallId) as { data: string } | undefined;
        if (existing) {
          if (existing.data !== data)
            throw new Error("Immutable tool evidence conflict");
          return;
        }
        this.db
          .prepare(
            "INSERT INTO trusted_tool_executions(output_ref,run_id,tool_call_id,data) VALUES (?,?,?,?)",
          )
          .run(record.outputRef, record.runId, record.toolCallId, data);
      })
      .immediate();
  }

  hasTrustedToolExecution(runId: string, toolCallId: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM trusted_tool_executions WHERE run_id=? AND tool_call_id=?",
        )
        .get(runId, toolCallId) !== undefined
    );
  }

  getTrustedToolExecution(outputRef: string): TrustedToolExecution | undefined {
    const row = this.db
      .prepare("SELECT data FROM trusted_tool_executions WHERE output_ref=?")
      .get(outputRef) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as TrustedToolExecution) : undefined;
  }

  getEvent(id: string): RunEvent | undefined {
    const row = this.db
      .prepare("SELECT * FROM app_events WHERE event_id = ?")
      .get(id) as StoredEvent | undefined;
    return row
      ? {
          eventId: row.event_id,
          sequence: row.sequence,
          timestamp: row.timestamp,
          projectId: row.project_id ?? undefined,
          sessionId: row.session_id ?? undefined,
          runId: row.run_id ?? undefined,
          agentId: row.agent_id ?? undefined,
          type: row.type,
          schemaVersion: 1,
          payload: JSON.parse(row.payload_json) as Record<string, unknown>,
        }
      : undefined;
  }
  listDocuments<T>(namespace: string): T[] {
    return (
      this.db
        .prepare(
          "SELECT data FROM runtime_documents WHERE namespace = ? ORDER BY id",
        )
        .all(namespace) as { data: string }[]
    ).map((r) => JSON.parse(r.data) as T);
  }
  saveDocument(namespace: string, id: string, data: unknown): void {
    this.db
      .prepare(
        "INSERT INTO runtime_documents(namespace,id,data) VALUES (?,?,?) ON CONFLICT(namespace,id) DO UPDATE SET data=excluded.data",
      )
      .run(
        namespace,
        id,
        stringifyBounded(data, MAX_DURABLE_EVENT_PAYLOAD_BYTES),
      );
  }

  getOperation(
    id: string,
  ):
    | { id: string; outcome: string; result?: unknown; error?: string }
    | undefined {
    const row = this.db
      .prepare("SELECT * FROM operations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id,
      outcome: String(row.outcome),
      ...(row.result_json
        ? { result: JSON.parse(String(row.result_json)) }
        : {}),
      ...(row.error ? { error: String(row.error) } : {}),
    };
  }

  claimOperation(id: string, fingerprint: string): boolean {
    if (!id || id.length > 200) throw new Error("Invalid operationId");
    const row = this.db
      .prepare("SELECT fingerprint FROM operations WHERE id = ?")
      .get(id) as { fingerprint: string } | undefined;
    if (row) {
      if (row.fingerprint !== fingerprint)
        throw new Error(
          "OPERATION_CONFLICT: operationId belongs to different arguments",
        );
      return false;
    }
    return (
      this.db
        .prepare(
          "INSERT OR IGNORE INTO operations(id,fingerprint,outcome,updated_at) VALUES (?,?,'pending',?)",
        )
        .run(id, fingerprint, new Date().toISOString()).changes === 1
    );
  }

  finishOperation(
    id: string,
    outcome: string,
    result?: unknown,
    error?: string,
  ): void {
    this.db
      .prepare(
        "UPDATE operations SET outcome=?, result_json=?, error=?, updated_at=? WHERE id=?",
      )
      .run(
        outcome,
        result === undefined
          ? null
          : stringifyBounded(result, MAX_DURABLE_EVENT_PAYLOAD_BYTES),
        error ?? null,
        new Date().toISOString(),
        id,
      );
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS run_event_integrity (run_id TEXT PRIMARY KEY, event_count INTEGER NOT NULL, last_sequence INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS trusted_tool_executions (
        output_ref TEXT PRIMARY KEY, run_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, data TEXT NOT NULL,
        UNIQUE(run_id,tool_call_id)
      );
      CREATE TABLE IF NOT EXISTS runtime_documents (
        namespace TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(namespace,id)
      );
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, outcome TEXT NOT NULL,
        result_json TEXT, error TEXT, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE,
        permission_mode TEXT NOT NULL DEFAULT 'auto', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'execute', status TEXT NOT NULL DEFAULT 'idle',
        context_mode TEXT NOT NULL DEFAULT 'native',
        parent_session_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL,
        tool_name TEXT, tool_state TEXT, tool_call_id TEXT, created_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);
      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL, base_url TEXT NOT NULL,
        model_id TEXT NOT NULL, credential_ref TEXT, context_window INTEGER, capabilities_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL, provider TEXT,
        model TEXT, started_at TEXT NOT NULL, ended_at TEXT, tokens INTEGER, duration_ms INTEGER,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, started_at DESC);
      CREATE TABLE IF NOT EXISTS queued_messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, prompt TEXT NOT NULL,
        config_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
        run_id TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_queued_messages_session
        ON queued_messages(session_id, status, created_at);
      CREATE TABLE IF NOT EXISTS run_changes (
        run_id TEXT NOT NULL, path TEXT NOT NULL, status TEXT NOT NULL,
        added INTEGER NOT NULL, removed INTEGER NOT NULL,
        PRIMARY KEY (run_id, path),
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, objective TEXT NOT NULL,
        acceptance_json TEXT NOT NULL, status TEXT NOT NULL, budget_json TEXT NOT NULL,
        progress TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL, blockers_json TEXT NOT NULL,
        continuation_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS goal_runs (
        run_id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        tokens INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
        progress TEXT NOT NULL DEFAULT '', evidence_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT NOT NULL, ended_at TEXT,
        FOREIGN KEY (goal_id) REFERENCES goals(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_goal_runs_goal ON goal_runs(goal_id, started_at);
      CREATE TABLE IF NOT EXISTS app_events (
        event_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, timestamp TEXT NOT NULL,
        project_id TEXT, session_id TEXT, run_id TEXT, agent_id TEXT, type TEXT NOT NULL,
        schema_version INTEGER NOT NULL, payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_sequence ON app_events(sequence);
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, rrule TEXT NOT NULL,
        timezone TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, next_run_at TEXT,
        last_run_key TEXT, missed_policy TEXT NOT NULL DEFAULT 'skip', template_json TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, scope TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, transport TEXT NOT NULL, config_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1, connected INTEGER NOT NULL DEFAULT 0,
        tools INTEGER NOT NULL DEFAULT 0, resources INTEGER NOT NULL DEFAULT 0, prompts INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS worktrees (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
        branch TEXT, base_revision TEXT, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY, project_id TEXT, session_id TEXT, name TEXT NOT NULL,
        mime_type TEXT, path TEXT NOT NULL, content_hash TEXT NOT NULL, size_bytes INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS message_attachments (
        message_id TEXT NOT NULL, attachment_id TEXT NOT NULL,
        PRIMARY KEY (message_id, attachment_id),
        FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
        FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, version TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
        enabled INTEGER NOT NULL DEFAULT 1, manifest_json TEXT NOT NULL, installed_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY, project_id TEXT, session_id TEXT NOT NULL, run_id TEXT NOT NULL,
        tool TEXT NOT NULL, args_json TEXT NOT NULL, risk TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', allowed INTEGER, created_at TEXT NOT NULL,
        resolved_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
      CREATE INDEX IF NOT EXISTS idx_approvals_run ON approvals(run_id);
    `);
    // Tool messages stored before calls had an id keep none: they are paired in call order.
    const messageColumns = this.db
      .prepare("PRAGMA table_info(messages)")
      .all() as Array<{ name: string }>;
    if (!messageColumns.some((column) => column.name === "tool_call_id"))
      this.db.exec("ALTER TABLE messages ADD COLUMN tool_call_id TEXT");
    const approvalColumns = this.db
      .prepare("PRAGMA table_info(approvals)")
      .all() as Array<{ name: string }>;
    if (!approvalColumns.some((column) => column.name === "identity_json"))
      this.db.exec("ALTER TABLE approvals ADD COLUMN identity_json TEXT");
    // Databases created before per-session context modes keep working: the
    // column is added in place and every legacy row reads back as 'native'.
    const sessionColumns = this.db
      .prepare("PRAGMA table_info(sessions)")
      .all() as Array<{ name?: string }>;
    if (!sessionColumns.some((column) => column.name === "context_mode"))
      this.db.exec(
        "ALTER TABLE sessions ADD COLUMN context_mode TEXT NOT NULL DEFAULT 'native'",
      );
    // Sub-agent parentage is recorded explicitly; legacy rows stay top-level.
    if (!sessionColumns.some((column) => column.name === "parent_session_id"))
      this.db.exec("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT");
    // Sidebar organisation (pin / archive / unread / group); legacy rows default off.
    for (const [name, ddl] of [
      ["pinned", "pinned INTEGER NOT NULL DEFAULT 0"],
      ["archived", "archived INTEGER NOT NULL DEFAULT 0"],
      ["unread", "unread INTEGER NOT NULL DEFAULT 0"],
      ["group_name", "group_name TEXT"],
    ] as const) {
      if (!sessionColumns.some((column) => column.name === name))
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${ddl}`);
    }
    const runColumns = this.db
      .prepare("PRAGMA table_info(runs)")
      .all() as Array<{ name?: string }>;
    if (!runColumns.some((column) => column.name === "user_message_id"))
      this.db.exec("ALTER TABLE runs ADD COLUMN user_message_id TEXT");
    if (!runColumns.some((column) => column.name === "changes_recorded"))
      this.db.exec(
        "ALTER TABLE runs ADD COLUMN changes_recorded INTEGER NOT NULL DEFAULT 0",
      );
    // Resume support: how the run was launched and how often it was resumed.
    if (!runColumns.some((column) => column.name === "config_json"))
      this.db.exec("ALTER TABLE runs ADD COLUMN config_json TEXT");
    if (!runColumns.some((column) => column.name === "attempt"))
      this.db.exec(
        "ALTER TABLE runs ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1",
      );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_groups (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, parent_session_id TEXT,
        permission_mode TEXT NOT NULL, depth INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL, tasks_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_group_tasks (
        group_id TEXT NOT NULL, task_id TEXT NOT NULL, status TEXT NOT NULL,
        result_json TEXT, PRIMARY KEY (group_id, task_id)
      );
      CREATE TABLE IF NOT EXISTS subagents (
        id TEXT PRIMARY KEY, parent_session_id TEXT NOT NULL,
        status TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS aitl_runs (
        run_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        root_session_id TEXT,
        goal_id TEXT,
        report_id TEXT,
        objective TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'code',
        isolation TEXT NOT NULL DEFAULT 'leased',
        status TEXT NOT NULL DEFAULT 'active',
        max_retries_n INTEGER NOT NULL DEFAULT 3,
        max_redecompose_d INTEGER NOT NULL DEFAULT 1,
        poisoning_threshold REAL NOT NULL DEFAULT 0.42,
        case_insensitive_fs INTEGER NOT NULL DEFAULT 0,
        hitl_reason TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_runs_project ON aitl_runs(project_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS aitl_agent_bindings (
        session_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        team_id TEXT,
        task_id TEXT,
        tier INTEGER NOT NULL,
        role TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS aitl_global_contracts (
        run_id TEXT NOT NULL,
        contract_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        domain TEXT NOT NULL DEFAULT 'code',
        producer_team TEXT NOT NULL,
        consumer_teams_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        spec_json TEXT NOT NULL,
        compiled_hash TEXT NOT NULL,
        mock_artifact_path TEXT,
        audit_artifact_path TEXT,
        mock_code TEXT,
        audit_code TEXT,
        audit_sci_payloads_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, contract_id),
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS aitl_contract_rfcs (
        rfc_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        contract_id TEXT NOT NULL,
        proposer_team TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        target_version INTEGER NOT NULL,
        reason TEXT NOT NULL,
        proposed_spec_json TEXT NOT NULL,
        is_safe_subtyping INTEGER NOT NULL DEFAULT 0,
        breaking_fields_json TEXT NOT NULL DEFAULT '[]',
        state TEXT NOT NULL DEFAULT 'pending',
        preempted_task_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        decided_at TEXT,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_rfcs_run ON aitl_contract_rfcs(run_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS aitl_teams (
        run_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        name TEXT NOT NULL,
        domain TEXT NOT NULL DEFAULT 'code',
        isolation TEXT NOT NULL DEFAULT 'leased',
        territory_globs_json TEXT NOT NULL,
        shared_manifests_json TEXT NOT NULL DEFAULT '[]',
        worktree_path TEXT,
        worktree_branch TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        lead_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, team_id),
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS aitl_team_tasks (
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'PENDING',
        allow_paths_json TEXT NOT NULL,
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        pinned_contracts_json TEXT NOT NULL DEFAULT '{}',
        uses_fields_json TEXT NOT NULL DEFAULT '{}',
        verify_cmd TEXT,
        verify_sci_contracts_json TEXT NOT NULL DEFAULT '[]',
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        redecompose_gen INTEGER NOT NULL DEFAULT 0,
        parent_task_id TEXT,
        attempt INTEGER NOT NULL DEFAULT 1,
        worker_session_id TEXT,
        worker_run_id TEXT,
        bifurcation_entry_id TEXT,
        bifurcation_timestamp TEXT,
        poisoning_score REAL NOT NULL DEFAULT 0,
        last_failure_reason TEXT,
        last_verified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, task_id),
        FOREIGN KEY (run_id, team_id) REFERENCES aitl_teams(run_id, team_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_tasks_team ON aitl_team_tasks(run_id, team_id, state);
      CREATE TABLE IF NOT EXISTS aitl_path_leases (
        lease_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        pattern TEXT NOT NULL,
        normalized_pattern TEXT NOT NULL,
        workspace_root TEXT NOT NULL,
        vault_lease_id TEXT,
        acquired_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_leases_run ON aitl_path_leases(run_id, workspace_root);
      CREATE TABLE IF NOT EXISTS aitl_task_snapshots (
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        rel_path TEXT NOT NULL,
        existed_before INTEGER NOT NULL,
        blob_sha256 TEXT,
        file_mode INTEGER,
        captured_at TEXT NOT NULL,
        PRIMARY KEY (run_id, task_id, attempt, rel_path)
      );
      CREATE TABLE IF NOT EXISTS aitl_manifest_intents (
        intent_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        team_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        manifest_path TEXT NOT NULL,
        symbol_key TEXT NOT NULL,
        declaration TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'buffered',
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_intents_run ON aitl_manifest_intents(run_id, manifest_path, status);
      CREATE TABLE IF NOT EXISTS aitl_immunization_rules (
        rule_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        team_id TEXT,
        task_id TEXT,
        category TEXT NOT NULL,
        rule_text TEXT NOT NULL,
        source_witness_type TEXT,
        vault_memory_id TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS aitl_interventions (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        team_id TEXT,
        task_id TEXT,
        layer TEXT NOT NULL,
        action TEXT NOT NULL,
        witness_type TEXT,
        witness_verified INTEGER NOT NULL DEFAULT 1,
        poisoning_score REAL NOT NULL DEFAULT 0,
        counts_toward_retry INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL,
        fix_guidance TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES aitl_runs(run_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_aitl_interventions_run ON aitl_interventions(run_id, created_at DESC);
    `);
    this.db
      .prepare(
        "UPDATE sessions SET context_mode = ? WHERE context_mode IS NULL OR context_mode NOT IN (?, ?)",
      )
      .run(DEFAULT_CONTEXT_MODE, ...CONTEXT_MODES);
    const providerColumns = this.db
      .prepare("PRAGMA table_info(providers)")
      .all() as Array<{ name?: string }>;
    if (!providerColumns.some((column) => column.name === "context_window"))
      this.db.exec("ALTER TABLE providers ADD COLUMN context_window INTEGER");
    if (!providerColumns.some((column) => column.name === "pricing_json"))
      this.db.exec("ALTER TABLE providers ADD COLUMN pricing_json TEXT");
    const scheduleColumns = this.db
      .prepare("PRAGMA table_info(schedules)")
      .all() as Array<{ name?: string }>;
    if (!scheduleColumns.some((column) => column.name === "last_failure_json"))
      this.db.exec("ALTER TABLE schedules ADD COLUMN last_failure_json TEXT");
    this.switchOffTasksOfBefore();
    if (
      !this.db.prepare("SELECT 1 FROM settings WHERE key = 'language'").get()
    ) {
      const insert = this.db.prepare(
        "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
      );
      insert.run("language", "zh-CN");
      insert.run("theme", "system");
      insert.run("permissionMode", "auto");
    }
    this.db
      .prepare(
        "INSERT OR IGNORE INTO schema_meta(key, value) VALUES ('version', '1')",
      )
      .run();
  }

  getSettings(): AppSnapshot["settings"] {
    const values = new Map(
      (
        this.db.prepare("SELECT key, value FROM settings").all() as Array<{
          key: string;
          value: string;
        }>
      ).map((row) => [row.key, row.value]),
    );
    const lastProject = values.get("lastProjectId");
    const lastSession = values.get("lastSessionId");
    const lastProvider = values.get("lastProviderId");
    const vaultTools = values.get("vaultTools");
    const aiCommitMessages = values.get("aiCommitMessages");
    const sciPythonPath = values.get("sciPythonPath");
    const sciEmbeddingProfile = values.get("sciEmbeddingProfile");
    const sciGlobalKbPath = values.get("sciGlobalKbPath");
    const sciAutoGroundAllModes = values.get("sciAutoGroundAllModes");
    const rawThinkingLevel = values.get("thinkingLevel");
    const thinkingLevel = isThinkingLevel(rawThinkingLevel)
      ? rawThinkingLevel
      : undefined;
    return {
      language: (values.get("language") as Language | undefined) ?? "zh-CN",
      theme: (values.get("theme") as ThemeMode | undefined) ?? "system",
      permissionMode:
        (values.get("permissionMode") as PermissionMode | undefined) ?? "auto",
      ...(lastProject ? { lastProjectId: lastProject } : {}),
      ...(lastSession ? { lastSessionId: lastSession } : {}),
      ...(lastProvider ? { lastProviderId: lastProvider } : {}),
      ...(vaultTools ? { vaultTools } : {}),
      ...(aiCommitMessages ? { aiCommitMessages } : {}),
      ...(sciPythonPath ? { sciPythonPath } : {}),
      ...(sciEmbeddingProfile ? { sciEmbeddingProfile } : {}),
      ...(sciGlobalKbPath ? { sciGlobalKbPath } : {}),
      ...(sciAutoGroundAllModes !== undefined ? { sciAutoGroundAllModes } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
    };
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  enqueueMessage(input: QueuedMessageInput): QueuedMessage {
    const session = this.getSession(input.sessionId);
    if (!session) throw new Error("Session not found");
    const existing = this.getQueuedMessage(input.id);
    if (existing) {
      if (
        existing.sessionId !== input.sessionId ||
        existing.prompt !== input.prompt ||
        existing.mode !== input.mode ||
        existing.permissionMode !== input.permissionMode ||
        existing.providerId !== input.providerId ||
        existing.providerVersion !== input.providerVersion ||
        existing.goalId !== input.goalId ||
        JSON.stringify(existing.attachmentIds) !==
          JSON.stringify(input.attachmentIds)
      )
        throw new Error("Message ID conflicts with a different request");
      return existing;
    }
    if (this.listQueuedMessages(input.sessionId).length >= 100)
      throw new Error("This session already has 100 pending messages");
    const now = new Date().toISOString();
    const { id, sessionId, prompt, ...config } = input;
    this.db
      .prepare(
        "INSERT INTO queued_messages(id,session_id,prompt,config_json,status,created_at,updated_at) VALUES (?,?,?,?,'queued',?,?)",
      )
      .run(id, sessionId, prompt, JSON.stringify(config), now, now);
    return this.getQueuedMessage(id)!;
  }

  getQueuedMessage(id: string): QueuedMessage | undefined {
    const row = this.db
      .prepare(
        "SELECT q.*,s.project_id FROM queued_messages q JOIN sessions s ON s.id=q.session_id WHERE q.id=?",
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.toQueuedMessage(row) : undefined;
  }

  listQueuedMessages(sessionId?: string): QueuedMessage[] {
    const rows = this.db
      .prepare(
        `SELECT q.*,s.project_id FROM queued_messages q JOIN sessions s ON s.id=q.session_id
         WHERE q.status IN ('queued','dispatching','failed')${sessionId ? " AND q.session_id=?" : ""}
         ORDER BY q.created_at,q.rowid`,
      )
      .all(...(sessionId ? [sessionId] : [])) as Record<string, unknown>[];
    return rows.map((row) => this.toQueuedMessage(row));
  }

  updateQueuedMessage(
    id: string,
    patch: Partial<Pick<QueuedMessage, "status" | "runId" | "error">>,
  ): QueuedMessage {
    const current = this.getQueuedMessage(id);
    if (!current) throw new Error("Queued message not found");
    const next = { ...current, ...patch };
    this.db
      .prepare(
        "UPDATE queued_messages SET status=?,run_id=?,error=?,updated_at=? WHERE id=?",
      )
      .run(
        next.status,
        next.runId ?? null,
        next.error ?? null,
        new Date().toISOString(),
        id,
      );
    return this.getQueuedMessage(id)!;
  }

  claimNextQueuedMessage(sessionId: string): QueuedMessage | undefined {
    return this.db.transaction(() => {
      const next = this.listQueuedMessages(sessionId)[0];
      if (!next || next.status !== "queued") return undefined;
      return this.updateQueuedMessage(next.id, { status: "dispatching" });
    })();
  }

  cancelQueuedMessage(id: string): QueuedMessage {
    const message = this.getQueuedMessage(id);
    if (!message) throw new Error("Queued message not found");
    if (message.status === "cancelled") return message;
    if (message.status !== "queued" && message.status !== "failed")
      throw new Error("This message has already been dispatched");
    return this.updateQueuedMessage(id, {
      status: "cancelled",
      error: undefined,
    });
  }

  cancelMessageSubmission(input: QueuedMessageInput): QueuedMessage {
    return this.db.transaction(() => {
      this.enqueueMessage(input);
      return this.cancelQueuedMessage(input.id);
    })();
  }

  retryQueuedMessage(id: string): QueuedMessage {
    const message = this.getQueuedMessage(id);
    if (!message) throw new Error("Queued message not found");
    if (message.status === "queued") return message;
    if (message.status !== "failed")
      throw new Error("Only failed messages can be retried");
    return this.updateQueuedMessage(id, { status: "queued", error: undefined });
  }

  failPendingMessages(sessionId: string, reason: string): QueuedMessage[] {
    return this.listQueuedMessages(sessionId)
      .filter((message) => message.status === "queued")
      .map((message) =>
        this.updateQueuedMessage(message.id, {
          status: "failed",
          error: reason,
        }),
      );
  }

  recoverMessageQueue(): void {
    for (const message of this.listQueuedMessages()) {
      if (message.status === "dispatching") {
        this.updateQueuedMessage(message.id, {
          status: "failed",
          error:
            "Dispatch was interrupted. Review the session before retrying; it may have already started.",
        });
      }
    }
    for (const sessionId of new Set(
      this.listQueuedMessages().map((message) => message.sessionId),
    )) {
      const latest = this.latestSessionRun(sessionId);
      if (
        latest &&
        ["failed", "cancelled", "interrupted", "unknown"].includes(
          latest.status,
        )
      )
        this.failPendingMessages(
          sessionId,
          "The previous run did not finish successfully. Review the session before retrying.",
        );
    }
  }

  private toQueuedMessage(row: Record<string, unknown>): QueuedMessage {
    const config = JSON.parse(String(row.config_json)) as Omit<
      QueuedMessageInput,
      "id" | "sessionId" | "prompt"
    >;
    return {
      ...config,
      id: String(row.id),
      sessionId: String(row.session_id),
      projectId: String(row.project_id),
      prompt: String(row.prompt),
      status: row.status as QueuedMessage["status"],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      ...(row.run_id ? { runId: String(row.run_id) } : {}),
      ...(row.error ? { error: String(row.error) } : {}),
    };
  }

  registerWorkerProject(childProjectId: string, parentProjectId: string): void {
    const projects = this.listProjects();
    const child = projects.find((project) => project.id === childProjectId);
    const parent = projects.find((project) => project.id === parentProjectId);
    if (!child || !parent || child.id === parent.id)
      throw new Error("Invalid worker project lineage");
    const key = child.id;
    const record = {
      childProjectId: child.id,
      parentProjectId: parent.id,
      childRoot: fs.realpathSync(child.rootPath),
      parentRoot: fs.realpathSync(parent.rootPath),
    };
    const existing = this.getDocument<typeof record>(
      "worker-project-lineage",
      key,
    );
    if (existing && JSON.stringify(existing) !== JSON.stringify(record))
      throw new Error("Worker project lineage conflict");
    this.saveDocument("worker-project-lineage", key, record);
  }

  projectPolicyChain(projectId: string): Project[] {
    const projects = this.listProjects();
    const result: Project[] = [];
    const seen = new Set<string>();
    let current = projects.find((project) => project.id === projectId);
    while (current) {
      if (seen.has(current.id))
        throw new Error("Invalid worker project lineage cycle");
      seen.add(current.id);
      result.push(current);
      const link = this.getDocument<{
        childProjectId: string;
        parentProjectId: string;
        childRoot: string;
        parentRoot: string;
      }>("worker-project-lineage", current.id);
      if (!link) break;
      const parent = projects.find(
        (project) => project.id === link.parentProjectId,
      );
      if (
        !parent ||
        link.childProjectId !== current.id ||
        fs.realpathSync(current.rootPath) !== link.childRoot ||
        fs.realpathSync(parent.rootPath) !== link.parentRoot
      )
        throw new Error(
          "Worker project lineage no longer matches its trusted roots",
        );
      current = parent;
    }
    return result;
  }

  listProjects(): Project[] {
    const rows = this.db
      .prepare("SELECT * FROM projects ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toProject(r));
  }

  createProject(input: {
    rootPath: string;
    name?: string;
    permissionMode?: PermissionMode;
  }): Project {
    const rootPath = path.resolve(input.rootPath);
    if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory())
      throw new Error(
        this.getSettings().language === "zh-CN"
          ? `这个路径不是文件夹，不能作为项目打开：${rootPath}`
          : `Project path is not a directory: ${rootPath}`,
      );
    const existing = this.db
      .prepare(
        "SELECT * FROM projects WHERE root_path IN (@rootPath, @canonical) ORDER BY root_path = @rootPath DESC",
      )
      .get({ rootPath, canonical: canonicalPath(rootPath) }) as
      | Record<string, unknown>
      | undefined;
    if (existing) return this.toProject(existing);
    const now = new Date().toISOString();
    const project: Project = {
      id: `proj_${crypto.randomUUID()}`,
      name: input.name?.trim() || path.basename(rootPath),
      rootPath,
      createdAt: now,
      updatedAt: now,
      permissionMode: input.permissionMode ?? "auto",
    };
    this.db
      .prepare(
        "INSERT INTO projects(id,name,root_path,permission_mode,created_at,updated_at) VALUES (@id,@name,@rootPath,@permissionMode,@createdAt,@updatedAt)",
      )
      .run({
        ...project,
        rootPath: project.rootPath,
        permissionMode: project.permissionMode,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      });
    this.setSetting("lastProjectId", project.id);
    this.emit({
      type: "project.created",
      projectId: project.id,
      payload: { name: project.name, rootPath },
    });
    return project;
  }

  /**
   * Change the project's permission ceiling. This is an explicit user action:
   * a run request can never promote the stored policy, but the owner can raise
   * or lower it here, which is the only way a project created as "auto" can use
   * "full" or "yolo".
   */
  setProjectPermission(
    projectId: string,
    permissionMode: PermissionMode,
  ): Project {
    if (!["ask", "auto", "full", "yolo"].includes(permissionMode))
      throw new Error(`Invalid permission mode: ${String(permissionMode)}`);
    const existing = this.db
      .prepare("SELECT * FROM projects WHERE id = ?")
      .get(projectId) as Record<string, unknown> | undefined;
    if (!existing) throw new Error("Project not found");
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE projects SET permission_mode = ?, updated_at = ? WHERE id = ?",
      )
      .run(permissionMode, updatedAt, projectId);
    const project = this.toProject({
      ...existing,
      permission_mode: permissionMode,
      updated_at: updatedAt,
    });
    this.emit({
      type: "project.updated",
      projectId,
      payload: { permissionMode },
    });
    return project;
  }

  listSessions(projectId?: string): Session[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              "SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC",
            )
            .all(projectId)
        : this.db
            .prepare("SELECT * FROM sessions ORDER BY updated_at DESC")
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.toSession(r));
  }

  createSession(
    projectId: string,
    title = "New session",
    mode: Session["mode"] = "execute",
    contextMode: ContextMode = DEFAULT_CONTEXT_MODE,
    parentSessionId?: string,
  ): Session {
    if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId))
      throw new Error("Project not found");
    if (
      parentSessionId &&
      !this.db
        .prepare("SELECT 1 FROM sessions WHERE id = ?")
        .get(parentSessionId)
    )
      throw new Error("Parent session not found");
    if (!isContextMode(contextMode))
      throw new Error(
        `Unsupported context mode: ${String(contextMode)} (expected ${CONTEXT_MODES.join(" | ")})`,
      );
    const now = new Date().toISOString();
    const session: Session = {
      id: `sess_${crypto.randomUUID()}`,
      projectId,
      title,
      mode,
      contextMode,
      ...(parentSessionId ? { parentSessionId } : {}),
      status: "idle",
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        "INSERT INTO sessions(id,project_id,title,mode,context_mode,parent_session_id,status,created_at,updated_at) VALUES (@id,@projectId,@title,@mode,@contextMode,@parentSessionId,@status,@createdAt,@updatedAt)",
      )
      .run({ ...session, parentSessionId: parentSessionId ?? null });
    this.emit({
      type: "session.created",
      projectId,
      sessionId: session.id,
      payload: { title, mode, contextMode },
    });
    return session;
  }

  getSession(sessionId: string): Session | undefined {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? this.toSession(row) : undefined;
  }

  setSessionContextMode(sessionId: string, contextMode: ContextMode): Session {
    if (!isContextMode(contextMode)) {
      throw new Error(`Unsupported context mode: ${String(contextMode)}`);
    }
    const session = this.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const msgCount = (
      this.db
        .prepare("SELECT COUNT(*) as count FROM messages WHERE session_id = ?")
        .get(sessionId) as { count: number }
    ).count;
    if (msgCount > 0) {
      throw new Error(
        "Cannot change context mode of a session with existing messages",
      );
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE sessions SET context_mode = ?, updated_at = ? WHERE id = ?",
      )
      .run(contextMode, now, sessionId);
    session.contextMode = contextMode;
    session.updatedAt = now;
    this.emit({
      type: "session.updated",
      projectId: session.projectId,
      sessionId: session.id,
      payload: { contextMode },
    });
    return session;
  }

  setSessionStatus(sessionId: string, status: Session["status"]): void {
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, now, sessionId);
  }

  setSessionMode(sessionId: string, mode: Session["mode"]): void {
    this.db
      .prepare("UPDATE sessions SET mode = ? WHERE id = ?")
      .run(mode, sessionId);
  }

  addMessage(
    sessionId: string,
    role: Message["role"],
    text: string,
    toolName?: string,
    toolState?: ToolState,
    toolCallId?: string,
  ): Message {
    const storedText = role === "tool" ? truncateToolMessage(text) : text;
    const message: Message = {
      id: `msg_${crypto.randomUUID()}`,
      sessionId,
      role,
      text: storedText,
      ...(toolName ? { toolName } : {}),
      ...(toolState ? { toolState } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO messages(id,session_id,role,text,tool_name,tool_state,tool_call_id,created_at) VALUES (@id,@sessionId,@role,@text,@toolName,@toolState,@toolCallId,@createdAt)",
      )
      .run({
        ...message,
        toolName: toolName ?? null,
        toolState: toolState ?? null,
        toolCallId: toolCallId ?? null,
      });
    this.db
      .prepare("UPDATE sessions SET updated_at = ? WHERE id = ?")
      .run(message.createdAt, sessionId);

    if (role === "user") {
      const session = this.getSession(sessionId);
      if (
        session &&
        (!session.title ||
          session.title === "New session" ||
          session.title === "新会话")
      ) {
        const firstLine = text.trim().split("\n")[0]?.trim() || "";
        const summary = firstLine.slice(0, 30);
        if (summary) {
          this.db
            .prepare(
              "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
            )
            .run(summary, message.createdAt, sessionId);
          this.emit({
            type: "session.created",
            projectId: session.projectId,
            sessionId,
            payload: {
              ...session,
              title: summary,
              updatedAt: message.createdAt,
            },
          });
        }
      }
    }

    return message;
  }

  /**
   * Copy a session's transcript into another session, stopping before the
   * (keepUserTurns + 1)-th user message. Original timestamps are kept so the
   * forked transcript sorts exactly like the source. Returns the copy count.
   */
  copyMessages(
    fromSessionId: string,
    toSessionId: string,
    keepUserTurns: number,
  ): number {
    const rows = this.db
      .prepare(
        "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at, rowid",
      )
      .all(fromSessionId) as Array<Record<string, unknown>>;
    const insert = this.db.prepare(
      "INSERT INTO messages(id,session_id,role,text,tool_name,tool_state,tool_call_id,created_at) VALUES (?,?,?,?,?,?,?,?)",
    );
    let userTurns = 0;
    let copied = 0;
    this.db.transaction(() => {
      for (const row of rows) {
        if (row.role === "user") {
          if (userTurns >= keepUserTurns) break;
          userTurns += 1;
        }
        insert.run(
          `msg_${crypto.randomUUID()}`,
          toSessionId,
          row.role,
          row.text,
          row.tool_name ?? null,
          row.tool_state ?? null,
          row.tool_call_id ?? null,
          row.created_at,
        );
        copied += 1;
      }
    })();
    return copied;
  }

  /**
   * Remove a session and its transcript. Messages and runs cascade; approval
   * rows have no foreign key, so they are removed explicitly. Forked children
   * keep their copy of the history and just lose the parent link.
   */
  deleteSession(sessionId: string): void {
    const session = this.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    this.db.transaction(() => {
      this.db
        .prepare("DELETE FROM approvals WHERE session_id = ?")
        .run(sessionId);
      this.db
        .prepare(
          "UPDATE sessions SET parent_session_id = NULL WHERE parent_session_id = ?",
        )
        .run(sessionId);
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    })();
    this.emit({
      type: "session.deleted",
      projectId: session.projectId,
      sessionId,
      payload: { id: sessionId },
    });
  }

  updateSessionTitle(sessionId: string, title: string): Session {
    const session = this.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
      .run(title, now, sessionId);
    const updated = { ...session, title, updatedAt: now };
    this.emit({
      type: "session.created",
      projectId: session.projectId,
      sessionId,
      payload: updated,
    });
    return updated;
  }

  /**
   * Update sidebar metadata only. Does not touch updated_at, so pinning or
   * archiving never reorders the recency list.
   */
  updateSessionMeta(sessionId: string, patch: SessionMetaPatch): Session {
    const session = this.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const key of ["pinned", "archived", "unread"] as const) {
      if (typeof patch[key] === "boolean") {
        sets.push(`${key} = ?`);
        values.push(patch[key] ? 1 : 0);
      }
    }
    if (patch.group !== undefined) {
      const group =
        typeof patch.group === "string" ? patch.group.trim().slice(0, 80) : "";
      sets.push("group_name = ?");
      values.push(group || null);
    }
    if (sets.length > 0)
      this.db
        .prepare(`UPDATE sessions SET ${sets.join(", ")} WHERE id = ?`)
        .run(...values, sessionId);
    const updated = this.getSession(sessionId) ?? session;
    this.emit({
      type: "session.created",
      projectId: session.projectId,
      sessionId,
      payload: { ...updated },
    });
    return updated;
  }

  private messageForTransport(row: Record<string, unknown>): Message {
    const text = String(row.text);
    const item: Message = {
      id: String(row.id),
      sessionId: String(row.session_id),
      role: row.role as Message["role"],
      text,
      createdAt: String(row.created_at),
      ...(row.tool_name ? { toolName: String(row.tool_name) } : {}),
      ...(row.tool_state ? { toolState: row.tool_state as ToolState } : {}),
      ...(row.tool_call_id ? { toolCallId: String(row.tool_call_id) } : {}),
    };
    const attachments = this.db
      .prepare(
        "SELECT a.id,a.name,a.mime_type,a.size_bytes FROM message_attachments ma JOIN attachments a ON a.id=ma.attachment_id WHERE ma.message_id=?",
      )
      .all(item.id) as Record<string, unknown>[];
    if (attachments.length)
      item.attachments = attachments.map((a) => ({
        id: String(a.id),
        name: String(a.name),
        mimeType: a.mime_type ? String(a.mime_type) : undefined,
        sizeBytes: Number(a.size_bytes),
      }));
    if (Buffer.byteLength(JSON.stringify(item)) > HISTORY_PAGE_BYTES - 16384) {
      item.text =
        "[Content exceeds the history page byte budget. Use readMessageContent to read the complete message.]";
      item.content = {
        state: "partial",
        utf8Bytes: Buffer.byteLength(text),
        sha256: crypto.createHash("sha256").update(text).digest("hex"),
        readMethod: "readMessageContent",
        chunkByteLimit: MESSAGE_CHUNK_BYTES,
      };
    }
    if (Buffer.byteLength(JSON.stringify(item)) > HISTORY_PAGE_BYTES - 16384)
      throw new Error("MESSAGE_METADATA_TOO_LARGE: " + item.id);
    return item;
  }

  readMessageContent(
    projectId: string,
    sessionId: string,
    messageId: string,
    byteOffset = 0,
    byteLimit = MESSAGE_CHUNK_BYTES,
    expectedSha256?: string,
  ) {
    const session = this.getSession(sessionId);
    const fail = (code: string, message: string): never => {
      throw Object.assign(new Error(code + ": " + message), { code });
    };
    if (!session || session.projectId !== projectId)
      fail("MESSAGE_SCOPE_MISMATCH", "Session does not belong to project");
    if (
      !Number.isSafeInteger(byteOffset) ||
      byteOffset < 0 ||
      !Number.isSafeInteger(byteLimit) ||
      byteLimit < 4 ||
      byteLimit > MESSAGE_CHUNK_BYTES
    )
      fail("MESSAGE_RANGE_INVALID", "Invalid message content byte range");
    const row = this.db
      .prepare("SELECT text FROM messages WHERE id=? AND session_id=?")
      .get(messageId, sessionId) as { text: string } | undefined;
    if (!row) return fail("MESSAGE_NOT_FOUND", "Message not found in session");
    if (!expectedSha256 || !/^[a-f0-9]{64}$/.test(expectedSha256))
      fail(
        "MESSAGE_HASH_REQUIRED",
        "expectedSha256 from the page metadata is required",
      );
    const bytes = Buffer.from(row.text, "utf8");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    if (expectedSha256 !== sha256)
      fail(
        "MESSAGE_CONTENT_CHANGED",
        "Reload page metadata before reading changed content",
      );
    if (
      byteOffset > bytes.length ||
      (byteOffset < bytes.length && (bytes[byteOffset]! & 0xc0) === 0x80)
    )
      fail("MESSAGE_RANGE_INVALID", "Invalid UTF-8 byte boundary");
    let end = Math.min(bytes.length, byteOffset + byteLimit);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    return {
      messageId,
      sessionId,
      text: bytes.subarray(byteOffset, end).toString("utf8"),
      byteOffset,
      nextByteOffset: end,
      utf8Bytes: bytes.length,
      sha256,
      complete: end === bytes.length,
    };
  }

  listSessionMessages(
    projectId: string,
    sessionId: string,
    beforeCursor?: string,
    limit = 50,
  ): SessionMessagePage {
    const session = this.getSession(sessionId);
    if (!session || session.projectId !== projectId)
      throw new Error("Session does not belong to project");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Invalid message page limit");
    let before = Number.MAX_SAFE_INTEGER;
    if (beforeCursor !== undefined) {
      try {
        if (beforeCursor.length > 2048) throw new Error();
        const cursor = JSON.parse(
          Buffer.from(beforeCursor, "base64url").toString("utf8"),
        );
        if (
          cursor.v !== 1 ||
          cursor.sessionId !== sessionId ||
          cursor.projectId !== projectId ||
          !Number.isSafeInteger(cursor.rowid) ||
          cursor.rowid < 1
        )
          throw new Error();
        before = cursor.rowid;
      } catch {
        throw new Error("Invalid session message cursor");
      }
    }
    const items: Message[] = [];
    let hasMore = false;
    let oldest = before;
    let serializedBytes = 8192;
    const rows = this.db
      .prepare(
        "SELECT rowid AS cursor_rowid,* FROM messages WHERE session_id=? AND rowid<? ORDER BY rowid DESC LIMIT ?",
      )
      .iterate(sessionId, before, limit + 1) as Iterable<
      Record<string, unknown>
    >;
    for (const row of rows) {
      if (items.length === limit) {
        hasMore = true;
        break;
      }
      const item = this.messageForTransport(row);
      const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (serializedBytes + bytes > HISTORY_PAGE_BYTES) {
        hasMore = true;
        break;
      }
      items.push(item);
      serializedBytes += bytes;
      oldest = Number(row.cursor_rowid);
    }
    const result: SessionMessagePage & { serializedBytes: number } = {
      items: items.reverse(),
      hasMore,
      byteLimit: HISTORY_PAGE_BYTES,
      serializedBytes: 0,
      ...(hasMore
        ? {
            nextCursor: Buffer.from(
              JSON.stringify({ v: 1, projectId, sessionId, rowid: oldest }),
            ).toString("base64url"),
          }
        : {}),
    };
    for (let pass = 0; pass < 3; pass++)
      result.serializedBytes = Buffer.byteLength(JSON.stringify(result));
    return result;
  }

  private snapshotHistory(include: boolean): Message[] {
    if (!include) return [];
    const items: Message[] = [];
    let bytes = 8192;
    for (const row of this.db
      .prepare("SELECT * FROM messages ORDER BY rowid DESC LIMIT 500")
      .iterate() as Iterable<Record<string, unknown>>) {
      const item = this.messageForTransport(row);
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (bytes + size > HISTORY_PAGE_BYTES) break;
      items.push(item);
      bytes += size;
    }
    return items.reverse();
  }

  listActiveRuns(projectId?: string, sessionId?: string): RunSummary[] {
    const rows = this.db
      .prepare(
        "SELECT r.* FROM runs r JOIN sessions s ON s.id = r.session_id WHERE r.status IN ('queued','running','waiting') AND (? IS NULL OR s.project_id = ?) AND (? IS NULL OR s.id = ?) ORDER BY r.started_at,r.id",
      )
      .all(
        projectId ?? null,
        projectId ?? null,
        sessionId ?? null,
        sessionId ?? null,
      ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.toRunSummary(r));
  }

  listMessages(sessionId?: string): Message[] {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              "SELECT * FROM messages WHERE session_id = ? ORDER BY created_at",
            )
            .all(sessionId)
        : this.db
            .prepare(
              "SELECT * FROM messages ORDER BY created_at DESC LIMIT 500",
            )
            .all()
    ) as Array<Record<string, unknown>>;
    const linked = this.db
      .prepare(
        sessionId
          ? "SELECT ma.message_id, a.id, a.name, a.mime_type, a.size_bytes FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id JOIN messages m ON m.id = ma.message_id WHERE m.session_id = ?"
          : "SELECT ma.message_id, a.id, a.name, a.mime_type, a.size_bytes FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id WHERE ma.message_id IN (SELECT id FROM messages ORDER BY created_at DESC LIMIT 500)",
      )
      .all(...(sessionId ? [sessionId] : [])) as Array<Record<string, unknown>>;
    const attachments = new Map<string, NonNullable<Message["attachments"]>>();
    for (const row of linked) {
      const key = String(row.message_id);
      const items = attachments.get(key) ?? [];
      items.push({
        id: String(row.id),
        name: String(row.name),
        sizeBytes: Number(row.size_bytes),
        ...(row.mime_type ? { mimeType: String(row.mime_type) } : {}),
      });
      attachments.set(key, items);
    }
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      role: r.role as Message["role"],
      text: String(r.text),
      ...(r.tool_name ? { toolName: String(r.tool_name) } : {}),
      ...(r.tool_state ? { toolState: r.tool_state as ToolState } : {}),
      ...(r.tool_call_id ? { toolCallId: String(r.tool_call_id) } : {}),
      createdAt: String(r.created_at),
      ...(attachments.has(String(r.id))
        ? { attachments: attachments.get(String(r.id)) }
        : {}),
    }));
  }

  linkMessageAttachments(
    messageId: string,
    attachmentIds: readonly string[],
  ): void {
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO message_attachments(message_id,attachment_id) VALUES (?,?)",
    );
    this.db.transaction(() => {
      for (const id of attachmentIds) insert.run(messageId, id);
    })();
  }

  listProviders(): ProviderConfig[] {
    const rows = this.db
      .prepare("SELECT * FROM providers ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      protocol: r.protocol as ProviderConfig["protocol"],
      baseUrl: String(r.base_url),
      modelId: String(r.model_id),
      ...(Number.isSafeInteger(r.context_window) && Number(r.context_window) > 0
        ? { contextWindow: Number(r.context_window) }
        : {}),
      ...(parsePricing(r.pricing_json)
        ? { pricing: parsePricing(r.pricing_json) }
        : {}),
      ...(r.credential_ref ? { credentialRef: String(r.credential_ref) } : {}),
      hasCredential: Boolean(r.credential_ref),
      capabilities: JSON.parse(
        String(r.capabilities_json),
      ) as ProviderConfig["capabilities"],
      enabled: Boolean(r.enabled),
      updatedAt: String(r.updated_at),
    }));
  }

  saveProvider(
    provider: Omit<ProviderConfig, "hasCredential" | "updatedAt"> & {
      credentialRef?: string;
    },
  ): ProviderConfig {
    if (
      provider.contextWindow !== undefined &&
      (!Number.isSafeInteger(provider.contextWindow) ||
        provider.contextWindow < 1024)
    )
      throw new Error("Invalid context window");
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO providers(id,name,protocol,base_url,model_id,credential_ref,context_window,pricing_json,capabilities_json,enabled,updated_at) VALUES (@id,@name,@protocol,@baseUrl,@modelId,@credentialRef,@contextWindow,@pricing,@capabilities,@enabled,@updatedAt) ON CONFLICT(id) DO UPDATE SET name=excluded.name,protocol=excluded.protocol,base_url=excluded.base_url,model_id=excluded.model_id,credential_ref=excluded.credential_ref,context_window=excluded.context_window,pricing_json=excluded.pricing_json,capabilities_json=excluded.capabilities_json,enabled=excluded.enabled,updated_at=excluded.updated_at",
      )
      .run({
        id: provider.id,
        name: provider.name,
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        modelId: provider.modelId,
        credentialRef: provider.credentialRef ?? null,
        contextWindow: provider.contextWindow ?? null,
        pricing: parsePricing(provider.pricing)
          ? JSON.stringify(parsePricing(provider.pricing))
          : null,
        capabilities: JSON.stringify(provider.capabilities),
        enabled: provider.enabled ? 1 : 0,
        updatedAt: now,
      });
    this.emit({
      type: "provider.updated",
      payload: {
        id: provider.id,
        protocol: provider.protocol,
        modelId: provider.modelId,
      },
    });
    return this.listProviders().find((item) => item.id === provider.id)!;
  }

  deleteProvider(id: string): void {
    this.db.prepare("DELETE FROM providers WHERE id = ?").run(id);
    this.db
      .prepare(
        "DELETE FROM settings WHERE key = 'lastProviderId' AND value = ?",
      )
      .run(id);
    this.emit({ type: "provider.updated", payload: { id, deleted: true } });
  }

  createRun(
    sessionId: string,
    provider?: string,
    model?: string,
    userMessageId?: string,
  ): RunSummary {
    const run: RunSummary = {
      id: `run_${crypto.randomUUID()}`,
      sessionId,
      status: "queued",
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(userMessageId ? { userMessageId } : {}),
      startedAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO runs(id,session_id,status,provider,model,user_message_id,started_at) VALUES (@id,@sessionId,@status,@provider,@model,@userMessageId,@startedAt)",
      )
      .run({
        ...run,
        provider: provider ?? null,
        model: model ?? null,
        userMessageId: userMessageId ?? null,
      });
    this.setSessionStatus(sessionId, "running");
    return run;
  }

  updateRun(
    runId: string,
    status: RunSummary["status"],
    stats?: { tokens?: number; durationMs?: number },
  ): void {
    const endedAt = [
      "succeeded",
      "failed",
      "cancelled",
      "interrupted",
      "unknown",
    ].includes(status)
      ? new Date().toISOString()
      : null;
    this.db
      .prepare(
        "UPDATE runs SET status = ?, ended_at = COALESCE(?, ended_at), tokens = COALESCE(?, tokens), duration_ms = COALESCE(?, duration_ms) WHERE id = ?",
      )
      .run(
        status,
        endedAt,
        stats?.tokens ?? null,
        stats?.durationMs ?? null,
        runId,
      );
    const row = this.db
      .prepare("SELECT session_id FROM runs WHERE id = ?")
      .get(runId) as { session_id: string } | undefined;
    if (row && endedAt)
      this.setSessionStatus(
        row.session_id,
        status === "succeeded"
          ? "completed"
          : status === "cancelled"
            ? "cancelled"
            : "failed",
      );
  }

  /**
   * Recover runs left in a non-terminal state by a crashed Host. A run whose
   * full durable per-tool-call history contains an unsettled or ambiguous execution is deliberately marked
   * unknown: the external side effect may have happened and must not be
   * replayed automatically. Runs that had not entered a tool execution are
   * safe to describe as interrupted.
   */
  private hasUnsettledToolEffects(runId: string): boolean {
    const rows = this.db
      .prepare(
        "SELECT type,payload_json FROM app_events WHERE run_id=? ORDER BY sequence",
      )
      .all(runId) as { type: string; payload_json: string }[];
    const integrity = this.db
      .prepare(
        "SELECT event_count,last_sequence FROM run_event_integrity WHERE run_id=?",
      )
      .get(runId) as { event_count: number; last_sequence: number } | undefined;
    const latest = this.db
      .prepare(
        "SELECT MAX(sequence) AS sequence FROM app_events WHERE run_id=?",
      )
      .get(runId) as { sequence?: number };
    if (
      !rows.length ||
      !integrity ||
      integrity.event_count !== rows.length ||
      integrity.last_sequence !== latest.sequence
    )
      return true;
    const states = new Map<string, "active" | "ended">();
    const starts = new Set([
      "tool.prepared",
      "tool.running",
      "engine.tool_execution_start",
    ]);
    const updates = new Set(["tool.output", "engine.tool_execution_update"]);
    const ends = new Set([
      "tool.succeeded",
      "tool.failed",
      "tool.cancelled",
      "engine.tool_execution_end",
    ]);
    for (const event of rows) {
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(event.payload_json);
      } catch {
        return true;
      }
      if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        payload.truncated === true
      )
        return true;
      if (
        !starts.has(event.type) &&
        !updates.has(event.type) &&
        !ends.has(event.type)
      )
        continue;
      const id = payload.toolCallId;
      if (typeof id !== "string" || !id.trim()) return true;
      const state = states.get(id);
      if (starts.has(event.type)) {
        if (state === "ended") return true;
        states.set(id, "active");
      } else if (updates.has(event.type)) {
        if (state !== "active") return true;
      } else {
        if (state === undefined) return true;
        states.set(id, "ended");
      }
    }
    return [...states.values()].some((state) => state === "active");
  }

  recoverStaleRunsDetailed(): RecoveredRun[] {
    this.db
      .prepare(
        "UPDATE operations SET outcome = 'unknown' WHERE outcome = 'pending'",
      )
      .run();
    const rows = this.db
      .prepare(
        "SELECT id, session_id FROM runs WHERE status IN ('queued','running','waiting') ORDER BY started_at",
      )
      .all() as Array<{ id: string; session_id: string }>;

    const update = this.db.prepare(
      "UPDATE runs SET status = ?, ended_at = ? WHERE id = ? AND status IN ('queued','running','waiting')",
    );
    const now = new Date().toISOString();
    const recovered: RecoveredRun[] = [];

    const transaction = this.db.transaction(() => {
      for (const row of rows) {
        const status = this.hasUnsettledToolEffects(row.id)
          ? "unknown"
          : "interrupted";
        const result = update.run(status, now, row.id);
        if (result.changes > 0) {
          this.setSessionStatus(row.session_id, "failed");
          recovered.push({ runId: row.id, status });
        }
      }
    });
    transaction();
    this.recoverPendingApprovals(recovered.map((run) => run.runId));
    return recovered;
  }

  /** Backwards-compatible recovery API used by older integrations. */
  recoverStaleRuns(): string[] {
    return this.recoverStaleRunsDetailed().map((run) => run.runId);
  }

  /**
   * Keep what a run has said although it has no final answer. The text was on the screen, and
   * without this message it would be gone with the run.
   */
  keepUnfinishedAnswer(
    runId: string,
    ending: "failed" | "cancelled" | "interrupted" | "unknown",
  ): void {
    const run = this.getRun(runId);
    if (!run) return;
    const events = this.db
      .prepare(
        `SELECT type, payload_json FROM app_events
         WHERE run_id = ?
         AND type IN ('assistant.delta', 'tool.prepared', 'run.retrying', 'run.resumed')
         ORDER BY sequence`,
      )
      .all(runId) as Array<{ type: string; payload_json: string }>;
    let paragraphs = [""];
    let brokeOff = false;
    for (const { type, payload_json } of events) {
      const { text } = JSON.parse(payload_json) as { text?: unknown };
      if (type === "tool.prepared") paragraphs.push("");
      // What was said before has been kept when the run was lost.
      else if (type === "run.resumed") paragraphs = [""];
      else if (typeof text === "string") {
        const before = paragraphs.pop();
        // The model started this answer again.
        paragraphs.push(brokeOff ? text : before + text);
      }
      brokeOff = type === "run.retrying";
    }
    const said = paragraphs
      .map((text) => text.trim())
      .filter(Boolean)
      .join("\n\n");
    // The reason of a failure is a message of its own.
    const text =
      ending === "failed" || (ending === "cancelled" && !said)
        ? said
        : brokenOff(said, ending, this.getSettings().language);
    if (text) this.addMessage(run.sessionId, "assistant", text);
  }

  private recoverPendingApprovals(runIds: string[]): void {
    if (!runIds.length) return;
    const placeholders = runIds.map(() => "?").join(",");
    this.db
      .prepare(
        `UPDATE approvals SET status = 'interrupted', resolved_at = ?
         WHERE status = 'pending' AND run_id IN (${placeholders})`,
      )
      .run(new Date().toISOString(), ...runIds);
  }

  createApproval(input: {
    projectId?: string;
    sessionId: string;
    runId: string;
    tool: string;
    args: Record<string, unknown>;
    risk: string;
    agentId?: string;
    parentSessionId?: string;
    cwd?: string;
  }): ApprovalRecord {
    const row = {
      id: `approval_${crypto.randomUUID()}`,
      projectId: input.projectId ?? null,
      sessionId: input.sessionId,
      runId: input.runId,
      tool: input.tool,
      args: JSON.stringify(input.args),
      risk: input.risk,
      status: "pending",
      allowed: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    this.db
      .prepare(
        `INSERT INTO approvals
         (id,project_id,session_id,run_id,tool,args_json,risk,status,allowed,created_at,resolved_at)
         VALUES (@id,@projectId,@sessionId,@runId,@tool,@args,@risk,@status,@allowed,@createdAt,@resolvedAt)`,
      )
      .run(row);
    this.db.prepare("UPDATE approvals SET identity_json = ? WHERE id = ?").run(
      JSON.stringify({
        agentId: input.agentId,
        parentSessionId: input.parentSessionId,
        cwd: input.cwd,
      }),
      row.id,
    );
    return this.getApproval(row.id)!;
  }

  getApproval(id: string): ApprovalRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM approvals WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.toApproval(row) : undefined;
  }

  listPendingApprovals(): ApprovalRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at",
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => this.toApproval(row));
  }

  approveActiveApproval(id: string): {
    approved: boolean;
    runId?: string;
    sessionId?: string;
  } {
    return this.db.transaction(() => {
      const approval = this.db
        .prepare(
          "SELECT run_id, session_id FROM approvals WHERE id = ? AND status = 'pending'",
        )
        .get(id) as { run_id: string; session_id: string } | undefined;
      if (!approval) return { approved: false };
      const update = this.db
        .prepare(
          `UPDATE approvals SET status = 'approved', allowed = 1, resolved_at = ?
         WHERE id = ? AND status = 'pending' AND EXISTS (
           SELECT 1 FROM runs WHERE runs.id = approvals.run_id
             AND runs.session_id = approvals.session_id
             AND runs.status IN ('queued', 'running', 'waiting')
         )`,
        )
        .run(new Date().toISOString(), id);
      return update.changes === 1
        ? {
            approved: true,
            runId: approval.run_id,
            sessionId: approval.session_id,
          }
        : {
            approved: false,
            runId: approval.run_id,
            sessionId: approval.session_id,
          };
    })();
  }

  resolveApproval(id: string, allowed: boolean): boolean {
    const result = this.db
      .prepare(
        `UPDATE approvals SET status = ?, allowed = ?, resolved_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .run(
        allowed ? "approved" : "denied",
        allowed ? 1 : 0,
        new Date().toISOString(),
        id,
      );
    return result.changes > 0;
  }

  listRuns(): RunSummary[] {
    const rows = this.db
      .prepare("SELECT * FROM runs ORDER BY started_at DESC LIMIT 100")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.toRunSummary(r));
  }

  recordRunChanges(runId: string, changes: readonly RunChange[]): void {
    const insert = this.db.prepare(
      "INSERT INTO run_changes(run_id,path,status,added,removed) VALUES (?,?,?,?,?)",
    );
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM run_changes WHERE run_id = ?").run(runId);
      for (const change of changes)
        insert.run(
          runId,
          change.path,
          change.status,
          change.added,
          change.removed,
        );
      this.db
        .prepare("UPDATE runs SET changes_recorded = 1 WHERE id = ?")
        .run(runId);
    })();
  }

  listRunChanges(runId: string): RunChange[] {
    const rows = this.db
      .prepare(
        "SELECT path,status,added,removed FROM run_changes WHERE run_id = ? ORDER BY path",
      )
      .all(runId) as Array<RunChange>;
    return rows.map((row) => ({
      path: row.path,
      status: row.status,
      added: row.added,
      removed: row.removed,
    }));
  }

  /** Lookup by id; unlike listRuns() it is not limited to the newest 100 runs. */
  getRun(id: string): RunSummary | undefined {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.toRunSummary(row) : undefined;
  }

  /** The run that a message started, also one that a branch has copied with the message. */
  runOfMessage({
    createdAt,
    text,
  }: Pick<Message, "createdAt" | "text">): RunSummary | undefined {
    const row = this.db
      .prepare(
        `SELECT runs.* FROM runs JOIN messages ON messages.id = runs.user_message_id
         WHERE messages.created_at = ? AND messages.text = ?`,
      )
      .get(createdAt, text) as Record<string, unknown> | undefined;
    return row ? this.toRunSummary(row) : undefined;
  }

  /** Record how a run was launched so it can be resumed after a crash. */
  setRunConfig(runId: string, config: RunLaunchConfig): void {
    this.db
      .prepare("UPDATE runs SET config_json = ? WHERE id = ?")
      .run(JSON.stringify(config), runId);
  }

  getRunConfig(runId: string): RunLaunchConfig | undefined {
    const row = this.db
      .prepare("SELECT config_json FROM runs WHERE id = ?")
      .get(runId) as { config_json?: string | null } | undefined;
    if (!row?.config_json) return undefined;
    try {
      return JSON.parse(row.config_json) as RunLaunchConfig;
    } catch {
      return undefined;
    }
  }

  /**
   * Move an interrupted (or user-confirmed unknown) run back to queued and
   * bump its attempt counter. Returns false when the run is not resumable,
   * which also guards against two resumes racing.
   */
  reopenRun(runId: string, allowUnknown = false): boolean {
    const statuses = allowUnknown
      ? "('interrupted','unknown')"
      : "('interrupted')";
    const result = this.db
      .prepare(
        `UPDATE runs SET status = 'queued', ended_at = NULL, attempt = attempt + 1 WHERE id = ? AND status IN ${statuses}`,
      )
      .run(runId);
    if (result.changes === 0) return false;
    const row = this.db
      .prepare("SELECT session_id FROM runs WHERE id = ?")
      .get(runId) as { session_id: string };
    this.setSessionStatus(row.session_id, "running");
    return true;
  }

  /** Upsert a model-launched sub-agent record (stored as JSON). */
  saveSubagent(record: {
    id: string;
    parentSessionId: string;
    status: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO subagents(id,parent_session_id,status,data,updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.parentSessionId,
        record.status,
        JSON.stringify(record),
        new Date().toISOString(),
      );
  }

  listSubagents(filter?: { status?: string }): unknown[] {
    const rows = (
      filter?.status
        ? this.db
            .prepare("SELECT data FROM subagents WHERE status = ?")
            .all(filter.status)
        : this.db.prepare("SELECT data FROM subagents").all()
    ) as Array<{ data: string }>;
    return rows.map((row) => JSON.parse(row.data) as unknown);
  }

  saveAgentGroup(group: StoredAgentGroup): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO agent_groups(id,project_id,parent_session_id,permission_mode,depth,status,tasks_json,created_at,updated_at)
         VALUES (@id,@projectId,@parentSessionId,@permissionMode,@depth,@status,@tasksJson,@now,@now)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
      )
      .run({
        id: group.id,
        projectId: group.projectId,
        parentSessionId: group.parentSessionId ?? null,
        permissionMode: group.permissionMode,
        depth: group.depth,
        status: group.status,
        tasksJson: JSON.stringify(group.tasks),
        now,
      });
  }

  setAgentGroupStatus(groupId: string, status: StoredAgentGroup["status"]) {
    this.db
      .prepare(
        "UPDATE agent_groups SET status = ?, updated_at = ? WHERE id = ?",
      )
      .run(status, new Date().toISOString(), groupId);
  }

  saveAgentGroupTask(
    groupId: string,
    taskId: string,
    status: string,
    result?: unknown,
  ): void {
    this.db
      .prepare(
        `INSERT INTO agent_group_tasks(group_id,task_id,status,result_json) VALUES (?,?,?,?)
         ON CONFLICT(group_id,task_id) DO UPDATE SET status = excluded.status, result_json = excluded.result_json`,
      )
      .run(
        groupId,
        taskId,
        status,
        result === undefined ? null : JSON.stringify(result),
      );
  }

  listUnfinishedAgentGroups(): Array<
    StoredAgentGroup & {
      taskStates: Array<{ taskId: string; status: string; result?: unknown }>;
    }
  > {
    const groups = this.db
      .prepare(
        "SELECT * FROM agent_groups WHERE status = 'running' ORDER BY created_at",
      )
      .all() as Array<Record<string, unknown>>;
    const taskRows = this.db.prepare(
      "SELECT task_id, status, result_json FROM agent_group_tasks WHERE group_id = ?",
    );
    return groups.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      ...(row.parent_session_id
        ? { parentSessionId: String(row.parent_session_id) }
        : {}),
      permissionMode: row.permission_mode as PermissionMode,
      depth: Number(row.depth),
      status: "running" as const,
      tasks: JSON.parse(String(row.tasks_json)) as unknown[],
      taskStates: (
        taskRows.all(String(row.id)) as Array<{
          task_id: string;
          status: string;
          result_json: string | null;
        }>
      ).map((task) => ({
        taskId: task.task_id,
        status: task.status,
        ...(task.result_json ? { result: JSON.parse(task.result_json) } : {}),
      })),
    }));
  }

  /** Newest run of a session (uses idx_runs_session). */
  latestSessionRun(sessionId: string): RunSummary | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM runs WHERE session_id = ? ORDER BY started_at DESC LIMIT 1",
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? this.toRunSummary(row) : undefined;
  }

  hasActiveSessionRun(sessionId: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM runs WHERE session_id = ? AND status IN ('queued','running','waiting') LIMIT 1",
        )
        .get(sessionId) !== undefined
    );
  }

  private toRunSummary(r: Record<string, unknown>): RunSummary {
    let effectiveConfig: EffectiveExecutionConfig | undefined;
    try {
      effectiveConfig = publicEffectiveConfig(
        JSON.parse(String(r.config_json ?? "null"))?.effectiveConfig,
      );
    } catch {
      /* Legacy/corrupt metadata remains explicitly unknown. */
    }
    return {
      effectiveConfigStatus: effectiveConfig ? "known" : "unknown",
      ...(effectiveConfig ? { effectiveConfig } : {}),
      id: String(r.id),
      sessionId: String(r.session_id),
      ...(r.user_message_id
        ? { userMessageId: String(r.user_message_id) }
        : {}),
      status: r.status as RunSummary["status"],
      ...(r.provider ? { provider: String(r.provider) } : {}),
      ...(r.model ? { model: String(r.model) } : {}),
      startedAt: String(r.started_at),
      ...(r.ended_at ? { endedAt: String(r.ended_at) } : {}),
      ...(r.tokens !== null ? { tokens: Number(r.tokens) } : {}),
      ...(r.duration_ms !== null ? { durationMs: Number(r.duration_ms) } : {}),
      ...(r.changes_recorded
        ? { changes: this.listRunChanges(String(r.id)) }
        : {}),
    };
  }

  private executionGoalActions(goal: Goal): string[] {
    const actions = goalActions(goal);
    if (
      [
        "draft",
        "paused",
        "blocked",
        "budget_exceeded",
        "active",
        "awaiting_approval",
      ].includes(goal.status)
    )
      actions.push("configure_budget");
    if (goal.status === "budget_exceeded") {
      const ledger = readBudget(this, goal.id);
      const runs = this.listGoalRuns(goal.id);
      const hasLedger = this.getDocument("goal-budget", goal.id) !== undefined;
      const tokens = hasLedger
        ? ledger.chargedTokens + ledger.reservedTokens
        : runs.reduce((sum, run) => sum + run.tokens, 0);
      const activeMs = hasLedger
        ? ledger.activeMs
        : runs.reduce((sum, run) => sum + run.durationMs, 0);
      if (
        tokens < goal.budget.tokens &&
        activeMs < goal.budget.timeMs &&
        Math.max(
          goal.continuationCount,
          runs.filter((run) => run.status !== "active").length,
        ) < goal.budget.steps
      )
        actions.push("resume");
    }
    return actions;
  }

  createGoal(
    projectId: string,
    objective: string,
    acceptanceCriteria: string[] = [],
    options: { budget?: unknown; parentGoalId?: string } = {},
  ): Goal {
    return this.db
      .transaction(() => {
        const parent = options.parentGoalId
          ? this.listGoals().find((goal) => goal.id === options.parentGoalId)
          : undefined;
        if (
          options.parentGoalId &&
          (!parent ||
            parent.projectId !== projectId ||
            ["completed", "cancelled", "failed"].includes(parent.status))
        )
          throw new Error("Invalid parent Goal budget constraint");
        const defaults = parent?.budget ?? {
          steps: 20,
          tokens: 100000,
          timeMs: 3600000,
          concurrency: 2,
        };
        const budget = validateBudget(
          options.budget === undefined ? {} : options.budget,
          defaults,
          parent?.budget,
        );
        const goal: Goal = {
          id: `goal_${crypto.randomUUID()}`,
          projectId,
          objective,
          acceptanceCriteria,
          status: "draft",
          budget,
          progress: "",
          evidence: [],
          blockers: [],
          continuationCount: 0,
          updatedAt: new Date().toISOString(),
        };
        this.db
          .prepare(
            "INSERT INTO goals(id,project_id,objective,acceptance_json,status,budget_json,progress,evidence_json,blockers_json,continuation_count,updated_at) VALUES (@id,@projectId,@objective,@acceptance,@status,@budget,@progress,@evidence,@blockers,@continuation,@updatedAt)",
          )
          .run({
            id: goal.id,
            projectId,
            objective,
            acceptance: JSON.stringify(acceptanceCriteria),
            status: goal.status,
            budget: JSON.stringify(goal.budget),
            progress: "",
            evidence: "[]",
            blockers: "[]",
            continuation: 0,
            updatedAt: goal.updatedAt,
          });
        if (parent)
          this.saveDocument("goal-budget-parent", goal.id, {
            parentGoalId: parent.id,
          });
        this.emit({
          type: "goal.created",
          projectId,
          payload: { goalId: goal.id, objective },
        });
        return goal;
      })
      .immediate();
  }

  listGoals(): Goal[] {
    const rows = this.db
      .prepare("SELECT * FROM goals ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows
      .map((r) => ({
        id: String(r.id),
        projectId: String(r.project_id),
        objective: String(r.objective),
        acceptanceCriteria: JSON.parse(String(r.acceptance_json)) as string[],
        status: r.status as Goal["status"],
        budget: JSON.parse(String(r.budget_json)) as Goal["budget"],
        progress: String(r.progress),
        evidence: JSON.parse(String(r.evidence_json)) as string[],
        blockers: JSON.parse(String(r.blockers_json)) as string[],
        continuationCount: Number(r.continuation_count),
        updatedAt: String(r.updated_at),
      }))
      .map((goal) => {
        const enriched = { ...goal, quality: readGoalQuality(this, goal) };
        return {
          ...enriched,
          allowedActions: this.executionGoalActions(enriched),
        };
      });
  }

  /** For a goal that no run has worked on. */
  deleteGoal(id: string): void {
    this.db.prepare("DELETE FROM goals WHERE id = ?").run(id);
  }

  updateGoal(
    id: string,
    patch: Partial<
      Pick<
        Goal,
        "status" | "progress" | "evidence" | "blockers" | "continuationCount"
      >
    > & { budget?: unknown },
  ): Goal {
    return this.db
      .transaction(() => {
        const current = this.listGoals().find((g) => g.id === id);
        if (!current) throw new Error("Goal not found");
        let budget = current.budget;
        if (patch.budget !== undefined) {
          if (
            ![
              "draft",
              "paused",
              "blocked",
              "budget_exceeded",
              "active",
              "awaiting_approval",
            ].includes(current.status)
          )
            throw new Error(
              "BUDGET_UPDATE_STATE: terminal Goal budgets are immutable",
            );
          const parentLink = this.getDocument<{ parentGoalId: string }>(
            "goal-budget-parent",
            id,
          );
          const parent = parentLink
            ? this.listGoals().find(
                (goal) => goal.id === parentLink.parentGoalId,
              )
            : undefined;
          if (parentLink && !parent)
            throw new Error("Parent Goal constraint is unavailable");
          budget = validateBudget(patch.budget, current.budget, parent?.budget);
          const runs = this.listGoalRuns(id);
          const ledger = readBudget(this, id);
          const active = this.listActiveRuns().filter(
            (run) => sessionGoalId(this, run.sessionId) === id,
          ).length;
          const floor = {
            tokens: Math.max(
              runs.reduce((sum, run) => sum + run.tokens, 0),
              ledger.chargedTokens + ledger.reservedTokens,
            ),
            timeMs: this.getDocument("goal-budget", id)
              ? ledger.activeMs
              : runs.reduce((sum, run) => sum + run.durationMs, 0),
            steps: Math.max(current.continuationCount, runs.length),
            concurrency: Math.max(
              active,
              runs.filter((run) => run.status === "active").length,
              ledger.calls.filter((call) => call.status === "reserved").length,
            ),
          };
          for (const key of Object.keys(budget) as (keyof Goal["budget"])[]) {
            if (budget[key] < floor[key])
              throw new Error(
                "BUDGET_BELOW_COMMITTED: " +
                  key +
                  " requires >= " +
                  floor[key] +
                  " (consumed plus reserved)",
              );
            if (
              ["active", "awaiting_approval"].includes(current.status) &&
              budget[key] < current.budget[key]
            )
              throw new Error(
                "BUDGET_UPDATE_STATE: pause the Goal before decreasing " + key,
              );
          }
          const children = this.db
            .prepare(
              "SELECT id FROM runtime_documents WHERE namespace = 'goal-budget-parent' AND json_extract(data, '$.parentGoalId') = ?",
            )
            .all(id) as { id: string }[];
          for (const link of children) {
            const goal = this.listGoals().find((item) => item.id === link.id);
            if (
              goal &&
              !["completed", "cancelled", "failed"].includes(goal.status)
            )
              validateBudget({}, goal.budget, budget);
          }
        }
        const next = {
          ...current,
          ...patch,
          budget,
          updatedAt: new Date().toISOString(),
        };
        this.db
          .prepare(
            "UPDATE goals SET status=@status,budget_json=@budget,progress=@progress,evidence_json=@evidence,blockers_json=@blockers,continuation_count=@continuation,updated_at=@updatedAt WHERE id=@id",
          )
          .run({
            id,
            status: next.status,
            budget: JSON.stringify(next.budget),
            progress: next.progress,
            evidence: JSON.stringify(next.evidence),
            blockers: JSON.stringify(next.blockers),
            continuation: next.continuationCount,
            updatedAt: next.updatedAt,
          });
        this.emit({
          type: "goal.updated",
          projectId: current.projectId,
          payload: { goalId: id, status: next.status, progress: next.progress },
        });
        return {
          ...next,
          quality: readGoalQuality(this, next),
          allowedActions: this.executionGoalActions(next),
        };
      })
      .immediate();
  }

  goalsWithActiveRuns(): string[] {
    return this.db
      .prepare("SELECT DISTINCT goal_id FROM goal_runs WHERE status = 'active'")
      .pluck()
      .all() as string[];
  }

  attachGoalRun(goalId: string, runId: string): GoalRunSummary {
    const goal = this.listGoals().find((candidate) => candidate.id === goalId);
    if (!goal) throw new Error("Goal not found");
    const startedAt = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO goal_runs(run_id,goal_id,status,tokens,duration_ms,progress,evidence_json,started_at,ended_at) VALUES (?,?,?,?,?,?,?,?,NULL)",
      )
      .run(runId, goalId, "active", 0, 0, "", "[]", startedAt);
    return this.getGoalRun(runId)!;
  }

  getGoalRun(runId: string): GoalRunSummary | undefined {
    const row = this.db
      .prepare("SELECT * FROM goal_runs WHERE run_id = ?")
      .get(runId) as Record<string, unknown> | undefined;
    return row ? this.toGoalRun(row) : undefined;
  }

  listGoalRuns(goalId: string): GoalRunSummary[] {
    const rows = this.db
      .prepare("SELECT * FROM goal_runs WHERE goal_id = ? ORDER BY started_at")
      .all(goalId) as Array<Record<string, unknown>>;
    return rows.map((row) => this.toGoalRun(row));
  }

  updateGoalRun(
    runId: string,
    patch: Partial<
      Pick<
        GoalRunSummary,
        "status" | "tokens" | "durationMs" | "progress" | "evidence"
      >
    >,
  ): GoalRunSummary {
    const current = this.getGoalRun(runId);
    if (!current) throw new Error("Goal run not found");
    const next = {
      ...current,
      ...patch,
      ...(patch.status && patch.status !== "active"
        ? { endedAt: current.endedAt ?? new Date().toISOString() }
        : {}),
    };
    this.db
      .prepare(
        "UPDATE goal_runs SET status=@status,tokens=@tokens,duration_ms=@durationMs,progress=@progress,evidence_json=@evidence,ended_at=@endedAt WHERE run_id=@runId",
      )
      .run({
        runId,
        status: next.status,
        tokens: next.tokens,
        durationMs: next.durationMs,
        progress: next.progress,
        evidence: JSON.stringify(next.evidence),
        endedAt: next.endedAt ?? null,
      });
    return this.getGoalRun(runId)!;
  }

  listSkills(): SkillSummary[] {
    const rows = this.db
      .prepare("SELECT * FROM skills ORDER BY name")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      scope: r.scope as SkillSummary["scope"],
      path: String(r.path),
      enabled: Boolean(r.enabled),
      source: String(r.source),
    }));
  }

  upsertSkill(skill: SkillSummary): void {
    this.db
      .prepare(
        "INSERT INTO skills(id,name,description,scope,path,enabled,source) VALUES (@id,@name,@description,@scope,@path,@enabled,@source) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,scope=excluded.scope,path=excluded.path,enabled=excluded.enabled,source=excluded.source",
      )
      .run({ ...skill, enabled: skill.enabled ? 1 : 0 });
  }

  toggleSkill(id: string, enabled: boolean): void {
    this.db
      .prepare("UPDATE skills SET enabled = ? WHERE id = ?")
      .run(enabled ? 1 : 0, id);
  }

  listMcpServers(): McpServerSummary[] {
    const rows = this.db
      .prepare("SELECT * FROM mcp_servers ORDER BY name")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      transport: r.transport as McpServerSummary["transport"],
      enabled: Boolean(r.enabled),
      connected: Boolean(r.connected),
      tools: Number(r.tools),
      resources: Number(r.resources),
      prompts: Number(r.prompts),
    }));
  }

  upsertMcpServer(server: McpServerSummary): void {
    this.db
      .prepare(
        "INSERT INTO mcp_servers(id,name,transport,config_json,enabled,connected,tools,resources,prompts) VALUES (@id,@name,@transport,'{}',@enabled,@connected,@tools,@resources,@prompts) ON CONFLICT(id) DO UPDATE SET name=excluded.name,transport=excluded.transport,enabled=excluded.enabled,connected=excluded.connected,tools=excluded.tools,resources=excluded.resources,prompts=excluded.prompts",
      )
      .run({
        ...server,
        enabled: server.enabled ? 1 : 0,
        connected: server.connected ? 1 : 0,
      });
  }

  setMcpConnection(id: string, connected: boolean): void {
    this.db
      .prepare("UPDATE mcp_servers SET connected = ? WHERE id = ?")
      .run(connected ? 1 : 0, id);
  }

  recordWorktree(
    projectId: string,
    input: { path: string; branch?: string; baseRevision?: string },
  ): {
    id: string;
    projectId: string;
    path: string;
    branch?: string;
    baseRevision?: string;
    status: string;
    createdAt: string;
  } {
    const row = {
      id: `wt_${crypto.randomUUID()}`,
      projectId,
      path: input.path,
      branch: input.branch ?? null,
      baseRevision: input.baseRevision ?? null,
      status: "active",
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO worktrees(id,project_id,path,branch,base_revision,status,created_at) VALUES (@id,@projectId,@path,@branch,@baseRevision,@status,@createdAt)",
      )
      .run(row);
    return {
      id: row.id,
      projectId,
      path: row.path,
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.baseRevision ? { baseRevision: input.baseRevision } : {}),
      status: row.status,
      createdAt: row.createdAt,
    };
  }

  listWorktrees(projectId?: string): Array<{
    id: string;
    projectId: string;
    path: string;
    branch?: string;
    baseRevision?: string;
    status: string;
    createdAt: string;
  }> {
    const rows = (
      projectId
        ? this.db
            .prepare(
              "SELECT * FROM worktrees WHERE project_id = ? ORDER BY created_at DESC",
            )
            .all(projectId)
        : this.db
            .prepare("SELECT * FROM worktrees ORDER BY created_at DESC")
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      path: String(row.path),
      ...(row.branch ? { branch: String(row.branch) } : {}),
      ...(row.base_revision ? { baseRevision: String(row.base_revision) } : {}),
      status: String(row.status),
      createdAt: String(row.created_at),
    }));
  }

  setWorktreeStatus(id: string, status: string): void {
    this.db
      .prepare("UPDATE worktrees SET status = ? WHERE id = ?")
      .run(status, id);
  }

  recordAttachment(input: {
    projectId?: string;
    sessionId?: string;
    name: string;
    mimeType?: string;
    path: string;
    contentHash: string;
    sizeBytes: number;
  }): {
    id: string;
    projectId?: string;
    sessionId?: string;
    name: string;
    mimeType?: string;
    path: string;
    contentHash: string;
    sizeBytes: number;
    createdAt: string;
  } {
    const row = {
      id: `att_${crypto.randomUUID()}`,
      projectId: input.projectId ?? null,
      sessionId: input.sessionId ?? null,
      name: input.name,
      mimeType: input.mimeType ?? null,
      path: input.path,
      contentHash: input.contentHash,
      sizeBytes: input.sizeBytes,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        "INSERT INTO attachments(id,project_id,session_id,name,mime_type,path,content_hash,size_bytes,created_at) VALUES (@id,@projectId,@sessionId,@name,@mimeType,@path,@contentHash,@sizeBytes,@createdAt)",
      )
      .run(row);
    return {
      id: row.id,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      name: row.name,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      path: row.path,
      contentHash: row.contentHash,
      sizeBytes: row.sizeBytes,
      createdAt: row.createdAt,
    };
  }

  listAttachments(
    projectId?: string,
    sessionId?: string,
  ): Array<{
    id: string;
    projectId?: string;
    sessionId?: string;
    name: string;
    mimeType?: string;
    path: string;
    contentHash: string;
    sizeBytes: number;
    createdAt: string;
  }> {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              "SELECT * FROM attachments WHERE session_id = ? ORDER BY created_at DESC",
            )
            .all(sessionId)
        : projectId
          ? this.db
              .prepare(
                "SELECT * FROM attachments WHERE project_id = ? ORDER BY created_at DESC",
              )
              .all(projectId)
          : this.db
              .prepare("SELECT * FROM attachments ORDER BY created_at DESC")
              .all()
    ) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      ...(row.project_id ? { projectId: String(row.project_id) } : {}),
      ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
      name: String(row.name),
      ...(row.mime_type ? { mimeType: String(row.mime_type) } : {}),
      path: String(row.path),
      contentHash: String(row.content_hash),
      sizeBytes: Number(row.size_bytes),
      createdAt: String(row.created_at),
    }));
  }

  getAttachment(
    id: string,
  ): ReturnType<RuntimeStore["listAttachments"]>[number] | undefined {
    const row = this.db
      .prepare("SELECT * FROM attachments WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      ...(row.project_id ? { projectId: String(row.project_id) } : {}),
      ...(row.session_id ? { sessionId: String(row.session_id) } : {}),
      name: String(row.name),
      ...(row.mime_type ? { mimeType: String(row.mime_type) } : {}),
      path: String(row.path),
      contentHash: String(row.content_hash),
      sizeBytes: Number(row.size_bytes),
      createdAt: String(row.created_at),
    };
  }

  upsertPlugin(plugin: {
    id: string;
    name: string;
    version: string;
    path: string;
    enabled: boolean;
    manifest: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        "INSERT INTO plugins(id,name,version,path,enabled,manifest_json,installed_at) VALUES (@id,@name,@version,@path,@enabled,@manifest,@installedAt) ON CONFLICT(id) DO UPDATE SET name=excluded.name,version=excluded.version,path=excluded.path,enabled=excluded.enabled,manifest_json=excluded.manifest_json",
      )
      .run({
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        path: plugin.path,
        enabled: plugin.enabled ? 1 : 0,
        manifest: JSON.stringify(plugin.manifest),
        installedAt: new Date().toISOString(),
      });
  }

  listPlugins(): Array<{
    id: string;
    name: string;
    version: string;
    path: string;
    enabled: boolean;
    manifest: Record<string, unknown>;
  }> {
    const rows = this.db
      .prepare("SELECT * FROM plugins ORDER BY name")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      version: String(row.version),
      path: String(row.path),
      enabled: Boolean(row.enabled),
      manifest: JSON.parse(String(row.manifest_json)) as Record<
        string,
        unknown
      >,
    }));
  }

  setPluginEnabled(id: string, enabled: boolean): void {
    this.db
      .prepare("UPDATE plugins SET enabled = ? WHERE id = ?")
      .run(enabled ? 1 : 0, id);
  }

  createSchedule(input: {
    projectId: string;
    name: string;
    intervalMs?: number;
    expression?: string;
    timezone?: string;
    template: string;
    executionConfig?: EffectiveExecutionConfig;
    missedPolicy?: "skip" | "catch-up-once" | "once";
    enabled?: boolean;
  }): {
    id: string;
    projectId: string;
    name: string;
    intervalMs: number;
    expression: string;
    timezone: string;
    template: string;
    enabled: boolean;
    nextRunAt: string;
    missedPolicy: string;
  } {
    if (
      !this.db
        .prepare("SELECT 1 FROM projects WHERE id = ?")
        .get(input.projectId)
    )
      throw new Error("Project not found");
    const id = `sched_${crypto.randomUUID()}`;
    const expression =
      input.expression?.trim() ||
      `every ${Math.max(1_000, input.intervalMs ?? 60_000)}ms`;
    const schedule = parseSchedule(expression);
    const timezone =
      input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const next = computeNextOccurrence(schedule, new Date(), timezone);
    const intervalMs = schedule.kind === "interval" ? schedule.intervalMs : 0;
    this.db
      .prepare(
        "INSERT INTO schedules(id,project_id,name,rrule,timezone,enabled,next_run_at,missed_policy,template_json) VALUES (@id,@projectId,@name,@rrule,@timezone,@enabled,@next,@missed,@template)",
      )
      .run({
        id,
        projectId: input.projectId,
        name: input.name,
        rrule: expression,
        timezone,
        enabled: input.enabled === false ? 0 : 1,
        next: next.toISOString(),
        missed: input.missedPolicy ?? "skip",
        template: JSON.stringify({
          prompt: input.template,
          executionConfig:
            input.executionConfig ??
            resolveExecutionConfig(this, input.projectId, { limits: {} }),
        }),
      });
    return {
      id,
      projectId: input.projectId,
      name: input.name,
      intervalMs,
      expression,
      timezone,
      template: input.template,
      enabled: input.enabled !== false,
      nextRunAt: next.toISOString(),
      missedPolicy: input.missedPolicy ?? "skip",
    };
  }

  listSchedules(): Array<{
    id: string;
    projectId: string;
    name: string;
    intervalMs: number;
    expression: string;
    timezone: string;
    template: string;
    enabled: boolean;
    nextRunAt?: string;
    missedPolicy: string;
    executionConfig?: EffectiveExecutionConfig;
    configurationStatus: "ready" | "needs_configuration";
    lastFailure?: ScheduleSummary["lastFailure"];
  }> {
    const rows = this.db
      .prepare("SELECT * FROM schedules ORDER BY name")
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      projectId: String(row.project_id),
      name: String(row.name),
      intervalMs: scheduleInterval(String(row.rrule)),
      expression: normalizeScheduleExpression(String(row.rrule)),
      timezone: String(row.timezone || "UTC"),
      template: JSON.parse(String(row.template_json)).prompt as string,
      enabled:
        Boolean(row.enabled) &&
        Boolean(JSON.parse(String(row.template_json)).executionConfig),
      executionConfig: JSON.parse(String(row.template_json)).executionConfig as
        | EffectiveExecutionConfig
        | undefined,
      configurationStatus: JSON.parse(String(row.template_json)).executionConfig
        ? ("ready" as const)
        : ("needs_configuration" as const),
      ...(row.next_run_at ? { nextRunAt: String(row.next_run_at) } : {}),
      missedPolicy: String(row.missed_policy),
      ...(row.last_failure_json
        ? { lastFailure: JSON.parse(String(row.last_failure_json)) }
        : {}),
    }));
  }

  dueSchedules(now = new Date()): Array<{
    id: string;
    projectId: string;
    intervalMs: number;
    expression: string;
    timezone: string;
    template: string;
    nextRunAt: string;
    missedPolicy: string;
    executionConfig?: EffectiveExecutionConfig;
    configurationStatus: "ready" | "needs_configuration";
  }> {
    return this.listSchedules()
      .filter(
        (schedule) =>
          schedule.enabled &&
          schedule.nextRunAt &&
          Date.parse(schedule.nextRunAt) <= now.getTime(),
      )
      .map((schedule) => ({
        id: schedule.id,
        projectId: schedule.projectId,
        intervalMs: schedule.intervalMs,
        expression: schedule.expression,
        timezone: schedule.timezone,
        template: schedule.template,
        nextRunAt: schedule.nextRunAt!,
        missedPolicy: schedule.missedPolicy,
        executionConfig: schedule.executionConfig,
        configurationStatus: schedule.configurationStatus,
      }));
  }

  /** Takes the run of a planned time; false if another has it, or if the time is long past. */
  claimScheduleRun(
    id: string,
    expectedNextRunAt: string,
    now = new Date(),
    isByHand = false,
  ): boolean {
    const next = this.db
      .prepare(
        "SELECT next_run_at, rrule, timezone, missed_policy FROM schedules WHERE id = ? AND enabled = 1",
      )
      .get(id) as
      | {
          next_run_at?: string;
          rrule?: string;
          timezone?: string;
          missed_policy?: string;
        }
      | undefined;
    if (!next || next.next_run_at !== expectedNextRunAt) return false;
    const expectedTime = Date.parse(expectedNextRunAt);
    if (!Number.isFinite(expectedTime)) return false;
    const expression = normalizeScheduleExpression(next.rrule ?? "every 60s");
    const schedule = parseSchedule(expression);
    // After a pause there is one next run, not one for each time that has passed meanwhile.
    const nextOccurrence = computeNextOccurrence(
      schedule,
      new Date(Math.max(expectedTime, now.getTime())),
      next.timezone ?? "UTC",
    );
    const missedPolicy = next.missed_policy ?? "skip";
    // The scheduler looks every 15 s, so it always comes a little late.
    const shouldSkip =
      !isByHand &&
      now.getTime() - expectedTime > 60_000 &&
      missedPolicy === "skip";
    const result = this.db
      .prepare(
        "UPDATE schedules SET next_run_at = ?, last_run_key = ? WHERE id = ? AND next_run_at = ?",
      )
      .run(
        nextOccurrence.toISOString(),
        `${id}:${shouldSkip ? "skipped:" : ""}${expectedNextRunAt}`,
        id,
        expectedNextRunAt,
      );
    // The compare-and-swap predicate above is the single-run lease. A second
    // Host that observed the same due row must report that it lost the claim.
    if (result.changes > 0 && shouldSkip)
      this.setScheduleFailure(id, `SCHEDULE_MISSED ${expectedNextRunAt}`);
    return result.changes > 0 && !shouldSkip;
  }

  updateSchedule(
    id: string,
    patch: {
      name?: string;
      expression?: string;
      timezone?: string;
      template?: string;
      executionConfig?: EffectiveExecutionConfig;
      missedPolicy?: "skip" | "catch-up-once" | "once";
      enabled?: boolean;
    },
  ): ReturnType<RuntimeStore["listSchedules"]>[number] {
    const current = this.listSchedules().find((schedule) => schedule.id === id);
    if (!current) throw new Error("Schedule not found");
    const expression = patch.expression?.trim() || current.expression;
    const timezone = patch.timezone || current.timezone;
    const parsed = parseSchedule(expression);
    // While a task was switched off, no time of it was missed.
    const nextRunAt =
      patch.expression || patch.timezone || (patch.enabled && !current.enabled)
        ? computeNextOccurrence(parsed, new Date(), timezone).toISOString()
        : current.nextRunAt;
    this.db
      .prepare(
        "UPDATE schedules SET name=?,rrule=?,timezone=?,enabled=?,next_run_at=?,missed_policy=?,template_json=? WHERE id=?",
      )
      .run(
        patch.name ?? current.name,
        expression,
        timezone,
        patch.enabled === undefined
          ? current.enabled
            ? 1
            : 0
          : patch.enabled
            ? 1
            : 0,
        nextRunAt ?? null,
        patch.missedPolicy ?? current.missedPolicy,
        JSON.stringify({
          prompt: patch.template ?? current.template,
          executionConfig: patch.executionConfig ?? current.executionConfig,
        }),
        id,
      );
    // Who switches a task on has read why it was off.
    if (patch.enabled && !current.enabled)
      this.setScheduleFailure(id, undefined);
    return this.listSchedules().find((schedule) => schedule.id === id)!;
  }

  setScheduleEnabled(
    id: string,
    enabled: boolean,
  ): ReturnType<RuntimeStore["listSchedules"]>[number] {
    return this.updateSchedule(id, { enabled });
  }

  /**
   * Switches the tasks off that a version made which never ran one at its time, but recorded each
   * as enabled, also those that the window called disabled: none may start by surprise now.
   */
  private switchOffTasksOfBefore(): void {
    if (this.getDocument("migration", "tasks-run-at-their-time")) return;
    this.db
      .prepare(
        "UPDATE schedules SET enabled = 0, last_failure_json = ? WHERE enabled = 1",
      )
      .run(
        JSON.stringify({
          at: new Date().toISOString(),
          error: "SCHEDULE_SWITCHED_OFF_BY_UPDATE",
        }),
      );
    this.saveDocument("migration", "tasks-run-at-their-time", true);
  }

  /** Keeps why a run of the schedule did not start, until one does. */
  setScheduleFailure(id: string, error: string | undefined): void {
    this.db
      .prepare("UPDATE schedules SET last_failure_json = ? WHERE id = ?")
      .run(
        error === undefined
          ? null
          : JSON.stringify({ at: new Date().toISOString(), error }),
        id,
      );
  }

  deleteSchedule(id: string): boolean {
    return (
      this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes > 0
    );
  }

  emit(input: {
    type: string;
    projectId?: string;
    sessionId?: string;
    runId?: string;
    agentId?: string;
    payload: Record<string, unknown>;
  }): RunEvent {
    let payloadJson: string;
    let payload: Record<string, unknown>;
    try {
      payloadJson = stringifyBounded(
        input.payload,
        MAX_DURABLE_EVENT_PAYLOAD_BYTES,
      );
      const parsed: unknown = JSON.parse(payloadJson);
      if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed)
      )
        throw new Error("Event payload must serialize to an object");
      payload = parsed as Record<string, unknown>;
    } catch (error) {
      payload =
        error instanceof McpResponseLimitError
          ? withoutLongTexts(
              input.payload,
              "Event payload exceeded the 4 MiB limit",
            )
          : {
              truncated: true,
              reason: "Event payload was not serializable or not an object",
            };
      payloadJson = JSON.stringify(payload);
    }
    const boundedInput = { ...input, payload };
    // Allocate the sequence and insert in one immediate transaction so two
    // writers on the same database can never read the same MAX(sequence).
    return this.db
      .transaction(() => this.insertEvent(boundedInput, payloadJson))
      .immediate();
  }

  private insertEvent(
    input: {
      type: string;
      projectId?: string;
      sessionId?: string;
      runId?: string;
      agentId?: string;
      payload: Record<string, unknown>;
    },
    payloadJson: string,
  ): RunEvent {
    const sequenceRow = this.db
      .prepare("SELECT COALESCE(MAX(sequence),0)+1 AS sequence FROM app_events")
      .get() as { sequence: number };
    const event: RunEvent = {
      eventId: `evt_${crypto.randomUUID()}`,
      sequence: sequenceRow.sequence,
      timestamp: new Date().toISOString(),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      type: input.type,
      schemaVersion: 1,
      payload: input.payload,
    };
    this.db
      .prepare(
        "INSERT INTO app_events(event_id,sequence,timestamp,project_id,session_id,run_id,agent_id,type,schema_version,payload_json) VALUES (@eventId,@sequence,@timestamp,@projectId,@sessionId,@runId,@agentId,@type,@schemaVersion,@payload)",
      )
      .run({
        ...event,
        projectId: event.projectId ?? null,
        sessionId: event.sessionId ?? null,
        runId: event.runId ?? null,
        agentId: event.agentId ?? null,
        payload: payloadJson,
      });
    if (event.runId)
      this.db
        .prepare(
          "INSERT INTO run_event_integrity(run_id,event_count,last_sequence) VALUES (?,1,?) ON CONFLICT(run_id) DO UPDATE SET event_count=event_count+1,last_sequence=excluded.last_sequence",
        )
        .run(event.runId, event.sequence);
    return event;
  }

  listEvents(afterSequence = 0, limit = 500): RunEvent[] {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0)
      throw new RangeError("Event cursor must be a non-negative safe integer");
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RangeError("Event limit must be a non-negative safe integer");
    const rows = this.db
      .prepare(
        "SELECT * FROM app_events WHERE sequence > ? ORDER BY sequence LIMIT ?",
      )
      .all(afterSequence, limit) as StoredEvent[];
    return rows.map((r) => ({
      eventId: r.event_id,
      sequence: r.sequence,
      timestamp: r.timestamp,
      ...(r.project_id ? { projectId: r.project_id } : {}),
      ...(r.session_id ? { sessionId: r.session_id } : {}),
      ...(r.run_id ? { runId: r.run_id } : {}),
      ...(r.agent_id ? { agentId: r.agent_id } : {}),
      type: r.type,
      schemaVersion: 1,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    }));
  }

  runtimeStats(projectId?: string): RuntimeStats {
    const scope = projectId ? " WHERE s.project_id = ?" : "";
    const bind = projectId ? [projectId] : [];
    const runs = this.db
      .prepare(
        `SELECT r.status, COALESCE(r.tokens,0) AS tokens, COALESCE(r.duration_ms,0) AS duration_ms
         FROM runs r JOIN sessions s ON s.id = r.session_id${scope}`,
      )
      .all(...bind) as Array<{
      status: string;
      tokens: number;
      duration_ms: number;
    }>;
    const eventScope = projectId ? "project_id = ? AND " : "";
    const toolEvents = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM app_events WHERE ${eventScope}type LIKE 'tool.%'`,
      )
      .get(...bind) as { count: number };
    const approvals = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM approvals${projectId ? " WHERE project_id = ?" : ""}`,
      )
      .get(...bind) as { count: number };
    return {
      runs: runs.length,
      succeeded: runs.filter((run) => run.status === "succeeded").length,
      failed: runs.filter((run) => run.status === "failed").length,
      interrupted: runs.filter((run) => run.status === "interrupted").length,
      cancelled: runs.filter((run) => run.status === "cancelled").length,
      tokens: runs.reduce((total, run) => total + Number(run.tokens || 0), 0),
      durationMs: runs.reduce(
        (total, run) => total + Number(run.duration_ms || 0),
        0,
      ),
      toolEvents: Number(toolEvents.count),
      approvals: Number(approvals.count),
    };
  }

  private snapshotEvents(after: number, limit: number): RunEvent[] {
    const result: RunEvent[] = [];
    let bytes = 8192;
    for (const row of this.db
      .prepare(
        "SELECT * FROM app_events WHERE sequence > ? ORDER BY sequence LIMIT ?",
      )
      .iterate(after, limit) as Iterable<StoredEvent>) {
      const event: RunEvent = {
        eventId: row.event_id,
        sequence: row.sequence,
        timestamp: row.timestamp,
        projectId: row.project_id ?? undefined,
        sessionId: row.session_id ?? undefined,
        runId: row.run_id ?? undefined,
        agentId: row.agent_id ?? undefined,
        type: row.type,
        schemaVersion: 1,
        payload: JSON.parse(row.payload_json),
      };
      const size = Buffer.byteLength(JSON.stringify(event)) + 1;
      if (bytes + size > HISTORY_PAGE_BYTES) break;
      result.push(event);
      bytes += size;
    }
    return result;
  }

  /** Safe direct-call defaults match the 500-event Host snapshot contract. */
  snapshot(
    host: AppSnapshot["host"],
    afterSequence?: number,
    eventLimit = 500,
    includeHistory = true,
  ): AppSnapshot {
    const boundedEventLimit = Number.isSafeInteger(eventLimit)
      ? Math.min(1000, Math.max(1, eventLimit))
      : 500;
    if (
      afterSequence !== undefined &&
      (!Number.isSafeInteger(afterSequence) || afterSequence < 0)
    )
      throw new Error("Invalid snapshot event sequence");
    return this.db.transaction(() => {
      const sequence = (
        this.db
          .prepare(
            "SELECT COALESCE(MAX(sequence),0) AS sequence FROM app_events",
          )
          .get() as { sequence: number }
      ).sequence;
      const events = this.snapshotEvents(
        afterSequence === undefined
          ? Math.max(0, Number(sequence) - 200)
          : afterSequence,
        boundedEventLimit,
      );
      const snapshot: AppSnapshot = {
        host,
        schemaVersion: 2 as const,
        snapshotSequence: sequence,
        pendingApprovals: this.listPendingApprovals(),
        activeRuns: this.listActiveRuns(),
        replayGap:
          afterSequence !== undefined &&
          (afterSequence > sequence ||
            sequence - afterSequence > boundedEventLimit),
        projects: this.listProjects(),
        sessions: this.listSessions(),
        messages: this.snapshotHistory(includeHistory),
        historyDelivery: {
          mode: "paged" as const,
          complete: false,
          byteLimit: HISTORY_PAGE_BYTES,
        },
        providers: this.listProviders(),
        runs: this.listRuns(),
        queuedMessages: this.listQueuedMessages(),
        // A budget of a planned task is no goal of the user, unless it has stopped the task.
        goals: this.listGoals().filter(
          (goal) =>
            goal.status === "budget_exceeded" || !isExecutionBudget(goal),
        ),
        schedules: this.listSchedules(),
        memories: [],
        skills: this.listSkills(),
        mcpServers: this.listMcpServers(),
        plugins: this.listPlugins(),
        events,
        settings: this.getSettings(),
      };
      if ((events.at(-1)?.sequence ?? afterSequence ?? 0) < sequence)
        snapshot.replayGap = true;
      if (Buffer.byteLength(JSON.stringify(snapshot)) > 3 * 1024 * 1024) {
        snapshot.events = [];
        snapshot.messages = [];
        snapshot.replayGap = true;
      }
      if (Buffer.byteLength(JSON.stringify(snapshot)) > 3 * 1024 * 1024)
        throw new Error(
          "SNAPSHOT_METADATA_TOO_LARGE: authoritative collections require narrower queries",
        );
      return snapshot;
    })();
  }

  private toProject(row: Record<string, unknown>): Project {
    return {
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      permissionMode: row.permission_mode as PermissionMode,
    };
  }

  private toApproval(row: Record<string, unknown>): ApprovalRecord {
    const identity = row.identity_json
      ? (JSON.parse(String(row.identity_json)) as {
          agentId?: string;
          parentSessionId?: string;
          cwd?: string;
        })
      : {};
    const projectId = row.project_id ? String(row.project_id) : undefined;
    const resolvedAt = row.resolved_at ? String(row.resolved_at) : undefined;
    const allowed =
      row.allowed === null || row.allowed === undefined
        ? undefined
        : Boolean(row.allowed);
    return {
      id: String(row.id),
      revision: row.status === "pending" ? 1 : 2,
      scope: "once",
      ...identity,
      ...(projectId ? { projectId } : {}),
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      tool: String(row.tool),
      args: JSON.parse(String(row.args_json)) as Record<string, unknown>,
      risk: String(row.risk),
      status: row.status as ApprovalRecord["status"],
      ...(allowed === undefined ? {} : { allowed }),
      createdAt: String(row.created_at),
      ...(resolvedAt ? { resolvedAt } : {}),
    };
  }

  private toGoalRun(row: Record<string, unknown>): GoalRunSummary {
    const endedAt = row.ended_at ? String(row.ended_at) : undefined;
    return {
      goalId: String(row.goal_id),
      runId: String(row.run_id),
      status: row.status as GoalRunSummary["status"],
      tokens: Number(row.tokens),
      durationMs: Number(row.duration_ms),
      progress: String(row.progress),
      evidence: JSON.parse(String(row.evidence_json)) as string[],
      startedAt: String(row.started_at),
      ...(endedAt ? { endedAt } : {}),
    };
  }

  private toSession(row: Record<string, unknown>): Session {
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      title: String(row.title),
      mode: row.mode as Session["mode"],
      contextMode: isContextMode(row.context_mode)
        ? row.context_mode
        : DEFAULT_CONTEXT_MODE,
      ...(typeof row.parent_session_id === "string" && row.parent_session_id
        ? { parentSessionId: row.parent_session_id }
        : {}),
      status: row.status as Session["status"],
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      ...(Number(row.pinned) ? { pinned: true } : {}),
      ...(Number(row.archived) ? { archived: true } : {}),
      ...(Number(row.unread) ? { unread: true } : {}),
      ...(typeof row.group_name === "string" && row.group_name
        ? { group: row.group_name }
        : {}),
    };
  }
}

/** What is left of a too large payload, so that the event still says which tool call it belongs to. */
export function withoutLongTexts(
  payload: Record<string, unknown>,
  reason: string,
): Record<string, unknown> {
  const note = { truncated: true, reason };
  const shorten = (_key: string, value: unknown) =>
    typeof value === "string" && value.length > 1_000
      ? `[${value.length} characters omitted]`
      : value;
  try {
    const short = JSON.parse(JSON.stringify(payload, shorten));
    stringifyBounded(short, MAX_DURABLE_EVENT_PAYLOAD_BYTES / 2);
    return { ...short, ...note };
  } catch {
    // It consists of many short values.
    const scalars = Object.entries(payload).filter(
      ([key, value]) =>
        key.length < 100 &&
        ["string", "number", "boolean"].includes(typeof value),
    );
    return {
      ...JSON.parse(JSON.stringify(Object.fromEntries(scalars), shorten)),
      ...note,
    };
  }
}

function truncateToolMessage(text: string): string {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= MAX_STORED_TOOL_MESSAGE_BYTES) return text;
  const markerBudget = 96;
  const prefixBudget = MAX_STORED_TOOL_MESSAGE_BYTES - markerBudget;
  let usedBytes = 0;
  let end = 0;
  for (const character of text) {
    const bytes = Buffer.byteLength(character, "utf8");
    if (usedBytes + bytes > prefixBudget) break;
    usedBytes += bytes;
    end += character.length;
  }
  const omitted = totalBytes - usedBytes;
  return `${text.slice(0, end)}\n\n[Tool output truncated; ${omitted} UTF-8 bytes omitted]`;
}

function normalizeScheduleExpression(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("@every "))
    return `every ${Number(trimmed.slice("@every ".length)) || 60_000}ms`;
  return trimmed || "every 60s";
}

function scheduleInterval(value: string): number {
  const expression = normalizeScheduleExpression(value);
  try {
    const parsed = parseSchedule(expression);
    return parsed.kind === "interval" ? parsed.intervalMs : 0;
  } catch {
    return 0;
  }
}

/**
 * Accept a pricing object (or its JSON) and keep only finite, non-negative
 * per-million rates. Returns undefined when no rate is usable.
 */
function parsePricing(value: unknown): ProviderConfig["pricing"] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const pricing: NonNullable<ProviderConfig["pricing"]> = {};
  for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const) {
    const rate = record[key];
    if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0)
      pricing[key] = rate;
  }
  return Object.keys(pricing).length > 0 ? pricing : undefined;
}
