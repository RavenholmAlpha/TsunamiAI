import type {
  SciJobRecord,
  SciLibraryTaskKind,
} from "../../shared/sci-contracts.js";
import {
  SciRequestTimeoutError,
  type SciRuntimeManager,
} from "./sci-runtime.js";

const POLL_INTERVAL_MS = 1_000;

export interface LibraryTask {
  /** The task as it was queued. */
  job: SciJobRecord;
  /**
   * Resolves once the task is over and its end is announced, or with undefined if the Host stops
   * before that.
   */
  ended: Promise<SciJobRecord | undefined>;
}

/**
 * Start a long task on a library in the kernel and announce its end, however it ends. The
 * progress is only there to be asked for: what is announced is stored for good.
 */
export async function startLibraryTask(
  sci: SciRuntimeManager,
  kind: SciLibraryTaskKind,
  params: Record<string, unknown>,
  announce: (type: string, payload: Record<string, unknown>) => void,
): Promise<LibraryTask> {
  const job = await sci.call<SciJobRecord>("job_submit", { ...params, kind });
  const ended = followJob(sci, job).then((last) => {
    if (last) announceEnd(last, announce);
    return last;
  });
  return { job, ended };
}

/** A lost job has no end of its own: it can be started again and goes on from there. */
type FollowedJob = SciJobRecord & { lost?: boolean };

async function followJob(
  sci: SciRuntimeManager,
  job: SciJobRecord,
): Promise<FollowedJob | undefined> {
  let last: FollowedJob = job;
  while (last.status === "queued" || last.status === "running") {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, POLL_INTERVAL_MS).unref();
    });
    try {
      last = await sci.call<SciJobRecord>("job_status", {
        job_id: job.job_id,
      });
    } catch (error) {
      // The job is lost with the kernel, but a kernel that is slow to answer still has it.
      if (!(error instanceof SciRequestTimeoutError))
        last = {
          ...last,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          lost: true,
        };
    }
    if (sci.stopped) return undefined;
  }
  return last;
}

function announceEnd(
  job: FollowedJob,
  announce: (type: string, payload: Record<string, unknown>) => void,
): void {
  const { job_id: jobId, kind, status, result, error, lost } = job;
  if (result && kind === "batch_ingest")
    announce("sci.ingest.completed", {
      batch: true,
      jobId,
      kbScope: result.kb_scope,
      ingestedCount: result.ingested_count,
      skippedCount: result.skipped_count,
      failedCount: result.failed_count,
      blocksAdded: result.blocks_added,
      cardsCreated: result.cards_created,
      cancelled: result.cancelled,
    });
  if (result && kind === "radar_scan")
    announce("sci.radar.completed", {
      batchId: result.batch_id,
      kbScope: result.kb_scope,
    });
  announce("sci.task.finished", {
    jobId,
    kind,
    status,
    ...(error ? { error } : {}),
    ...(lost ? { lost } : {}),
  });
}
