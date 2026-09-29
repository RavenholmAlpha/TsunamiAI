import path from "node:path";
import { describe, expect, it } from "vitest";
import type { VaultProjectGraph } from "../src/runtime/vault-adapter.js";
import {
  buildWorkstationBoard,
  parentProjectIdFromRoot,
  type WorkstationStore,
} from "../src/runtime/workstations.js";

const DATA_DIR = path.resolve("C:", "tsunami-data");
const ROOT = path.resolve("C:", "proj", "app");
const CHILD = path.join(DATA_DIR, "worktrees", "p_root", "task-a");

function emptyGraph(projectRoot: string): VaultProjectGraph {
  return {
    available: true,
    projectRoot,
    tasks: [],
    runs: [],
    leases: [],
    conflicts: [],
    commits: [],
  };
}

/** A store stub exposing only what the aggregation reads. */
function store(overrides: Partial<WorkstationStore> = {}): WorkstationStore {
  return {
    listProjects: () => [
      {
        id: "p_root",
        name: "App",
        rootPath: ROOT,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    listSessions: () => [],
    listMessages: () => [],
    ...overrides,
  };
}

describe("workstation board", () => {
  it("parses the dispatched worktree path into a parent project id", () => {
    // MultiAgentCoordinator builds <dataDir>/worktrees/<parentProjectId>/<taskId>.
    expect(parentProjectIdFromRoot(CHILD, DATA_DIR)).toBe("p_root");
  });

  it("treats an ordinary project root as having no parent", () => {
    expect(parentProjectIdFromRoot(ROOT, DATA_DIR)).toBeUndefined();
    // A path directly under worktrees/ lacks the task segment.
    expect(
      parentProjectIdFromRoot(
        path.join(DATA_DIR, "worktrees", "only"),
        DATA_DIR,
      ),
    ).toBeUndefined();
  });

  it("reports project-not-found instead of throwing", () => {
    const board = buildWorkstationBoard(
      store(),
      { projectGraph: () => emptyGraph(ROOT) },
      "missing",
      DATA_DIR,
    );
    expect(board.available).toBe(false);
    expect(board.reason).toBe("Project not found");
    expect(board.desks).toEqual([]);
  });

  it("gives each session a desk carrying its locks and activity", () => {
    const graph: VaultProjectGraph = {
      ...emptyGraph(ROOT),
      runs: [
        {
          id: "r_1",
          taskId: "t_1",
          agentId: "agent-a",
          sessionId: "s_1",
          status: "running",
          startedAt: "2026-01-01T00:00:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          liveInThisHost: true,
        },
      ],
      leases: [
        {
          id: "l_1",
          taskId: "t_1",
          runId: "r_1",
          scope: "src/b.ts",
          status: "active",
          acquiredAt: "2026-01-01T00:01:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          expiresAt: "2026-01-01T00:15:00.000Z",
        },
        {
          id: "l_2",
          taskId: "t_1",
          runId: "r_1",
          scope: "src/a.ts",
          status: "active",
          acquiredAt: "2026-01-01T00:02:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          expiresAt: "2026-01-01T00:15:00.000Z",
        },
        {
          id: "l_other",
          taskId: "t_1",
          runId: "r_other",
          scope: "src/z.ts",
          status: "active",
          acquiredAt: "2026-01-01T00:02:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          expiresAt: "2026-01-01T00:15:00.000Z",
        },
      ],
      commits: [
        {
          id: "c_1",
          taskId: "t_1",
          runId: "r_1",
          agentId: "agent-a",
          summary: "first pass",
          status: "readable",
          createdAt: "2026-01-01T00:03:00.000Z",
        },
        {
          id: "c_2",
          taskId: "t_1",
          runId: "r_1",
          agentId: "agent-a",
          summary: "second pass",
          status: "readable",
          createdAt: "2026-01-01T00:04:00.000Z",
        },
      ],
    };
    const board = buildWorkstationBoard(
      store({
        listSessions: () => [
          {
            id: "s_1",
            projectId: "p_root",
            title: "Refactor",
            mode: "execute",
            status: "running",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:05:00.000Z",
          },
        ],
        listMessages: () => [
          {
            sessionId: "s_1",
            role: "assistant",
            text: "older line",
            createdAt: "2026-01-01T00:01:00.000Z",
          },
          {
            sessionId: "s_1",
            role: "tool",
            text: "editing src/a.ts",
            toolName: "write_file",
            toolState: "running",
            createdAt: "2026-01-01T00:05:00.000Z",
          },
        ],
      }),
      { projectGraph: () => graph },
      "p_root",
      DATA_DIR,
    );

    expect(board.available).toBe(true);
    expect(board.desks).toHaveLength(1);
    const desk = board.desks[0]!;
    expect(desk.runId).toBe("r_1");
    expect(desk.live).toBe(true);
    // Only this run's leases, sorted by scope so the list does not jitter.
    expect(desk.locks.map((lock) => lock.scope)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    // The message box shows the newest line, not the first.
    expect(desk.activity?.toolName).toBe("write_file");
    expect(desk.activity?.text).toBe("editing src/a.ts");
    expect(desk.results).toBe(2);
    expect(desk.lastResult).toBe("second pass");
  });

  it("flags a lock that another run is contesting", () => {
    const graph: VaultProjectGraph = {
      ...emptyGraph(ROOT),
      runs: [
        {
          id: "r_1",
          taskId: "t_1",
          agentId: "agent-a",
          sessionId: "s_1",
          status: "running",
          startedAt: "2026-01-01T00:00:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          liveInThisHost: false,
        },
      ],
      leases: [
        {
          id: "l_1",
          taskId: "t_1",
          runId: "r_1",
          scope: "src/hot.ts",
          status: "active",
          acquiredAt: "2026-01-01T00:01:00.000Z",
          heartbeatAt: "2026-01-01T00:05:00.000Z",
          expiresAt: "2026-01-01T00:15:00.000Z",
        },
      ],
      conflicts: [
        {
          scope_a: "src/hot.ts",
          scope_b: "src/hot.ts",
          run_id_a: "r_1",
          run_id_b: "r_2",
          level: "high",
          lease_id_a: "l_1",
          lease_id_b: "l_2",
        },
      ],
    };
    const board = buildWorkstationBoard(
      store({
        listSessions: () => [
          {
            id: "s_1",
            projectId: "p_root",
            title: "Refactor",
            mode: "execute",
            status: "running",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:05:00.000Z",
          },
        ],
      }),
      { projectGraph: () => graph },
      "p_root",
      DATA_DIR,
    );
    expect(board.desks[0]?.locks[0]?.contested).toBe(true);
  });

  it("includes dispatched worktree desks and links them to a parent", () => {
    const roots: string[] = [];
    const board = buildWorkstationBoard(
      store({
        listProjects: () => [
          {
            id: "p_root",
            name: "App",
            rootPath: ROOT,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "p_child",
            name: "App - task a",
            rootPath: CHILD,
            createdAt: "2026-01-01T00:10:00.000Z",
          },
          {
            id: "p_unrelated",
            name: "Other",
            rootPath: path.resolve("C:", "proj", "other"),
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        listSessions: (projectId) =>
          projectId === "p_root"
            ? [
                {
                  id: "s_parent",
                  projectId: "p_root",
                  title: "Coordinator",
                  mode: "execute",
                  status: "idle",
                  createdAt: "2026-01-01T00:00:00.000Z",
                  updatedAt: "2026-01-01T00:01:00.000Z",
                },
              ]
            : projectId === "p_child"
              ? [
                  {
                    id: "s_child",
                    projectId: "p_child",
                    title: "Worker A",
                    mode: "execute",
                    status: "running",
                    createdAt: "2026-01-01T00:10:00.000Z",
                    updatedAt: "2026-01-01T00:11:00.000Z",
                  },
                ]
              : [],
      }),
      {
        projectGraph: (projectRoot: string) => {
          roots.push(projectRoot);
          return emptyGraph(projectRoot);
        },
      },
      "p_root",
      DATA_DIR,
    );

    // Vault keys data by repo_root, so each desk project must be queried.
    expect(roots).toEqual([ROOT, CHILD]);
    // The unrelated project must not leak onto this board.
    expect(board.desks.map((desk) => desk.sessionId).sort()).toEqual([
      "s_child",
      "s_parent",
    ]);
    const child = board.desks.find((desk) => desk.sessionId === "s_child")!;
    expect(child.isChild).toBe(true);
    expect(child.parentSessionId).toBe("s_parent");
    const parent = board.desks.find((desk) => desk.sessionId === "s_parent")!;
    expect(parent.isChild).toBe(false);
    expect(parent.parentSessionId).toBeUndefined();
  });

  it("orders live and running desks ahead of idle ones", () => {
    const sessions = [
      {
        id: "s_idle",
        projectId: "p_root",
        title: "Idle",
        mode: "execute",
        status: "idle",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:09:00.000Z",
      },
      {
        id: "s_live",
        projectId: "p_root",
        title: "Live",
        mode: "execute",
        status: "running",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:02:00.000Z",
      },
      {
        id: "s_waiting",
        projectId: "p_root",
        title: "Waiting",
        mode: "execute",
        status: "waiting",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:08:00.000Z",
      },
    ];
    const board = buildWorkstationBoard(
      store({ listSessions: () => sessions }),
      {
        projectGraph: () => ({
          ...emptyGraph(ROOT),
          runs: [
            {
              id: "r_live",
              taskId: "t_1",
              agentId: "agent-a",
              sessionId: "s_live",
              status: "running",
              startedAt: "2026-01-01T00:00:00.000Z",
              heartbeatAt: "2026-01-01T00:02:00.000Z",
              liveInThisHost: true,
            },
          ],
        }),
      },
      "p_root",
      DATA_DIR,
    );
    // Live first despite being the least recently updated.
    expect(board.desks.map((desk) => desk.sessionId)).toEqual([
      "s_live",
      "s_waiting",
      "s_idle",
    ]);
  });

  it("uses the recorded parent session, including nested sub-agents", () => {
    const GRAND = path.join(DATA_DIR, "worktrees", "p_child", "task-b");
    const session = (id: string, projectId: string, parent?: string) => ({
      id,
      projectId,
      title: id,
      mode: "execute",
      status: "idle",
      ...(parent ? { parentSessionId: parent } : {}),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const board = buildWorkstationBoard(
      store({
        listProjects: () => [
          {
            id: "p_root",
            name: "App",
            rootPath: ROOT,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "p_child",
            name: "A",
            rootPath: CHILD,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          {
            id: "p_grand",
            name: "B",
            rootPath: GRAND,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        listSessions: (projectId) =>
          projectId === "p_root"
            ? [session("s_a", "p_root"), session("s_b", "p_root")]
            : projectId === "p_child"
              ? [session("s_child", "p_child", "s_b")]
              : projectId === "p_grand"
                ? [session("s_grand", "p_grand", "s_child")]
                : [],
      }),
      { projectGraph: (root: string) => emptyGraph(root) },
      "p_root",
      DATA_DIR,
    );
    const byId = new Map(board.desks.map((desk) => [desk.sessionId, desk]));
    // Explicit parentage beats the "newest root desk" heuristic.
    expect(byId.get("s_child")?.parentSessionId).toBe("s_b");
    // A worker's own worker is reachable from the base project.
    expect(byId.get("s_grand")?.parentSessionId).toBe("s_child");
    expect(byId.get("s_grand")?.isChild).toBe(true);
  });

  it("surfaces the vault reason when the embedded bundle is unavailable", () => {
    const board = buildWorkstationBoard(
      store({
        listSessions: () => [
          {
            id: "s_1",
            projectId: "p_root",
            title: "Refactor",
            mode: "execute",
            status: "idle",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:01:00.000Z",
          },
        ],
      }),
      {
        projectGraph: (projectRoot: string) => ({
          available: false,
          reason: "Vault dist missing",
          projectRoot,
          tasks: [],
          runs: [],
          leases: [],
          conflicts: [],
          commits: [],
        }),
      },
      "p_root",
      DATA_DIR,
    );
    expect(board.available).toBe(false);
    expect(board.reason).toBe("Vault dist missing");
    // Desks still render from the store so the canvas is never blank.
    expect(board.desks).toHaveLength(1);
    expect(board.desks[0]?.locks).toEqual([]);
  });
});
