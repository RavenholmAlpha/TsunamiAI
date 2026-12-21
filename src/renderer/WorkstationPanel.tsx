import {
  lazy,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Workstation, WorkstationBoard } from "../runtime/workstations.js";
import type { Language } from "../shared/contracts";
import { describeFailure } from "./ui/TechnicalErrorDetails";
import {
  applyCardOffsets,
  buildWorkstationCanvas,
  type CanvasView,
  type CardOffset,
  fitView,
  focusCardView,
  lockCountdown,
  relativeAge,
  visibleLockCount,
  zoomAt,
} from "./workstationCanvas.js";

export type WorkstationRequest = (
  method: "workstationBoard",
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface WorkstationPanelCopy {
  ariaLabel: string;
  title: string;
  refresh: string;
  empty: string;
  unavailable: string;
  desks: string;
  working: string;
  idleActivity: string;
  lockedFiles: string;
  noLocks: string;
  contested: string;
  results: string;
  live: string;
  heartbeat: string;
  child: string;
  expiresIn: string;
  subagents: string;
  moreLocks: string;
  zoomIn: string;
  zoomOut: string;
  fit: string;
  resetLayout: string;
  canvasHint: string;
  relationships: string;
  relationLabel: string;
  jumpToSession: string;
}

/** How often the board is re-read so the canvas tracks live work. */
const POLL_MS = 4000;
/** Countdown ticks between polls so lease timers do not look frozen. */
const TICK_MS = 1000;
/** Pointer travel below this is a click, not a drag. */
const DRAG_SLOP = 4;
const ZOOM_STEP = 1.2;
const WorkstationTreeChart = lazy(() =>
  import("./WorkstationTreeChart.js").then((module) => ({
    default: module.WorkstationTreeChart,
  })),
);

const EMPTY_BOARD: WorkstationBoard = {
  available: false,
  projectId: "",
  desks: [],
};

function isBoard(value: unknown): value is WorkstationBoard {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<WorkstationBoard>;
  return (
    typeof candidate.available === "boolean" && Array.isArray(candidate.desks)
  );
}

/** The message-box line: prefer the tool in flight over prose. */
function activityLine(desk: Workstation, copy: WorkstationPanelCopy): string {
  const activity = desk.activity;
  if (!activity) return copy.idleActivity;
  const text = activity.text.trim().replace(/\s+/g, " ");
  const head = activity.toolName ? activity.toolName + ": " : "";
  const line = head + text;
  return line.length > 180 ? line.slice(0, 177) + "..." : line;
}

/** Dragged card positions survive reloads, per project. */
function offsetsKey(projectId?: string): string {
  return "tsunami.workstations.offsets." + (projectId ?? "default");
}

function loadOffsets(projectId?: string): Record<string, CardOffset> {
  try {
    const raw = window.localStorage.getItem(offsetsKey(projectId));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, CardOffset> = {};
    for (const [id, value] of Object.entries(parsed)) {
      const offset = value as Partial<CardOffset>;
      if (typeof offset.dx === "number" && typeof offset.dy === "number")
        result[id] = { dx: offset.dx, dy: offset.dy };
    }
    return result;
  } catch {
    return {};
  }
}

type Gesture =
  | { kind: "pan"; startX: number; startY: number; origin: CanvasView }
  | {
      kind: "card";
      sessionId: string;
      startX: number;
      startY: number;
      origin: CardOffset;
      moved: boolean;
    };

/**
 * The workstation canvas for one base project.
 *
 * One desk card per session: the message box on top says what that agent is
 * doing right now, the list below is every file it currently holds. Sub-agents
 * hang under the session that dispatched them as a tree. The stage pans by
 * dragging the background, zooms with the wheel, and cards can be dragged.
 */
export function WorkstationPanel({
  language,
  copy,
  projectId,
  request,
  onOpenSession,
}: {
  language: Language;
  copy: WorkstationPanelCopy;
  projectId?: string;
  request: WorkstationRequest;
  onOpenSession?: (sessionId: string) => void;
}) {
  const [board, setBoard] = useState<WorkstationBoard>(EMPTY_BOARD);
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const [focus, setFocus] = useState<string>();
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, scale: 1 });
  const [offsets, setOffsets] = useState<Record<string, CardOffset>>(() =>
    loadOffsets(projectId),
  );
  const [panning, setPanning] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const suppressClick = useRef(false);
  const fitted = useRef(false);

  const load = useCallback(async () => {
    try {
      const value = await request(
        "workstationBoard",
        projectId ? { projectId } : {},
      );
      if (isBoard(value)) {
        setBoard(value);
        setError(undefined);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [projectId, request]);

  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(poll);
  }, [load]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(tick);
  }, []);

  // A different base project starts with its own layout and a fresh fit.
  useEffect(() => {
    setOffsets(loadOffsets(projectId));
    fitted.current = false;
  }, [projectId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        offsetsKey(projectId),
        JSON.stringify(offsets),
      );
    } catch {
      /* storage full or disabled: layout just is not remembered */
    }
  }, [offsets, projectId]);

  const base = useMemo(
    () => buildWorkstationCanvas(board.desks),
    [board.desks],
  );
  const canvas = useMemo(
    () => applyCardOffsets(base, offsets),
    [base, offsets],
  );

  const fit = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    setView(fitView(canvas, element.clientWidth, element.clientHeight));
  }, [canvas]);

  // Fit once when the first cards arrive; later polls keep the user's view.
  useEffect(() => {
    if (fitted.current || canvas.cards.length === 0) return;
    fitted.current = true;
    fit();
  }, [canvas.cards.length, fit]);

  const zoomBy = (factor: number) => {
    const element = viewport.current;
    const px = element ? element.clientWidth / 2 : 0;
    const py = element ? element.clientHeight / 2 : 0;
    setView((current) => zoomAt(current, factor, px, py));
  };

  const onWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    setView((current) => zoomAt(current, factor, px, py));
  };

  const onViewportPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    gesture.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      origin: view,
    };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onCardPointerDown = (
    event: ReactPointerEvent<HTMLElement>,
    sessionId: string,
  ) => {
    if (event.button !== 0) return;
    // Keep the viewport from starting a pan underneath the card.
    event.stopPropagation();
    gesture.current = {
      kind: "card",
      sessionId,
      startX: event.clientX,
      startY: event.clientY,
      origin: offsets[sessionId] ?? { dx: 0, dy: 0 },
      moved: false,
    };
    viewport.current?.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (!active) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (active.kind === "pan") {
      setView({
        ...active.origin,
        x: active.origin.x + dx,
        y: active.origin.y + dy,
      });
      return;
    }
    if (!active.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    active.moved = true;
    // Screen pixels become stage pixels at the current zoom.
    const next = {
      dx: active.origin.dx + dx / view.scale,
      dy: active.origin.dy + dy / view.scale,
    };
    setOffsets((current) => ({ ...current, [active.sessionId]: next }));
  };

  const endGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = gesture.current;
    if (active?.kind === "card" && active.moved) suppressClick.current = true;
    gesture.current = undefined;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const openSession = (sessionId: string) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    onOpenSession?.(sessionId);
  };

  const busy = board.desks.filter(
    (desk) => desk.live || desk.status === "running",
  ).length;
  const lockTotal = board.desks.reduce(
    (total, desk) => total + desk.locks.length,
    0,
  );
  const selectDesk = (sessionId: string) => {
    setFocus(sessionId || undefined);
    const card = canvas.cards.find((item) => item.desk.sessionId === sessionId);
    const element = viewport.current;
    if (!card || !element) return;
    setView((current) =>
      focusCardView(card, current, element.clientWidth, element.clientHeight),
    );
    element.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  return (
    <section className="workstations" aria-label={copy.ariaLabel}>
      <div className="workstations-head">
        <div>
          <strong>{copy.title}</strong>
          <span className="workstations-totals">
            {board.desks.length} {copy.desks}
            {busy > 0 ? " \u00B7 " + busy + " " + copy.working : ""}
            {" \u00B7 "}
            {lockTotal} {copy.lockedFiles}
          </span>
        </div>
        <div className="workstations-actions">
          <button
            type="button"
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            aria-label={copy.zoomOut}
            title={copy.zoomOut}
          >
            −
          </button>
          <span className="workstations-zoom" aria-live="polite">
            {Math.round(view.scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomBy(ZOOM_STEP)}
            aria-label={copy.zoomIn}
            title={copy.zoomIn}
          >
            +
          </button>
          <button type="button" onClick={fit}>
            {copy.fit}
          </button>
          <button
            type="button"
            onClick={() => setOffsets({})}
            disabled={Object.keys(offsets).length === 0}
          >
            {copy.resetLayout}
          </button>
          <button type="button" onClick={() => void load()}>
            {copy.refresh}
          </button>
        </div>
      </div>

      {error && (
        <p className="workstations-error">{describeFailure(error, language)}</p>
      )}
      {!error && !board.available && board.reason && (
        <p className="workstations-warning">
          {copy.unavailable}: {board.reason}
        </p>
      )}
      {!error && board.desks.length === 0 && (
        <p className="workstations-empty">{copy.empty}</p>
      )}

      {canvas.cards.length > 1 && (
        <Suspense fallback={null}>
          <WorkstationTreeChart
            canvas={base}
            projectName={board.desks[0]?.projectName ?? board.projectId}
            title={copy.relationships}
            relationLabel={copy.relationLabel}
            lockLabel={copy.lockedFiles}
            deskLabel={copy.desks}
            jumpLabel={copy.jumpToSession}
            selectedId={focus}
            onSelect={selectDesk}
          />
        </Suspense>
      )}

      {canvas.cards.length > 0 && (
        <div
          ref={viewport}
          className={"workstations-canvas" + (panning ? " panning" : "")}
          onPointerDown={onViewportPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
          onWheel={onWheel}
          style={{
            backgroundPosition: view.x + "px " + view.y + "px",
            backgroundSize: 22 * view.scale + "px " + 22 * view.scale + "px",
          }}
        >
          <div
            className="workstations-stage"
            style={{
              width: canvas.width,
              height: canvas.height,
              transform:
                "translate(" +
                view.x +
                "px, " +
                view.y +
                "px) scale(" +
                view.scale +
                ")",
            }}
          >
            <svg
              className="workstations-links"
              width={canvas.width}
              height={canvas.height}
              aria-hidden="true"
            >
              {canvas.links.map((link) => (
                <path
                  key={link.parentSessionId + "-" + link.childSessionId}
                  className={
                    focus === link.parentSessionId ||
                    focus === link.childSessionId
                      ? "workstations-link active"
                      : "workstations-link"
                  }
                  d={link.path}
                />
              ))}
            </svg>

            {canvas.cards.map((card) => {
              const desk = card.desk;
              const classes = ["desk"];
              if (desk.live) classes.push("live");
              if (card.depth > 0) classes.push("child");
              if (desk.status === "running") classes.push("running");
              if (desk.status === "waiting") classes.push("waiting");
              if (desk.locks.some((lock) => lock.contested))
                classes.push("contested");
              if (focus && focus !== desk.sessionId) classes.push("dimmed");
              const shown = visibleLockCount(desk.locks.length);
              const hidden = desk.locks.length - shown;
              return (
                <article
                  key={desk.sessionId}
                  className={classes.join(" ")}
                  style={{
                    left: card.x,
                    top: card.y,
                    width: card.width,
                    height: card.height,
                  }}
                  onPointerDown={(event) =>
                    onCardPointerDown(event, desk.sessionId)
                  }
                  onMouseEnter={() => setFocus(desk.sessionId)}
                  onMouseLeave={() => setFocus(undefined)}
                >
                  <header className="desk-head">
                    <button
                      type="button"
                      className="desk-title"
                      onClick={() => openSession(desk.sessionId)}
                      title={desk.projectRoot}
                    >
                      {desk.title}
                    </button>
                    <span className="desk-badges">
                      {card.depth > 0 && (
                        <span className="desk-badge child">
                          {copy.child} L{card.depth}
                        </span>
                      )}
                      {card.children > 0 && (
                        <span className="desk-badge">
                          {card.children} {copy.subagents}
                        </span>
                      )}
                      {desk.live && (
                        <span className="desk-badge live">{copy.live}</span>
                      )}
                    </span>
                  </header>

                  <p className="desk-activity" title={desk.activity?.text}>
                    <span className="desk-activity-dot" aria-hidden="true" />
                    {activityLine(desk, copy)}
                  </p>

                  <div className="desk-locks">
                    <span className="desk-locks-head">
                      {copy.lockedFiles}
                      <em>{desk.locks.length}</em>
                    </span>
                    {desk.locks.length === 0 ? (
                      <span className="desk-locks-empty">{copy.noLocks}</span>
                    ) : (
                      <ul>
                        {desk.locks.slice(0, shown).map((lock) => (
                          <li
                            key={lock.scope}
                            className={lock.contested ? "contested" : ""}
                            title={
                              lock.scope +
                              " \u00B7 " +
                              copy.expiresIn +
                              " " +
                              lockCountdown(lock.expiresAt, now)
                            }
                          >
                            <span className="desk-lock-scope">
                              {lock.scope}
                            </span>
                            <span className="desk-lock-ttl">
                              {lock.contested
                                ? copy.contested
                                : lockCountdown(lock.expiresAt, now)}
                            </span>
                          </li>
                        ))}
                        {hidden > 0 && (
                          <li className="desk-locks-more">
                            +{hidden} {copy.moreLocks}
                          </li>
                        )}
                      </ul>
                    )}
                  </div>

                  <footer className="desk-foot">
                    <span>
                      {desk.results} {copy.results}
                    </span>
                    {desk.heartbeatAt && (
                      <span>
                        {copy.heartbeat} {relativeAge(desk.heartbeatAt, now)}
                      </span>
                    )}
                  </footer>
                </article>
              );
            })}
          </div>
          <p className="workstations-hint">{copy.canvasHint}</p>
        </div>
      )}
    </section>
  );
}
