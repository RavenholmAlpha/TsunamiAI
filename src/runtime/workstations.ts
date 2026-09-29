import path from "node:path";
import type { VaultAdapter } from "./vault-adapter.js";

/**
 * The workstation board: one desk per session.
 *
 * Three facts shape this aggregation, all verified against the code:
 *
 * 1. Vault stores no project id and keys collaboration by Workspace.repo_root,
 *    so a desk's locks must be read from the graph of ITS OWN project root.
 * 2. MultiAgentCoordinator puts each child in a SEPARATE project whose rootPath is
 *    <dataDir>/worktrees/<parentProjectId>/<taskId>, and never calls
 *    recordWorktree, so the path convention is the only parentage signal.
 * 3. "What is this agent doing right now" is not in Vault at all; it is the
 *    latest message row of the session in TSUNAMI's own store.
 */

/** A file/scope this desk currently holds. */
export interface WorkstationLock {
  scope: string;
  runId: string;
  heartbeatAt: string;
  expiresAt: string;
  /** Another run is fighting for this scope. */
  contested: boolean;
}

/** The message-box line: what the agent said or which tool it is running. */
export interface WorkstationActivity {
  role: string;
  text: string;
  toolName?: string;
  toolState?: string;
  createdAt: string;
}

export interface Workstation {
  sessionId: string;
  title: string;
  projectId: string;
  projectName: string;
  projectRoot: string;
  status: string;
  mode: string;
  /** True when this session runs in a dispatched worktree. */
  isChild: boolean;
  /** Desk this one reports to, when parentage could be resolved. */
  parentSessionId?: string;
  runId?: string;
  runStatus?: string;
  heartbeatAt?: string;
  /** The host still holds a live Vault context for this run. */
  live: boolean;
  activity?: WorkstationActivity;
  locks: WorkstationLock[];
  /** Readable results this desk published. */
  results: number;
  lastResult?: string;
  updatedAt: string;
}

export interface WorkstationBoard {
  available: boolean;
  /** Why the board is empty when Vault could not be loaded. */
  reason?: string;
  projectId: string;
  desks: Workstation[];
}

/** Only the store surface this aggregation needs, so it stays testable. */
export interface WorkstationStore {
  listProjects(): Array<{
    id: string;
    name: string;
    rootPath: string;
    createdAt: string;
  }>;
  listSessions(projectId?: string): Array<{
    id: string;
    projectId: string;
    title: string;
    mode: string;
    status: string;
    /** Explicit dispatcher, recorded when a sub-agent session is created. */
    parentSessionId?: string;
    createdAt: string;
    updatedAt: string;
  }>;
  listMessages(sessionId?: string): Array<{
    sessionId: string;
    role: string;
    text: string;
    toolName?: string;
    toolState?: string;
    createdAt: string;
  }>;
}

/**
 * Parse the parent project id out of a dispatched worktree path.
 *
 * MultiAgentCoordinator builds <dataDir>/worktrees/<parentProjectId>/<taskId>,
 * so a child root sits exactly two segments below the worktrees directory.
 * Returns undefined for a normal project, which is the common case.
 */
