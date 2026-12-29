import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SciJobRecord,
  SciLibraryTaskKind,
} from "../../shared/sci-contracts.js";
import type { DockRequest } from "../RightDock";

const POLL_MS = 1000;
/** Every request restarts a kernel that has stopped; one that cannot start is asked less often. */
const RETRY_MS = 5000;
const STORAGE_KEY = "tsunami_sci_library_tasks";

const KINDS = {
  sciBatchIngest: "batch_ingest",
  sciRadarScan: "radar_scan",
  sciCardExtract: "card_extract",
  sciCheck: "check",
  sciRebuild: "rebuild",
  sciEmbed: "embed",
} as const satisfies Record<string, SciLibraryTaskKind>;

export type LibraryTaskMethod = keyof typeof KINDS;

/** What starts a library task, and starts it again. */
export interface LibraryTaskRequest {
  method: LibraryTaskMethod;
  params: Record<string, unknown>;
}

export interface LibraryTask {
  /** The job ID; a placeholder until the Host has confirmed the start. */
  id: string;
  kind: SciLibraryTaskKind;
  /** Missing for a task that was started elsewhere, such as by the agent. */
  request?: LibraryTaskRequest;
  /** Waiting for the Host to confirm the start. */
  starting?: boolean;
  startError?: unknown;
  job?: SciJobRecord;
  /** The kernel was restarted and no longer knows the job. */
  interrupted?: boolean;
}

export type LibraryTaskState =
  | "starting"
  | "not_started"
  | "unknown"
  | "interrupted"
  | SciJobRecord["status"];

export function taskState(task: LibraryTask): LibraryTaskState {
  if (task.startError !== undefined) return "not_started";
  if (task.interrupted) return "interrupted";
  if (task.starting) return "starting";
  return task.job ? jobState(task.job) : "unknown";
}

function jobState(job: SciJobRecord): SciJobRecord["status"] {
  // It will not run any more, although the kernel only says so when its turn comes.
  return job.status === "queued" && job.cancel_requested
    ? "cancelled"
    : job.status;
}

const ACTIVE: readonly LibraryTaskState[] = [
  "starting",
  "unknown",
  "queued",
  "running",
];

export function isOver(task: LibraryTask): boolean {
  return !ACTIVE.includes(taskState(task));
}

interface RememberedTask {
  jobId: string;
  request: LibraryTaskRequest;
  ended: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMemory(): RememberedTask[] {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(stored)
      ? stored.filter(
          (entry): entry is RememberedTask =>
            isPlainObject(entry) &&
            typeof entry.jobId === "string" &&
            isPlainObject(entry.request) &&
            typeof entry.request.method === "string" &&
            entry.request.method in KINDS &&
            isPlainObject(entry.request.params),
        )
      : [];
  } catch {
    return [];
  }
}

function writeMemory(entries: RememberedTask[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Without storage, tasks are still found as long as the kernel knows them.
  }
}

/** Remember how a task was started, so that it can be picked up and started again later. */
export function rememberTask(jobId: string, request: LibraryTaskRequest): void {
  writeMemory([...readMemory(), { jobId, request, ended: false }]);
}

/** Once a task is known to have ended, a later restart of the kernel cannot have interrupted it. */
export function markTaskEnded(jobId: string): void {
  const entries = readMemory();
  if (entries.some((entry) => entry.jobId === jobId && !entry.ended))
    writeMemory(
      entries.map((entry) =>
        entry.jobId === jobId ? { ...entry, ended: true } : entry,
      ),
    );
}

export function forgetTask(jobId: string): void {
  writeMemory(readMemory().filter((entry) => entry.jobId !== jobId));
}

/** The remembered tasks that concern this project: its own and those on the global library. */
export function rememberedTasks(
  projectId: string | undefined,
): RememberedTask[] {
  return readMemory().filter(({ request }) => {
    const params = isPlainObject(request?.params) ? request.params : {};
    return params.scope !== "project" || params.projectId === projectId;
  });
}

/** A poll does not know of a cancellation that overtook it, nor does every phase count papers. */
function newerJob(
  previous: SciJobRecord | undefined,
  next: SciJobRecord,
): SciJobRecord {
  const { ingested, skipped, failed } = previous?.progress ?? {};
  return {
    ...next,
    cancel_requested: next.cancel_requested || previous?.cancel_requested,
    progress: { ingested, skipped, failed, ...next.progress },
  };
}

export interface LibraryTasks {
  tasks: LibraryTask[];
  /** The state of the running tasks cannot be read at the moment. */
  unreachable: boolean;
  start(request: LibraryTaskRequest): Promise<void>;
  cancel(task: LibraryTask): Promise<void>;
  dismiss(task: LibraryTask): void;
}

/**
 * Starts library tasks and follows them until they end. Tasks that run already are picked up,
 * whether they were started here before a reload or elsewhere. onLibraryChange is called whenever
 * a task has stored papers, and when it is over.
 */
