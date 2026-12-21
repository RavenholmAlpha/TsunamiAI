import { useCallback, useEffect, useMemo, useState } from "react";
import type { Language } from "../shared/contracts";
import { describeFailure } from "./ui/TechnicalErrorDetails";
import {
  buildVaultGraphLayout,
  leaseCountdown,
  type VaultGraphInput,
} from "./vaultGraph.js";

export type VaultGraphRequest = (
  method: "vaultProjectGraph",
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface VaultGraphPanelCopy {
  ariaLabel: string;
  title: string;
  refresh: string;
  empty: string;
  unavailable: string;
  agents: string;
  locks: string;
  contested: string;
  conflicts: string;
  readable: string;
  live: string;
  holders: string;
  readableEmpty: string;
  /** Shown next to the freshness dot while polling is on. */
  liveUpdating: string;
  /** Prompt shown when no agent node is focused. */
  hoverHint: string;
  holding: string;
  published: string;
  startedAt: string;
  heartbeat: string;
  idle: string;
}

export const defaultVaultGraphCopy: VaultGraphPanelCopy = {
  ariaLabel: "VAULT collaboration",
  title: "VAULT collaboration",
  refresh: "Refresh",
  empty: "No VAULT activity for this project yet.",
  unavailable: "Embedded VAULT is unavailable",
  agents: "agents",
  locks: "locks",
  contested: "contested",
  conflicts: "conflicts",
  readable: "Readable results",
  live: "live",
  holders: "holders",
  readableEmpty: "No results published yet.",
  liveUpdating: "live",
  hoverHint: "Hover an agent to see what it is doing.",
  holding: "holding",
  published: "published",
  startedAt: "started",
  heartbeat: "heartbeat",
  idle: "ended",
};

export interface VaultGraphPanelProps {
  language: Language;
  projectId?: string;
  onRequest: VaultGraphRequest;
  copy?: Partial<VaultGraphPanelCopy>;
  /** Poll interval in ms; 0 disables polling. */
  pollMs?: number;
}

const EMPTY: VaultGraphInput = {
  available: false,
  projectRoot: "",
  tasks: [],
  runs: [],
  leases: [],
  conflicts: [],
  commits: [],
};

/**
 * The Host response is untrusted shape-wise (older Hosts, a disabled Vault,
 * the browser dev mock). Missing arrays must never reach the layout.
 */
export function normalizeVaultGraph(value: unknown): VaultGraphInput {
  if (!value || typeof value !== "object") return EMPTY;
  const record = value as Record<string, unknown>;
  const list = <T,>(key: string): T[] =>
    Array.isArray(record[key]) ? (record[key] as T[]) : [];
  return {
    available: record.available === true,
    ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
    projectRoot:
      typeof record.projectRoot === "string" ? record.projectRoot : "",
    tasks: list("tasks"),
    runs: list("runs"),
    leases: list("leases"),
    conflicts: list("conflicts"),
    commits: list("commits"),
  };
}

/** Quadratic path through a control point. */
function curve(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
): string {
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}

function clockTime(value?: string): string {
  if (!value) return "";
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return "";
  return new Date(parsed).toLocaleTimeString();
}

/**
 * Visualise what every agent is doing in this project as a mesh.
 *
 * Each task is a hub, its agent runs orbit it, and the scopes they lock sit on
 * an outer ring joined by lock edges. Focusing an agent dims everything it is
 * not touching, which is what turns the picture into an answer to "who is
 * doing what right now".
 *
 * Geometry lives in vaultGraph.ts so it can be unit tested; this component
 * only fetches, polls and draws.
 */
export function VaultGraphPanel({
  language,
  projectId,
  onRequest,
  copy,
  pollMs = 4000,
}: VaultGraphPanelProps) {
  const labels = { ...defaultVaultGraphCopy, ...copy };
  const [graph, setGraph] = useState<VaultGraphInput>(EMPTY);
  const [error, setError] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [updatedAt, setUpdatedAt] = useState<number>();

  const load = useCallback(async () => {
    try {
      const value = await onRequest(
        "vaultProjectGraph",
        projectId ? { projectId } : {},
      );
      setGraph(normalizeVaultGraph(value));
      setUpdatedAt(Date.now());
      setError(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [onRequest, projectId]);

  useEffect(() => {
    void load();
    if (pollMs <= 0) return;
    const timer = setInterval(() => void load(), pollMs);
    return () => clearInterval(timer);
  }, [load, pollMs]);

  const layout = useMemo(() => buildVaultGraphLayout(graph), [graph]);
  const now = Date.now();

  // The focused agent drives both the dimming and the detail readout.
  const focusedRun = focused
    ? layout.runNodes.find((node) => node.id === focused)
    : undefined;
  const focusedCluster = focusedRun
    ? layout.clusters.find((item) => item.taskId === focusedRun.taskId)
    : undefined;
  const focusedScopes = focusedRun
    ? layout.lockEdges.filter((edge) => edge.runId === focusedRun.id)
    : [];
  const focusedResults = focusedRun
    ? layout.readables.filter((entry) => entry.runId === focusedRun.id)
    : [];

  const dim = (hit: boolean): string => (focused && !hit ? " dimmed" : "");

  return (
    <section className="vault-graph" aria-label={labels.ariaLabel}>
      <header className="vault-graph-head">
        <div>
          <strong>{labels.title}</strong>
          {layout.projectRoot && (
            <small className="vault-graph-root">{layout.projectRoot}</small>
          )}
        </div>
        <div className="vault-graph-head-actions">
          {pollMs > 0 && (
            <span
              className="vault-graph-pulse"
              title={clockTime(
                updatedAt ? new Date(updatedAt).toISOString() : undefined,
              )}
            >
              <i />
              {labels.liveUpdating}
            </span>
          )}
          <button type="button" onClick={() => void load()}>
            {labels.refresh}
          </button>
        </div>
      </header>

      <div className="vault-graph-totals">
        <span>
          {layout.totals.liveRuns}/{layout.totals.runs} {labels.agents}
        </span>
        <span>
          {layout.totals.locks} {labels.locks}
        </span>
        {layout.totals.contestedScopes > 0 && (
          <span className="vault-graph-warn">
            {layout.totals.contestedScopes} {labels.contested}
          </span>
        )}
        {layout.totals.conflicts > 0 && (
          <span className="vault-graph-danger">
            {layout.totals.conflicts} {labels.conflicts}
          </span>
        )}
      </div>

      {error && (
        <p className="vault-graph-error">{describeFailure(error, language)}</p>
      )}
      {!error && !layout.available && (
        <p className="vault-graph-empty">
          {labels.unavailable}
          {layout.reason ? ": " + layout.reason : ""}
        </p>
      )}
      {!error && layout.available && layout.clusters.length === 0 && (
        <p className="vault-graph-empty">{labels.empty}</p>
      )}

      {layout.clusters.length > 0 && (
        <div className="vault-graph-canvas">
          <svg
            viewBox={"0 0 " + layout.width + " " + layout.height}
            width="100%"
            role="img"
            aria-label={labels.ariaLabel}
          >
            <title>{labels.title}</title>

            {layout.clusters.map((cluster) => (
              <g
                key={cluster.taskId}
                className={
                  "vault-cluster" +
                  dim(
                    !focusedCluster || focusedCluster.taskId === cluster.taskId,
                  )
                }
              >
                <circle
                  cx={cluster.x}
                  cy={cluster.y}
                  r={cluster.extent}
                  className="vault-cluster-halo"
                />
                <circle
                  cx={cluster.x}
                  cy={cluster.y}
                  r={cluster.r}
                  className="vault-cluster-hub"
                />
                <text
                  x={cluster.x}
                  y={cluster.y + 4}
                  className="vault-cluster-count"
                >
                  {cluster.runCount}
                </text>
                <text
                  x={cluster.x}
                  y={cluster.y - cluster.extent + 16}
                  className="vault-cluster-title"
                >
                  {cluster.title}
                </text>
                <text
                  x={cluster.x}
                  y={cluster.y - cluster.extent + 31}
                  className="vault-cluster-meta"
                >
                  {cluster.workspaceName}
                  {cluster.branch ? " \u00B7 " + cluster.branch : ""}
                  {" \u00B7 "}
                  {cluster.status}
                </text>
              </g>
            ))}

            {layout.lockEdges.map((edge) => (
              <path
                key={edge.leaseId}
                d={curve(edge.x1, edge.y1, edge.cx, edge.cy, edge.x2, edge.y2)}
                fill="none"
                className={
                  "vault-lock-edge" +
                  (edge.contested ? " contested" : "") +
                  (focused && edge.runId === focused ? " selected" : "") +
                  dim(edge.runId === focused)
                }
              />
            ))}

            {layout.conflictEdges.map((edge) => (
              <path
                key={edge.runA + edge.runB + edge.scopeA}
                d={curve(edge.x1, edge.y1, edge.cx, edge.cy, edge.x2, edge.y2)}
                fill="none"
                className={
                  "vault-conflict-edge " +
                  edge.level +
                  dim(edge.runA === focused || edge.runB === focused)
                }
              />
            ))}

            {layout.scopeNodes.map((node) => {
              const heldByFocus = focusedScopes.some(
                (edge) => edge.scopeKey === node.key,
              );
              return (
                <g
                  key={node.key}
                  className={
                    "vault-scope-node" +
                    (node.contested ? " contested" : "") +
                    dim(heldByFocus)
                  }
                >
                  <circle cx={node.x} cy={node.y} r={node.r} />
                  <text
                    x={node.x}
                    y={node.y + node.r + 12}
                    className="vault-scope-label"
                  >
                    {node.scope}
                  </text>
                  <text
                    x={node.x}
                    y={node.y + node.r + 24}
                    className="vault-node-meta"
                  >
                    {leaseCountdown(node.expiresAt, now)}
                    {node.contested
                      ? " \u00B7 " + node.holders + " " + labels.holders
                      : ""}
                  </text>
                </g>
              );
            })}

            {layout.runNodes.map((node) => (
              <g
                key={node.id}
                className={
                  "vault-run-node" +
                  (node.live ? " live" : "") +
                  (node.active ? " active" : " ended") +
                  (focused === node.id ? " selected" : "") +
                  dim(node.id === focused)
                }
                onMouseEnter={() => setFocused(node.id)}
                onMouseLeave={() => setFocused(undefined)}
              >
                <circle cx={node.x} cy={node.y} r={node.r} />
                {node.live && (
                  <circle
                    cx={node.x}
                    cy={node.y}
                    r={node.r + 5}
                    className="vault-run-pulse"
                  />
                )}
                <text x={node.x} y={node.y + 4} className="vault-run-initial">
                  {node.locks > 0 ? node.locks : ""}
                </text>
                <text
                  x={node.x}
                  y={node.y - node.r - 6}
                  className="vault-run-label"
                >
                  {node.agentId}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}

      {layout.clusters.length > 0 && (
        <div className="vault-graph-detail">
          {focusedRun ? (
            <>
              <div className="vault-detail-head">
                <strong>{focusedRun.agentId}</strong>
                <span className="vault-detail-status">
                  {focusedRun.active ? focusedRun.status : labels.idle}
                  {focusedRun.live ? " \u00B7 " + labels.live : ""}
                </span>
              </div>
              <p className="vault-detail-task">
                {focusedCluster?.title ?? focusedRun.taskId}
              </p>
              <p className="vault-detail-meta">
                {labels.startedAt}: {clockTime(focusedRun.startedAt)}
                {focusedRun.heartbeatAt
                  ? " \u00B7 " +
                    labels.heartbeat +
                    ": " +
                    clockTime(focusedRun.heartbeatAt)
                  : ""}
              </p>
              <p className="vault-detail-meta">
                {labels.holding} {focusedScopes.length}
                {" \u00B7 "}
                {labels.published} {focusedResults.length}
              </p>
              {focusedScopes.length > 0 && (
                <ul className="vault-detail-scopes">
                  {focusedScopes.map((edge) => (
                    <li key={edge.leaseId}>
                      <code>{edge.scope}</code>
                      <span>{leaseCountdown(edge.expiresAt, now)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="vault-graph-empty">{labels.hoverHint}</p>
          )}
        </div>
      )}

      <div className="vault-graph-readable">
        <strong>
          {labels.readable} ({layout.totals.readables})
        </strong>
        {layout.readables.length === 0 ? (
          <p className="vault-graph-empty">{labels.readableEmpty}</p>
        ) : (
          <ul>
            {layout.readables.slice(0, 12).map((entry) => (
              <li
                key={entry.id}
                className={
                  focused === entry.runId
                    ? "vault-readable-item selected"
                    : "vault-readable-item"
                }
              >
                <span className="vault-readable-agent">{entry.agentId}</span>
                <span className="vault-readable-summary">{entry.summary}</span>
                <span className="vault-readable-status">{entry.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