export function parentProjectIdFromRoot(
  projectRoot: string,
  dataDir: string,
): string | undefined {
  const base = path.resolve(dataDir, "worktrees");
  const resolved = path.resolve(projectRoot);
  const relative = path.relative(base, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    return undefined;
  const parts = relative.split(path.sep).filter(Boolean);
  return parts.length >= 2 ? parts[0] : undefined;
}

/** Collapse a message into one readable activity line. */
function activityOf(
  rows: Array<{
    role: string;
    text: string;
    toolName?: string;
    toolState?: string;
    createdAt: string;
  }>,
): WorkstationActivity | undefined {
  // listMessages(sessionId) returns ascending order, so the tail is newest.
  const last = rows[rows.length - 1];
  if (!last) return undefined;
  return {
    role: last.role,
    text: last.text,
    ...(last.toolName ? { toolName: last.toolName } : {}),
    ...(last.toolState ? { toolState: last.toolState } : {}),
    createdAt: last.createdAt,
  };
}

/**
 * Build the board for one project plus every worktree child dispatched from it.
 *
 * Vault is queried once per distinct project root because its collaboration
 * data is keyed by repo_root; a single-root query would silently drop all
 * child desks.
 */
export function buildWorkstationBoard(
  store: WorkstationStore,
  vault: Pick<VaultAdapter, "projectGraph">,
  projectId: string,
  dataDir: string,
): WorkstationBoard {
  const projects = store.listProjects();
  const root = projects.find((item) => item.id === projectId);
  if (!root)
    return {
      available: false,
      reason: "Project not found",
      projectId,
      desks: [],
    };

  // Worktree children can dispatch their own workers, so collect the whole
  // project subtree rather than only direct children.
  const scope = [root];
  const inScope = new Set([root.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const item of projects) {
      if (inScope.has(item.id)) continue;
      const parent = parentProjectIdFromRoot(item.rootPath, dataDir);
      if (parent && inScope.has(parent)) {
        scope.push(item);
        inScope.add(item.id);
        grew = true;
      }
    }
  }

  let available = false;
  let reason: string | undefined;
  const desks: Workstation[] = [];

  for (const project of scope) {
    const graph = vault.projectGraph(project.rootPath);
    if (graph.available) available = true;
    else if (!reason) reason = graph.reason;

    // Scopes under contention, so a desk can flag its own locked files.
    const contested = new Set<string>();
    for (const conflict of graph.conflicts) {
      contested.add(conflict.scope_a);
      contested.add(conflict.scope_b);
    }

    const isChild = project.id !== root.id;
    for (const session of store.listSessions(project.id)) {
      const run = graph.runs.find((item) => item.sessionId === session.id);
      const locks = run
        ? graph.leases
            .filter((lease) => lease.runId === run.id)
            .map((lease) => ({
              scope: lease.scope,
              runId: lease.runId,
              heartbeatAt: lease.heartbeatAt,
              expiresAt: lease.expiresAt,
              contested: contested.has(lease.scope),
            }))
        : [];
      const results = run
        ? graph.commits.filter((commit) => commit.runId === run.id)
        : [];
      const newestResult = results[results.length - 1];
      const activity = activityOf(store.listMessages(session.id));
      desks.push({
        sessionId: session.id,
        title: session.title,
        projectId: project.id,
        projectName: project.name,
        projectRoot: project.rootPath,
        status: session.status,
        mode: session.mode,
        isChild: isChild || Boolean(session.parentSessionId),
        ...(session.parentSessionId
          ? { parentSessionId: session.parentSessionId }
          : {}),
        ...(run ? { runId: run.id, runStatus: run.status } : {}),
        ...(run ? { heartbeatAt: run.heartbeatAt } : {}),
        live: run ? run.liveInThisHost : false,
        ...(activity ? { activity } : {}),
        locks: locks.sort((a, b) => a.scope.localeCompare(b.scope)),
        results: results.length,
        ...(newestResult ? { lastResult: newestResult.summary } : {}),
        updatedAt: session.updatedAt,
      });
    }
  }

  // Sessions created by the coordinator carry an explicit parentSessionId.
  // Legacy worktree sessions only have project-level parentage, so attach
  // those to the newest desk of the dispatching project that already existed
  // when the child project was created.
  const projectParent = new Map(
    scope.map((project) => [
      project.id,
      parentProjectIdFromRoot(project.rootPath, dataDir),
    ]),
  );
  const childCreated = new Map(
    scope.map((project) => [project.id, project.createdAt]),
  );
  for (const desk of desks) {
    if (!desk.isChild || desk.parentSessionId) continue;
    const dispatcher = projectParent.get(desk.projectId);
    const parentDesks = desks
      .filter((candidate) => candidate.projectId === dispatcher)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
    const createdAt = childCreated.get(desk.projectId) ?? desk.updatedAt;
    const eligible = parentDesks.filter(
      (candidate) => candidate.updatedAt <= createdAt,
    );
    const owner =
      eligible[eligible.length - 1] ?? parentDesks[parentDesks.length - 1];
    if (owner) desk.parentSessionId = owner.sessionId;
  }

  // Busy desks first so the canvas leads with what is actually running.
  const rank = (desk: Workstation): number => {
    if (desk.live) return 0;
    if (desk.status === "running") return 1;
    if (desk.status === "waiting") return 2;
    return 3;
  };
  desks.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.sessionId.localeCompare(b.sessionId),
  );

  return {
    available,
    ...(available ? {} : reason ? { reason } : {}),
    projectId,
    desks,
  };
}