export function useLibraryTasks(
  projectId: string | undefined,
  request: DockRequest,
  onLibraryChange: () => void,
): LibraryTasks {
  const [tasks, setTasks] = useState<LibraryTask[]>([]);
  const [listed, setListed] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  const latest = useRef({ tasks, onLibraryChange });
  latest.current = { tasks, onLibraryChange };

  useEffect(() => {
    setTasks(
      rememberedTasks(projectId).map((entry) => ({
        id: entry.jobId,
        kind: KINDS[entry.request.method],
        request: entry.request,
      })),
    );
    setListed(false);
  }, [projectId]);

  const ask = useCallback(
    async (
      method: "sciJobStatus" | "sciJobCancel",
      id: string,
      wanted: () => boolean,
    ) => {
      const change = (patch: (task: LibraryTask) => LibraryTask) =>
        setTasks((current) =>
          current.map((task) => (task.id === id ? patch(task) : task)),
        );
      try {
        const job = (await request(method, {
          ...(projectId ? { projectId } : {}),
          jobId: id,
        })) as SciJobRecord;
        if (!wanted()) return;
        const known = latest.current.tasks.find((task) => task.id === id)?.job;
        const ended = !ACTIVE.includes(jobState(job));
        if (ended) markTaskEnded(id);
        change((task) => ({ ...task, job: newerJob(task.job, job) }));
        if (
          ended ||
          (job.progress?.ingested ?? 0) > (known?.progress?.ingested ?? 0)
        )
          latest.current.onLibraryChange();
      } catch (error) {
        if (!String(error).includes("Unknown scientific job_id")) throw error;
        if (!wanted()) return;
        if (readMemory().some((entry) => entry.jobId === id && entry.ended)) {
          forgetTask(id);
          setTasks((current) => current.filter((task) => task.id !== id));
        } else {
          change((task) => ({ ...task, interrupted: true }));
          latest.current.onLibraryChange();
        }
      }
    },
    [projectId, request],
  );

  const followed = tasks
    .filter((task) => !task.starting && !isOver(task))
    .map((task) => task.id)
    .join(" ");
  useEffect(() => {
    const ids = followed.split(" ").filter(Boolean);
    if (listed && !ids.length) return;
    let stopped = false;
    let timer: number | undefined;
    const pickUp = async () => {
      const res = (await request("sciJobStatus", {
        ...(projectId ? { projectId } : {}),
        group: "library",
      })) as { jobs?: SciJobRecord[] } | undefined;
      if (stopped) return;
      const jobs = Array.isArray(res?.jobs) ? res.jobs : [];
      const running = jobs
        .map((job) => ({
          id: job.job_id,
          kind: job.kind as SciLibraryTaskKind,
          job,
        }))
        .filter((task) => !isOver(task))
        .reverse();
      setTasks((current) => [
        ...current,
        ...running.filter(({ id }) => !current.some((task) => task.id === id)),
      ]);
      setListed(true);
    };
    const follow = async () => {
      let pause = POLL_MS;
      try {
        await Promise.all([
          ...(listed ? [] : [pickUp()]),
          ...ids.map((id) => ask("sciJobStatus", id, () => !stopped)),
        ]);
        if (!stopped) setUnreachable(false);
      } catch {
        if (!stopped) setUnreachable(true);
        pause = RETRY_MS;
      }
      if (!stopped) timer = window.setTimeout(follow, pause);
    };
    void follow();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [followed, listed, projectId, request, ask]);

  const start = useCallback(
    async (taskRequest: LibraryTaskRequest) => {
      // A second click must not queue the same work again.
      const same = JSON.stringify(taskRequest);
      if (
        latest.current.tasks.some(
          (task) => !isOver(task) && JSON.stringify(task.request) === same,
        )
      )
        return;
      const kind = KINDS[taskRequest.method];
      const starting: LibraryTask = {
        id: `start-${crypto.randomUUID()}`,
        kind,
        request: taskRequest,
        starting: true,
      };
      // A new task replaces what earlier ones of its kind had to say.
      const outdated = (task: LibraryTask) =>
        task.kind === kind && isOver(task);
      for (const task of latest.current.tasks.filter(outdated))
        forgetTask(task.id);
      setTasks((current) => [
        ...current.filter((task) => !outdated(task)),
        starting,
      ]);
      try {
        const job = (await request(
          taskRequest.method,
          taskRequest.params,
        )) as SciJobRecord;
        rememberTask(job.job_id, taskRequest);
        setTasks((current) =>
          current
            .filter((task) => task.id !== job.job_id)
            .map((task) =>
              task.id === starting.id
                ? { id: job.job_id, kind, request: taskRequest, job }
                : task,
            ),
        );
      } catch (startError) {
        setTasks((current) =>
          current.map((task) =>
            task.id === starting.id
              ? { ...starting, starting: false, startError }
              : task,
          ),
        );
        // Without an answer it may run all the same; then the list has it.
        setListed(false);
      }
    },
    [request],
  );

  const cancel = useCallback(
    (task: LibraryTask) => ask("sciJobCancel", task.id, () => true),
    [ask],
  );

  const dismiss = useCallback((task: LibraryTask) => {
    forgetTask(task.id);
    setTasks((current) => current.filter((item) => item.id !== task.id));
  }, []);

  return { tasks, unreachable, start, cancel, dismiss };
}
