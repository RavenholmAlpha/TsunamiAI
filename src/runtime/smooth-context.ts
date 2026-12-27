import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { samePath } from "./paths.js";
import {
  SMOOTH_PROJECTION_PHASES,
  type SmoothProjectionPhase,
} from "./smooth-projection.js";

/**
 * TSUNAMI's own per-session smooth context controller.
 *
 * Smooth mode never lets Engine rewrite its transcript. Engine keeps appending verbatim
 * turns to its own JSONL session; this controller decides how much of that
 * transcript a provider request still needs, publishes that decision in a small
 * state file, and the generated projection extension
 * (src/runtime/smooth-projection.ts) applies it at request time. The two
 * modules stay separate on purpose: this one owns when and what to summarize,
 * the projection owns how the request is rebuilt, and the only thing they share
 * is the state file.
 *
 * State file contract
 * -------------------
 * <dataDir>/smooth/<sessionId>.json holds exactly the shape the projection
 * accepts:
 *
 *   { "phase": "transition", "summary": "...", "cutoffTimestamp": 1727... }
 *
 * - "phase" is "global" or "transition" (SMOOTH_PROJECTION_PHASES).
 * - "summary" is the machine-generated text that replaces the frozen prefix.
 * - "cutoffTimestamp" is a millisecond epoch taken from Engine's own message
 *   timestamp (the number on the model message, not the ISO string on the
 *   entry), and it is the boundary of what the summary stands for. The
 *   projection treats it as coverage: it drops a message only when that message
 *   is provably older than the boundary, and it drops a turn only when every
 *   message inside it is. Two consequences shape the choice of boundary:
 *   it is exclusive, meaning exactly one millisecond below the oldest message
 *   that stays in the request, so no kept message is ever claimed as covered
 *   even when several turns share a millisecond; and it is closed, meaning
 *   every message the boundary may drop is covered either by the previous
 *   summary or by this round's prefix, never by neither.
 *
 * About the one millisecond. The projection documents coverage as "strictly
 * older than cutoffTimestamp", so the boundary a turn should publish for itself
 * is that turn's own timestamp. The controller publishes one millisecond below
 * it instead. The cost is at most one millisecond of already-summarized content
 * staying verbatim; the gain is that the state stays honest if coverage is ever
 * read inclusively, because then the boundary would otherwise claim the very
 * message that has to stay. With equal-timestamp turns the reverse direction is
 * covered as well: a message at or above the boundary is never dropped, so an
 * equal-millisecond neighbour can only be duplicated, never lost, and the
 * closure rule keeps the drop direction honest.
 *
 * Wiring rule: SmoothProjectionOptions.windowTurns is a ceiling on the
 * unsummarized region, and it is not a trim instruction. The projection itself
 * keeps every unsummarized turn whatever the ceiling says, and the adapter's
 * preflight fails the run closed when the ceiling is exceeded. Pass this
 * controller's keepTurns as windowTurns, or keepTurns + 1 to leave room for one
 * turn that arrives between two rounds. keepTurns above windowTurns would leave
 * smooth mode failing the preflight instead of compacting.
 *
 * The controller always publishes phase "transition". It never publishes
 * "global" on its own: "global" asserts that the summary covers everything the
 * window drops, including turns that do not exist yet, and this controller
 * cannot prove that. A host may hand-author a "global" state; the controller
 * adopts its summary and treats its coverage as unknown. Extra fields in the
 * file are diagnostics the projection ignores.
 *
 * What one round does
 * -------------------
 * 1. Read Engine's authoritative JSONL for the session and find the active branch:
 *    the last entry, then parentId back to the root.
 * 2. Estimate the request the projection would produce (summary plus every
 *    message after the current cutoff), in characters; tokens are
 *    ceil(chars / 4). The number is marked as an estimate everywhere it
 *    appears, because that is what it is. It counts only the transcript
 *    TSUNAMI owns, so a trigger budget taken from a context window has to leave
 *    room for Engine's system prompt and tool declarations.
 * 3. When the estimate crosses the trigger budget, freeze the complete turns
 *    between the covered cutoff and the new one, keeping the most recent
 *    keepTurns turns verbatim. A turn whose tool call is only answered inside
 *    the retained window is retained as well, so a call and its result never end
 *    up on opposite sides of the cutoff.
 * 4. Summarize that frozen prefix in the background through the injected
 *    summarize(snapshot, signal) function. No Engine process is involved and the
 *    foreground turn is never blocked.
 * 5. On success, merge the previous summary with the new part, re-read the
 *    branch, prove the frozen prefix is unchanged (snapshot hash) and that the
 *    round is still the current generation, then atomically replace the state
 *    file. Messages appended after the frozen prefix are never part of the
 *    summary, so they stay verbatim in the next request.
 *
 * Which transcript is read
 * ------------------------
 * The branch comes from the JSONL file this session is writing, and the
 * controller fails closed when it cannot prove which file that is:
 * - a file whose recorded cwd is not the project root belongs to a session that
 *   merely reused the id (Engine starts a new file when it is launched from another
 *   root), so it is refused as "session-file-unreadable" and never summarized;
 * - two files that both carry the id and the project root are refused instead
 *   of being picked by name or write time.
 * Both report the same reason, "session-file-unreadable", because in both cases
 * this session's transcript cannot be proven; the detail names the files and the
 * root it expected. Both are reported on the event callback and kept in
 * getStatus().lastSkip. Reading the wrong transcript would publish coverage of
 * history this session never had, which is worse than not compacting at all.
 *
 * Trigger budget
 * --------------
 * There is no built-in token default, because no fixed number is safe for every
 * model: 96k would never fire on a 32k window and would fire far too late on a
 * small one. The host either passes a budget (triggerTokens) or the window it
 * wants a conservative budget derived from (contextWindow, outputReserve,
 * triggerRatio). triggerTokens may also be a function, which is read at every
 * evaluation, so a host that switches provider or model mid-session can follow
 * it without rebuilding the controller. A budget that is not a positive number
 * is reported as the failure "trigger-unavailable" and no round runs.
 *
 * Cancellation
 * ------------
 * stop() marks the round cancelled before it aborts the signal, so a summarizer
 * that rejects with its own cancellation error at the same moment is still
 * treated as a cancellation: the round reports a discarded event and never
 * becomes a failure, never degrades smooth mode, and never writes a state file.
 *
 * Failures
 * --------
 * A failed round (timeout, thrown, empty text, oversized merge, changed prefix,
 * unwritable state) writes nothing. Smooth mode must not publish a summary that
 * does not cover everything the projection would drop, and it must not answer a
 * failure by replaying the whole history without a budget. The controller
 * reports the reason on the event callback and in getStatus(), stops scheduling
 * rounds of its own accord, and leaves the decision to the upper layer: retry,
 * keep the previous state file, or move the session back to native context.
 * start() re-arms a degraded controller.
 *
 * Concurrency
 * -----------
 * One round per controller at a time. The budget uses a real setTimeout and
 * aborts the injected signal, so a summarizer that owns a network call can stop
 * it. A result that arrives after a timeout, after stop(), or after a newer
 * round started is discarded by generation and by snapshot hash.
 *
 * Public API (Host wiring)
 * ------------------------
 * - new SmoothContextController(options)
 * - await start()            resume the state file, clear a previous failure
 * - await prepareForTurn()   before sending a turn; never blocks that turn
 * - await onTurnSettled()    after a turn settles; the preferred trigger
 * - await stop()             abort the in-flight round and disarm
 * - getStatus()              synchronous snapshot, never touches the disk
 * - await waitForIdle()      resolve once no round is in flight
 * The host passes getStatus().stateFile into SmoothProjectionOptions.stateFile
 * so both layers agree on one file.
 */

/** Phase names the state file may declare. */
export type SmoothPhase = SmoothProjectionPhase;

/** Default number of complete turns kept verbatim after the bridge. */
export const SMOOTH_DEFAULT_KEEP_TURNS = 4;

/** Default tokens reserved for the answer when the trigger is derived. */
export const SMOOTH_DEFAULT_OUTPUT_RESERVE = 8_192;

/**
 * Default share of the usable window the trigger may consume when it is derived
 * from a context window. Below 1 on purpose: the estimate counts only the
 * transcript TSUNAMI owns, not Engine's system prompt or tool declarations.
 */
export const SMOOTH_DEFAULT_TRIGGER_RATIO = 0.6;

/** Default budget for one background summarization round. */
export const SMOOTH_DEFAULT_SUMMARY_TIMEOUT_MS = 120_000;

/**
 * Extra validity for a provisional pending window after the round's own
 * timeout. The controller releases the window as soon as the round ends, so
 * this slack only covers a process that died without releasing it: after it the
 * projection stops honouring the pending block and the frozen prefix returns to
 * the request verbatim instead of staying out of it forever.
 */
export const SMOOTH_PENDING_SLACK_MS = 15_000;

// Written as characters so this module carries no escape sequences.
const LINE_BREAK = String.fromCharCode(10);
const CARRIAGE_RETURN = String.fromCharCode(13);
const HASH_FIELD = String.fromCharCode(0);
const HASH_ENTRY = String.fromCharCode(1);

/** The cutoff is exclusive: one millisecond below the first kept message. */
const MILLISECOND = 1;

/**
 * Separator between the summary kept from an earlier round and the part added
 * by the current one. Plain text on purpose: the projection scrubs tag-shaped
 * text out of a summary, so a summary must not contain angle-bracket tags.
 */
export const SMOOTH_SUMMARY_MERGE_SEPARATOR =
  LINE_BREAK +
  LINE_BREAK +
  "[Summary of the messages that followed]" +
  LINE_BREAK +
  LINE_BREAK;

/** Model-visible role of one branch entry, as the projection models it. */
export type SmoothEntryRole =
  | "system"
  | "user"
  | "assistant"
  | "toolResult"
  | "custom"
  | "bashExecution"
  | "branchSummary"
  | "compactionSummary"
  | "other";

/**
 * Roles that start a new segment. Mirrors the projection's own segment roles, so
 * a cutoff chosen here lands on the boundary the projection computes. The other
 * kind of segment start - one tool cycle beginning right after a tool result -
 * lives in computeTurns(), because it needs the neighbouring entry.
 */
const TURN_START_ROLES = new Set<SmoothEntryRole>([
  "user",
  "bashExecution",
  "custom",
  "branchSummary",
  "compactionSummary",
]);

const KNOWN_ROLES = new Set<string>([
  "system",
  "user",
  "assistant",
  "toolResult",
  "custom",
  "bashExecution",
  "branchSummary",
  "compactionSummary",
]);

const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** One entry of Engine's active branch, reduced to what summarization needs. */
export interface SmoothBranchEntry {
  /** Engine entry id, unique inside the session file. */
  id: string;
  /** Engine entry type: "message", "compaction", "branch_summary", ... */
  type: string;
  /** Model-visible role. State-only entries are dropped before this point. */
  role: SmoothEntryRole;
  /** Millisecond epoch from the model message, or null when Engine has none. */
  timestamp: number | null;
  /** Plain text of the entry. Empty for system messages, which are replayed. */
  text: string;
  /** text.length, kept so estimates never re-render an entry. */
  chars: number;
  /** Tool call ids this entry makes (assistant messages only). */
  toolCallIds: string[];
  /** Tool call id this entry answers (tool results only). */
  toolResultId: string | null;
}

/** Character-based estimate of one projected request. */
export interface SmoothContextEstimate {
  /** Estimated characters of the summary plus the messages kept verbatim. */
  chars: number;
  /** ceil(chars / 4). */
  tokens: number;
  /** Always true. TSUNAMI never presents this number as a measurement. */
  estimated: true;
}

/** Everything one summarization round is allowed to see. */
export interface SmoothSummarizeSnapshot {
  sessionId: string;
  /** Monotonic round counter; a result from an older generation is discarded. */
  generation: number;
  /** sha256 over the frozen entries, re-checked when the result arrives. */
  hash: string;
  /** The controller only ever asks for a cutoff-based summary. */
  phase: "transition";
  /** Becomes the state file's cutoffTimestamp when the round succeeds. */
  cutoffTimestamp: number;
  /** Entry the projection must keep verbatim: the first retained turn. */
  cutoffEntryId: string;
  /** Last entry of the frozen prefix, that is the last complete frozen turn. */
  lastFrozenEntryId: string;
  /** Complete turns inside the frozen prefix. */
  frozenTurns: number;
  /** Turns the projection keeps verbatim after the cutoff. */
  retainedTurns: number;
  /** The frozen prefix, chronological. */
  entries: SmoothBranchEntry[];
  /** The same entries rendered as a transcript, ready to be prompted with. */
  text: string;
  /** Summary currently published, or an empty string on the first round. */
  previousSummary: string;
  /** Estimated size of the frozen prefix alone. */
  estimate: SmoothContextEstimate;
}

/**
 * The injected summarizer. It runs in the background, receives an abort signal
 * wired to the round's real timeout and to stop(), and returns the summary
 * text. It must not touch Engine: it is a plain async function of the snapshot.
 */
export type SmoothSummarizer = (
  snapshot: SmoothSummarizeSnapshot,
  signal: AbortSignal,
) => Promise<string>;

/** Why the controller did not start a round. */
export type SmoothSkipReason =
  | "below-trigger"
  | "retained-window-covers-transcript"
  | "prefix-unchanged"
  | "tool-pair-unsplittable"
  | "cutoff-timestamp-unavailable"
  | "session-file-missing"
  | "session-file-unreadable"
  | "session-branch-empty"
  | "already-running"
  | "degraded"
  | "stopped";

/** Why a round failed. Every one of them is reported to the host. */
export type SmoothFailureReason =
  | "summarize-failed"
  | "timeout"
  | "empty-summary"
  | "summary-too-large"
  | "state-write-failed"
  | "state-unreadable"
  | "trigger-unavailable";

/**
 * The trigger budget: a number, or a function read at every evaluation so a
 * host can follow the provider or model that is actually selected.
 */
export type SmoothTriggerBudget = number | (() => number);

/** Which entry point asked for the trigger evaluation. */
export type SmoothEvaluateSource = "prepare" | "settled" | "step";

/** Events the controller reports. They never carry the summary text itself. */
export type SmoothContextEvent =
  | {
      kind: "started";
      sessionId: string;
      resumed: boolean;
      phase: SmoothPhase | null;
      cutoffTimestamp: number | null;
      summaryChars: number;
    }
  | {
      kind: "triggered";
      source: SmoothEvaluateSource;
      generation: number;
      cutoffTimestamp: number;
      frozenTurns: number;
      retainedTurns: number;
      estimate: SmoothContextEstimate;
      /** Deadline of the provisional window, or null when none was published. */
      pendingUntil: number | null;
      /** False when the provisional window could not be written to disk. */
      pendingPublished: boolean;
    }
  | {
      kind: "summarized";
      source: SmoothEvaluateSource;
      generation: number;
      cutoffTimestamp: number;
      summaryChars: number;
      /** True when an earlier summary was merged into this one. */
      accumulated: boolean;
      estimate: SmoothContextEstimate;
    }
  | {
      kind: "skipped";
      source: SmoothEvaluateSource;
      reason: SmoothSkipReason;
      detail: string;
    }
  | {
      kind: "failed";
      source: SmoothEvaluateSource | "resume";
      generation: number;
      reason: SmoothFailureReason;
      detail: string;
      /** True when the controller stopped scheduling rounds by itself. */
      degraded: boolean;
    }
  | {
      kind: "discarded";
      generation: number;
      reason: "stale-result" | "cancelled";
      detail: string;
    }
  | { kind: "stopped"; sessionId: string; pending: boolean };

/** A failure the host is expected to look at. */
export interface SmoothFailure {
  reason: SmoothFailureReason;
  detail: string;
  at: number;
}

/**
 * The most recent evaluation that started no round. It is reported in the
 * status as well as on the event callback, so a fail-closed read such as an
 * unreadable or ambiguous session file cannot be missed by a host that only
 * polls the status.
 */
export interface SmoothSkip {
  reason: SmoothSkipReason;
  detail: string;
  at: number;
}

/** Synchronous view of the controller, safe to poll from a Host. */
export interface SmoothContextStatus {
  sessionId: string;
  /** Path of the state file the projection must be pointed at. */
  stateFile: string;
  /** Engine JSONL the last evaluation read, or null when none was found. */
  sessionFile: string | null;
  /** Phase currently published, or null before the first successful round. */
  phase: SmoothPhase | null;
  cutoffTimestamp: number | null;
  summaryChars: number;
  /** Estimated size of the next projected request. */
  estimate: SmoothContextEstimate;
  /** Budget the last evaluation compared the estimate against. */
  triggerTokens: number;
  keepTurns: number;
  /** True while a background round is in flight. */
  pending: boolean;
  /** Deadline of the provisional window a running round published, or null. */
  pendingUntil: number | null;
  /** Generation of the round that owns the provisional window, or null. */
  pendingEpoch: number | null;
  /** Generation counter; the last round that ran is generation. */
  generation: number;
  completedRounds: number;
  /** True after a failure, until the host calls start() again or the next attempt begins. */
  degraded: boolean;
  failure: SmoothFailure | null;
  /** Most recent skipped evaluation, or null when none was skipped yet. */
  lastSkip: SmoothSkip | null;
  stopped: boolean;
  started: boolean;
}

/** Options every smooth controller needs, whatever its trigger budget is. */
export interface SmoothContextCommonOptions {
  /** TSUNAMI data dir; the state file lives in <dataDir>/smooth/. */
  dataDir: string;
  /** TSUNAMI session id; also the state file name. */
  sessionId: string;
  /** Injected background summarizer. No Engine process, no foreground work. */
  summarize: SmoothSummarizer;
  /**
   * Directory holding Engine's JSONL session files. Defaults to
   * <dataDir>/engine/<sessionId>/sessions, which is where the agent engine points
   * the adapter.
   */
  sessionDir?: string;
  /** Project cwd; used to disambiguate files that carry the same session id. */
  cwd?: string;
  /**
   * Complete segments kept verbatim after the cutoff: a user turn, or one tool
   * cycle of an agentic loop. At least 1. Keep it at or
   * below the projection's windowTurns: that ceiling is enforced by the
   * adapter's preflight, which fails the run closed rather than trimming, so a
   * larger value here would leave smooth mode failing instead of compacting.
   */
  keepTurns?: number;
  /** Tokens reserved for the answer and Engine's own overhead. Default 8192. */
  outputReserve?: number;
  /** Share of the usable window the trigger may use. Default 0.6, in (0, 1). */
  triggerRatio?: number;
  /** Budget for one round, enforced with a real setTimeout. */
  summaryTimeoutMs?: number;
  /**
   * How long after a failed round the next one may begin. Twice as long after each further failure.
   * Unset means never: only start() re-arms the controller.
   */
  retryAfterMs?: number;
  /**
   * Optional cap on the merged summary. Undefined means no cap: the controller
   * never truncates a summary, because truncating silently hides messages the
   * projection no longer sends. Above the cap the round fails and the host
   * decides.
   */
  maxSummaryChars?: number;
  /** State transition callback. Exceptions thrown here are swallowed. */
  onEvent?: (event: SmoothContextEvent) => void;
  /** Clock, injectable for deterministic diagnostics. */
  now?: () => number;
}

/**
 * The options a controller needs. A trigger budget is part of the type on
 * purpose, so a host cannot wire smooth mode without deciding one: either pass
 * a budget, or pass the context window it should be derived from. No fixed
 * token default is safe, because a budget that never fires on a large model
 * fires far too late on a small one.
 */
export type SmoothContextOptions = SmoothContextCommonOptions &
  (
    | {
        /**
         * Estimated-token trigger budget. Read at every evaluation, so a
         * function form follows a provider or model switch without rebuilding
         * the controller.
         */
        triggerTokens: SmoothTriggerBudget;
        /** Optional; used for diagnostics only when triggerTokens is set. */
        contextWindow?: number;
      }
    | {
        triggerTokens?: undefined;
        /**
         * Provider context window, used to derive the budget:
         * floor((contextWindow - outputReserve) * triggerRatio).
         */
        contextWindow: number;
      }
  );

/**
 * The provisional window a running round publishes next to the checkpoint.
 *
 * A round that froze a prefix is still summarizing it, and the foreground must
 * not wait for that: this block licenses the projection to show only the most
 * recent windowTurns complete turns while the summary lands. The frozen prefix
 * is never lost - Engine's session ledger still holds it - and the block stops
 * licensing anything once its deadline passes or the controller releases it.
 */
export interface SmoothStateFilePending {
  /** Round generation that froze this prefix; a late publish carries an older one. */
  epoch: number;
  /** Boundary of the frozen prefix: messages at or below it wait for the summary. */
  cutoffTimestamp: number;
  /** Complete turns the foreground keeps verbatim in the meantime. */
  windowTurns: number;
  /** Entry that ends the frozen prefix, that is the first retained turn. */
  cutoffEntryId: string;
  startedAt: number;
  /** After this instant the projection stops honouring the provisional window. */
  deadline: number;
  /** Set by a round that began during a run: the request keeps the frozen prefix meanwhile. */
  duringRun?: true;
}

/** The state file, as written by this controller. */
export interface SmoothStateFile {
  phase: SmoothPhase;
  summary: string;
  /** Coverage boundary of `summary`; absent until the first round succeeds. */
  cutoffTimestamp?: number;
  /** Present only while a round is running and its prefix is still unfrozen. */
  pending?: SmoothStateFilePending;
  /** Diagnostics; the projection ignores everything below this line. */
  sessionId: string;
  cutoffEntryId?: string;
  generation: number;
  updatedAt: string;
}

/** Path of the smooth state file for one session. */
export function smoothStateFile(dataDir: string, sessionId: string): string {
  return join(resolve(dataDir), "smooth", sessionId + ".json");
}

/** Tokens from characters: Engine's own chars/4 rule, rounded up. */
export function estimateSmoothTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4);
}

/**
 * Merge the summary kept from an earlier round with the newly summarized part.
 * Deterministic and lossless: nothing is dropped, reordered or truncated, and
 * the earlier text stays first so the result reads chronologically.
 */
export function mergeSmoothSummaries(
  previous: string,
  addition: string,
): string {
  const head = previous.trim();
  const tail = addition.trim();
  if (head.length === 0) return tail;
  if (tail.length === 0) return head;
  return head + SMOOTH_SUMMARY_MERGE_SEPARATOR + tail;
}

// ---------------------------------------------------------------------------
// Frozen prefix planning (pure)
// ---------------------------------------------------------------------------

export interface SmoothRoundRequest {
  /** Active branch, chronological. */
  entries: SmoothBranchEntry[];
  /** Complete turns kept verbatim after the new cutoff. At least 1. */
  keepTurns: number;
  /**
   * Cutoff currently published, or null before the first round. Messages at or
   * below it are the ones the published summary stands for.
   */
  coveredCutoff: number | null;
}

export interface SmoothRoundPlan {
  /** One millisecond below the oldest message the projection keeps. */
  cutoffTimestamp: number;
  cutoffEntryId: string;
  firstFrozenEntryId: string;
  lastFrozenEntryId: string;
  /** Complete turns about to be summarized, chronological. */
  frozen: SmoothBranchEntry[];
  frozenTurns: number;
  retainedTurns: number;
}

export type SmoothRoundDecision =
  | { ok: true; plan: SmoothRoundPlan }
  | { ok: false; reason: SmoothSkipReason; detail: string };

interface SmoothTurn {
  /** Index of the turn's first entry. */
  start: number;
  /** Index one past the turn's last entry. */
  end: number;
}

function computeTurns(entries: SmoothBranchEntry[]): SmoothTurn[] {
  const starts: number[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const startsToolCycle =
      entry?.role === "assistant" &&
      entry.toolCallIds.length > 0 &&
      entries[index - 1]?.role === "toolResult";
    if (entry && (TURN_START_ROLES.has(entry.role) || startsToolCycle))
      starts.push(index);
  }
  const turns: SmoothTurn[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index];
    if (start === undefined) continue;
    turns.push({ start, end: starts[index + 1] ?? entries.length });
  }
  return turns;
}

/** Tool calls made inside the frozen prefix that are answered afterwards. */
function splitCalls(
  frozen: SmoothBranchEntry[],
  later: SmoothBranchEntry[],
): string[] {
  const laterResults = new Set<string>();
  for (const entry of later) {
    if (entry.toolResultId !== null) laterResults.add(entry.toolResultId);
  }
  const split: string[] = [];
  for (const entry of frozen) {
    for (const id of entry.toolCallIds) {
      if (laterResults.has(id)) split.push(id);
    }
  }
  return split;
}

/**
 * Cutoff that keeps every message of the retained region strictly newer than
 * itself. The projection drops a message when its timestamp is at or below the
 * cutoff, so one millisecond below the oldest retained message is the newest
 * boundary that cannot claim coverage of a message that is still in the
 * request. System messages are exempt: the projection never drops them, so they
 * must not drag the boundary back.
 */
function coverageCutoff(
  entries: SmoothBranchEntry[],
  retainedStart: number,
): number | null {
  let cutoff: number | null = null;
  for (let index = retainedStart; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry || entry.role === "system") continue;
    if (entry.timestamp === null) continue;
    const candidate = entry.timestamp - MILLISECOND;
    if (cutoff === null || candidate < cutoff) cutoff = candidate;
  }
  return cutoff;
}

/**
 * Move the prefix start back to the first message the new cutoff may drop that
 * the previous summary does not already cover. A turn can start before the
 * covered cutoff and keep emitting after it (an interrupted tool result, a
 * message appended out of order); its messages would then belong to neither the
 * old summary nor the new prefix, and the projection would drop them unproven.
 */
function closureStart(
  entries: SmoothBranchEntry[],
  frozenStart: number,
  coveredCutoff: number | null,
  cutoff: number,
): number {
  if (coveredCutoff === null) return 0;
  for (let index = 0; index < frozenStart; index += 1) {
    const entry = entries[index];
    if (!entry || entry.role === "system") continue;
    if (entry.timestamp === null) continue;
    if (entry.timestamp > coveredCutoff && entry.timestamp <= cutoff)
      return index;
  }
  return frozenStart;
}

function unsplittableDecision(): SmoothRoundDecision {
  return {
    ok: false,
    reason: "tool-pair-unsplittable",
    detail: "every candidate prefix would split a tool call from its result",
  };
}

function buildPlan(
  request: SmoothRoundRequest,
  turns: SmoothTurn[],
  boundaryTurn: number,
  frozenStart: number,
  cutoffTimestamp: number,
): SmoothRoundDecision {
  const entries = request.entries;
  const boundary = turns[boundaryTurn];
  if (!boundary) return unsplittableDecision();
  const cutoffEntry = entries[boundary.start];
  const frozen = entries.slice(frozenStart, boundary.start);
  const firstFrozen = frozen[0];
  const lastFrozen = frozen[frozen.length - 1];
  if (!cutoffEntry || !firstFrozen || !lastFrozen)
    return {
      ok: false,
      reason: "prefix-unchanged",
      detail: "the frozen prefix is empty",
    };
  let frozenTurns = 0;
  for (const turn of turns) {
    if (turn.start >= frozenStart && turn.start < boundary.start)
      frozenTurns += 1;
  }
  return {
    ok: true,
    plan: {
      cutoffTimestamp,
      cutoffEntryId: cutoffEntry.id,
      firstFrozenEntryId: firstFrozen.id,
      lastFrozenEntryId: lastFrozen.id,
      frozen,
      frozenTurns,
      retainedTurns: turns.length - boundaryTurn,
    },
  };
}

/**
 * Decide which complete turns one round may freeze.
 *
 * The prefix ends on a turn boundary and consists of turns that are already
 * over, while the most recent keepTurns turns stay verbatim. Three rules keep
 * the published cutoff honest, and each of them is a claim the projection
 * checks from the other side:
 *
 * 1. Exclusive boundary. The cutoff is one millisecond below the oldest message
 *    that stays in the request, never the timestamp of a message that stays.
 *    The projection drops a message at or below the cutoff, so a boundary that
 *    sat on a kept message would drop it whenever the rest of its turn carried
 *    nothing newer, and equal-timestamp turns would become ambiguous.
 * 2. Coverage closure. Every message the new cutoff may drop must be either
 *    covered by the previous summary (timestamp at or below coveredCutoff) or
 *    inside this round's prefix; the prefix start moves back to the first
 *    message that would otherwise fall in neither.
 * 3. Pairing. A turn whose tool call is answered inside the kept window is kept
 *    as well, so no call and its result end up on opposite sides of the
 *    boundary.
 */
export function planSmoothRound(
  request: SmoothRoundRequest,
): SmoothRoundDecision {
  const entries = request.entries;
  const keepTurns = Math.max(1, Math.floor(request.keepTurns));
  const turns = computeTurns(entries);
  if (turns.length === 0)
    return {
      ok: false,
      reason: "session-branch-empty",
      detail: "the active branch has no turn to anchor a cutoff on",
    };
  let boundaryTurn = turns.length - keepTurns;
  if (boundaryTurn <= 0)
    return {
      ok: false,
      reason: "retained-window-covers-transcript",
      detail:
        "keeping " +
        String(keepTurns) +
        " turns already covers the whole branch, so no complete prefix can be frozen",
    };

  let firstFrozenTurn = 0;
  if (request.coveredCutoff !== null) {
    const covered = request.coveredCutoff;
    firstFrozenTurn = turns.findIndex((turn) => {
      const timestamp = entries[turn.start]?.timestamp;
      return (
        timestamp !== null && timestamp !== undefined && timestamp >= covered
      );
    });
    if (firstFrozenTurn < 0)
      return {
        ok: false,
        reason: "prefix-unchanged",
        detail: "every turn starts before the covered cutoff",
      };
  }

  if (boundaryTurn <= firstFrozenTurn)
    return {
      ok: false,
      reason: "prefix-unchanged",
      detail: "nothing sits between the covered cutoff and the retained window",
    };

  let frozenStart = turns[firstFrozenTurn]?.start ?? 0;
  for (let guard = 0; guard <= turns.length + 1; guard += 1) {
    const boundaryStart = turns[boundaryTurn]?.start;
    if (boundaryStart === undefined || boundaryStart <= frozenStart)
      return unsplittableDecision();
    const cutoffTimestamp = coverageCutoff(entries, boundaryStart);
    if (cutoffTimestamp === null)
      return {
        ok: false,
        reason: "cutoff-timestamp-unavailable",
        detail:
          "the retained turns carry no millisecond timestamp, so the projection could not honour a cutoff",
      };
    if (
      request.coveredCutoff !== null &&
      cutoffTimestamp <= request.coveredCutoff
    )
      return {
        ok: false,
        reason: "prefix-unchanged",
        detail: "the new cutoff would not move past the covered one",
      };
    const start = closureStart(
      entries,
      frozenStart,
      request.coveredCutoff,
      cutoffTimestamp,
    );
    const split = splitCalls(
      entries.slice(start, boundaryStart),
      entries.slice(boundaryStart),
    );
    if (split.length === 0) {
      frozenStart = start;
      return buildPlan(
        request,
        turns,
        boundaryTurn,
        frozenStart,
        cutoffTimestamp,
      );
    }
    // Keep the turn that made the split call and plan again.
    boundaryTurn -= 1;
  }
  return unsplittableDecision();
}

// ---------------------------------------------------------------------------
// Engine JSONL reading
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** Drop a trailing carriage return without pulling a regex escape in here. */
function trimLineEnding(line: string): string {
  return line.endsWith(CARRIAGE_RETURN) ? line.slice(0, -1) : line;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (typeof block.text === "string") parts.push(block.text);
    else if (typeof block.thinking === "string") parts.push(block.thinking);
    else if (block.type === "image") parts.push("[image]");
    else if (block.type === "toolCall")
      parts.push(
        "[tool call " +
          String(block.name ?? "unknown") +
          " " +
          safeJson(block.arguments ?? {}) +
          "]",
      );
  }
  return parts.join(LINE_BREAK);
}

function roleOfEntry(record: Record<string, unknown>): SmoothEntryRole {
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "compaction") return "compactionSummary";
  if (type === "branch_summary") return "branchSummary";
  if (type === "custom_message") return "custom";
  if (type !== "message") return "other";
  const message = record.message;
  if (!isRecord(message) || typeof message.role !== "string") return "other";
  return KNOWN_ROLES.has(message.role)
    ? (message.role as SmoothEntryRole)
    : "other";
}

function timestampOfEntry(record: Record<string, unknown>): number | null {
  const message = record.message;
  if (
    isRecord(message) &&
    typeof message.timestamp === "number" &&
    Number.isFinite(message.timestamp)
  )
    return message.timestamp;
  if (typeof record.timestamp === "number" && Number.isFinite(record.timestamp))
    return record.timestamp;
  if (typeof record.timestamp === "string") {
    const parsed = Date.parse(record.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function entryText(
  record: Record<string, unknown>,
  role: SmoothEntryRole,
): string {
  // System messages are replayed by the projection and never summarized, so the
  // summary must not claim to represent them.
  if (role === "system") return "";
  if (role === "compactionSummary" || role === "branchSummary")
    return typeof record.summary === "string" ? record.summary : "";
  if (record.type === "custom_message") return textOfContent(record.content);
  const message = record.message;
  if (!isRecord(message)) return "";
  if (role === "bashExecution")
    return (
      String(message.command ?? "") +
      (message.output === undefined ? "" : LINE_BREAK + String(message.output))
    );
  return textOfContent(message.content);
}

function toolCallIdsOfEntry(record: Record<string, unknown>): string[] {
  const message = record.message;
  if (!isRecord(message) || !Array.isArray(message.content)) return [];
  const ids: string[] = [];
  for (const block of message.content) {
    if (
      isRecord(block) &&
      block.type === "toolCall" &&
      typeof block.id === "string"
    )
      ids.push(block.id);
  }
  return ids;
}

function toolResultIdOfEntry(record: Record<string, unknown>): string | null {
  const message = record.message;
  if (!isRecord(message)) return null;
  return typeof message.toolCallId === "string" ? message.toolCallId : null;
}

interface ParsedSession {
  header: Record<string, unknown>;
  /** Active branch, chronological, content-bearing entries only. */
  entries: SmoothBranchEntry[];
}

function parseSession(raw: string): ParsedSession | null {
  let header: Record<string, unknown> | undefined;
  const records: Record<string, unknown>[] = [];
  for (const rawLine of raw.split(LINE_BREAK)) {
    const line = trimLineEnding(rawLine);
    if (line.trim().length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Engine appends line by line, so the tail can be half-written: stop there
      // instead of failing the whole read.
      break;
    }
    if (!isRecord(parsed)) break;
    if (!header) {
      header = parsed;
      continue;
    }
    records.push(parsed);
  }
  if (!header || header.type !== "session") return null;

  const byId = new Map<string, Record<string, unknown>>();
  for (const record of records) {
    if (typeof record.id === "string") byId.set(record.id, record);
  }
  const branch: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let cursor: unknown = records[records.length - 1]?.id;
  while (typeof cursor === "string" && byId.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    const record = byId.get(cursor);
    if (!record) break;
    branch.push(record);
    cursor = record.parentId;
  }
  branch.reverse();

  const edits = new Map<string, { content?: unknown } | null>();
  for (const record of branch) {
    if (record.type !== "context_edit" || typeof record.targetId !== "string")
      continue;
    const replacement = record.replacement;
    edits.set(
      record.targetId,
      isRecord(replacement) ? { content: replacement.content } : null,
    );
  }

  const entries: SmoothBranchEntry[] = [];
  for (const record of branch) {
    const role = roleOfEntry(record);
    if (role === "other") continue;
    const id = typeof record.id === "string" ? record.id : "";
    if (id.length === 0) continue;
    let text = entryText(record, role);
    const edit = edits.get(id);
    if (edit === null) text = "";
    else if (edit && edit.content !== undefined)
      text = textOfContent(edit.content);
    entries.push({
      id,
      type: typeof record.type === "string" ? record.type : "message",
      role,
      timestamp: timestampOfEntry(record),
      text,
      chars: text.length,
      toolCallIds: role === "assistant" ? toolCallIdsOfEntry(record) : [],
      toolResultId: role === "toolResult" ? toolResultIdOfEntry(record) : null,
    });
  }
  return { header, entries };
}

/** sha256 over the frozen entries: the identity of one snapshot. */
function hashEntries(entries: SmoothBranchEntry[]): string {
  const hash = createHash("sha256");
  for (const entry of entries) {
    hash.update(entry.id);
    hash.update(HASH_FIELD);
    hash.update(entry.type);
    hash.update(HASH_FIELD);
    hash.update(entry.role);
    hash.update(HASH_FIELD);
    hash.update(String(entry.timestamp ?? ""));
    hash.update(HASH_FIELD);
    hash.update(entry.text);
    hash.update(HASH_ENTRY);
  }
  return hash.digest("hex");
}

function renderTranscript(entries: SmoothBranchEntry[]): string {
  return entries
    .map((entry) => "[" + entry.role + "] " + entry.text)
    .join(LINE_BREAK + LINE_BREAK);
}

type BranchRead =
  | { ok: true; file: string; entries: SmoothBranchEntry[] }
  | { ok: false; reason: SmoothSkipReason; detail: string };

interface ActiveRound {
  generation: number;
  controller: AbortController;
  timer: NodeJS.Timeout | undefined;
  timedOut: boolean;
  /** Set by stop() before it aborts, so the round knows it was cancelled. */
  cancelled: boolean;
  promise: Promise<void>;
  /** Deadline of the provisional window this round published, or null. */
  pendingDeadline: number | null;
}

type RoundOutcome =
  | { ok: true; text: string }
  | {
      ok: false;
      reason: "summarize-failed" | "timeout" | "aborted";
      detail: string;
    };

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return safeJson(error) || "unknown error";
}

/**
 * Resolve the trigger budget once. A number is used as is, a function is read
 * again at every evaluation, and a context window is turned into a conservative
 * budget that leaves the answer and Engine's own prompt room. There is deliberately
 * no token default: any fixed number is wrong for some model.
 */
function resolveTriggerBudget(options: SmoothContextOptions): () => number {
  const budget = options.triggerTokens;
  if (typeof budget === "function") return budget;
  if (typeof budget === "number") {
    if (!Number.isFinite(budget) || budget <= 0)
      throw new TypeError("smooth triggerTokens must be a positive number");
    return () => budget;
  }
  const contextWindow = options.contextWindow;
  if (contextWindow === undefined)
    throw new TypeError(
      "smooth trigger budget requires triggerTokens or contextWindow",
    );
  if (!Number.isInteger(contextWindow) || contextWindow <= 0)
    throw new TypeError("smooth contextWindow must be a positive integer");
  const outputReserve = options.outputReserve ?? SMOOTH_DEFAULT_OUTPUT_RESERVE;
  if (!Number.isInteger(outputReserve) || outputReserve < 0)
    throw new TypeError("smooth outputReserve must be a non-negative integer");
  if (outputReserve >= contextWindow)
    throw new TypeError("smooth outputReserve must stay below contextWindow");
  const triggerRatio = options.triggerRatio ?? SMOOTH_DEFAULT_TRIGGER_RATIO;
  if (!Number.isFinite(triggerRatio) || triggerRatio <= 0 || triggerRatio >= 1)
    throw new TypeError("smooth triggerRatio must be between 0 and 1");
  const usable = contextWindow - outputReserve;
  return () => Math.max(1, Math.floor(usable * triggerRatio));
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

/** Per-session smooth context controller. See the module doc for the contract. */
export class SmoothContextController {
  private readonly sessionId: string;
  private readonly summarize: SmoothSummarizer;
  private readonly sessionDir: string;
  private readonly cwd: string | undefined;
  private readonly keepTurns: number;
  /** Budget source; read at every evaluation so a model switch is followed. */
  private readonly triggerBudget: () => number;
  private readonly timeoutMs: number;
  private readonly retryAfterMs: number;
  private readonly maxSummaryChars: number | undefined;
  private readonly onEvent: ((event: SmoothContextEvent) => void) | undefined;
  private readonly now: () => number;

  private readonly stateFilePath: string;
  private sessionFile: string | null = null;
  private summary = "";
  private coveredCutoff: number | null = null;
  private coveredEntryId: string | null = null;
  private publishedPhase: SmoothPhase | null = null;
  /**
   * The last checkpoint published to disk, without any pending block. Kept in
   * memory so a released or failed round can restore exactly it, and so a
   * session whose first round never published can go back to having no state
   * file at all instead of leaving a half-written claim behind.
   */
  private checkpoint: SmoothStateFile | null = null;
  /**
   * Provisional window currently on disk, when a round owns one. The block is
   * kept verbatim so renewPending() can rewrite it with a fresh deadline while
   * the round is still genuinely in flight.
   */
  private pendingWindow: {
    epoch: number;
    deadline: number;
    block: SmoothStateFilePending;
  } | null = null;
  /** Set when a resume found a pending window left by a dead process. */
  private stalePending = false;
  private estimate: SmoothContextEstimate = {
    chars: 0,
    tokens: 0,
    estimated: true,
  };
  private round: ActiveRound | undefined;
  /** Budget the last evaluation used, exposed through getStatus(). */
  private resolvedTrigger = 0;
  private generation = 0;
  private completedRounds = 0;
  private degraded = false;
  /** Failed rounds in a row, and when the next one may begin. */
  private failures = 0;
  private retryAt = 0;
  private publishedAt = 0;
  private evaluating: Promise<unknown> = Promise.resolve();
  /** Serializes state-file writes so a pending renewal cannot overwrite a publish or release. */
  private stateWriteChain: Promise<void> = Promise.resolve();
  private failure: SmoothFailure | null = null;
  private lastSkip: SmoothSkip | null = null;
  private stopped = false;
  private started = false;

  constructor(options: SmoothContextOptions) {
    const dataDir = resolve(options.dataDir);
    const sessionId = options.sessionId;
    if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId))
      throw new TypeError(
        "smooth sessionId must be a non-empty [A-Za-z0-9._-] string",
      );
    if (typeof options.summarize !== "function")
      throw new TypeError("smooth summarize must be an async function");
    const keepTurns = options.keepTurns ?? SMOOTH_DEFAULT_KEEP_TURNS;
    if (!Number.isInteger(keepTurns) || keepTurns < 1)
      throw new TypeError("smooth keepTurns must be a positive integer");
    const timeoutMs =
      options.summaryTimeoutMs ?? SMOOTH_DEFAULT_SUMMARY_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      throw new TypeError("smooth summaryTimeoutMs must be a positive number");
    if (
      options.maxSummaryChars !== undefined &&
      (!Number.isInteger(options.maxSummaryChars) ||
        options.maxSummaryChars < 1)
    )
      throw new TypeError("smooth maxSummaryChars must be a positive integer");

    this.sessionId = sessionId;
    this.summarize = options.summarize;
    this.sessionDir =
      options.sessionDir ?? join(dataDir, "engine", sessionId, "sessions");
    this.cwd = options.cwd === undefined ? undefined : resolve(options.cwd);
    this.keepTurns = keepTurns;
    this.triggerBudget = resolveTriggerBudget(options);
    this.timeoutMs = timeoutMs;
    this.retryAfterMs = options.retryAfterMs ?? Number.POSITIVE_INFINITY;
    this.maxSummaryChars = options.maxSummaryChars;
    this.onEvent = options.onEvent;
    this.now = options.now ?? (() => Date.now());
    this.stateFilePath = smoothStateFile(dataDir, sessionId);
  }

  /**
   * Resume. Reads any state file left by an earlier process, adopts it in
   * memory, clears a previous failure and re-arms a stopped controller. It does
   * not summarize anything by itself: the first trigger evaluation comes from
   * prepareForTurn() or onTurnSettled(), which know where the transcript is.
   */
  async start(): Promise<SmoothContextStatus> {
    this.stopped = false;
    this.started = true;
    this.degraded = false;
    this.failures = 0;
    this.failure = null;
    const resumed = await this.loadState();
    if (this.stalePending) {
      // The round that published this window belongs to a process that is gone,
      // so it is released before anything else runs: the frozen prefix returns
      // to the request instead of staying out of it until the deadline.
      this.stalePending = false;
      try {
        await this.withStateLock(() => this.restoreCheckpoint());
      } catch {
        // Keep the block: it is still bounded by its own deadline.
      }
    }
    this.emit({
      kind: "started",
      sessionId: this.sessionId,
      resumed,
      phase: this.publishedPhase,
      cutoffTimestamp: this.coveredCutoff,
      summaryChars: this.summary.length,
    });
    return this.getStatus();
  }

  /**
   * Call before a turn is sent to Engine. Never blocks the turn: when the estimate
   * crosses the trigger it freezes the prefix and returns while the summary
   * runs in the background. Also a safety net for a missed settle event.
   */
  async prepareForTurn(): Promise<SmoothContextStatus> {
    return this.evaluate("prepare");
  }

  /**
   * Call after a turn settles. Preferred trigger point, because the transcript
   * is stable and the frozen prefix ends on a turn that is really over. Shares
   * one implementation with prepareForTurn() and never blocks the caller.
   */
  async onTurnSettled(): Promise<SmoothContextStatus> {
    return this.evaluate("settled");
  }

  /**
   * Call after every step of the model inside a run, with the tokens it reported for the request
   * and its answer, or 0, and the time it was asked. One run can fill the window several times over,
   * and nothing else compacts it.
   */
  async onStep(usedTokens: number, askedAt: number): Promise<void> {
    const triggerTokens = this.currentTriggerTokens();
    if (
      triggerTokens === null ||
      (usedTokens > 0 && usedTokens < triggerTokens) ||
      // That request still carried what the last summary stands for now.
      askedAt <= this.publishedAt ||
      this.round ||
      (this.degraded && this.now() < this.retryAt)
    )
      return;
    await this.evaluate("step", usedTokens);
  }

  /**
   * Abort the in-flight round and disarm. Idempotent. Nothing is written and
   * the last published state stays valid; start() re-arms the controller.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    // An evaluation that is still reading the transcript begins no round any more.
    await this.evaluating;
    const round = this.round;
    const pending = round !== undefined;
    if (round) {
      // Mark the round before aborting. A summarizer that honours the signal may
      // reject with its own cancellation error at the same moment, and the race
      // may deliver that failure before the cancellation outcome; without this
      // flag a clean stop would be reported as a failed round and would degrade
      // smooth mode until the host re-armed it.
      round.cancelled = true;
      round.controller.abort();
      await round.promise;
    }
    this.emit({ kind: "stopped", sessionId: this.sessionId, pending });
  }

  /** Explicit recovery action: discard the checkpoint after user confirmation and re-arm. */
  async reset(): Promise<SmoothContextStatus> {
    await this.stop();
    await fs.rm(this.stateFilePath, { force: true });
    this.summary = "";
    this.coveredCutoff = null;
    this.coveredEntryId = null;
    this.publishedPhase = null;
    this.checkpoint = null;
    this.pendingWindow = null;
    this.stalePending = false;
    this.estimate = { chars: 0, tokens: 0, estimated: true };
    this.failure = null;
    this.degraded = false;
    this.generation = 0;
    this.completedRounds = 0;
    return this.start();
  }

  /** Resolve once no round is in flight. Used by hosts and tests. */
  async waitForIdle(): Promise<SmoothContextStatus> {
    const round = this.round;
    if (round) await round.promise;
    return this.getStatus();
  }

  /** Synchronous status. Never touches the disk. */
  getStatus(): SmoothContextStatus {
    return {
      sessionId: this.sessionId,
      stateFile: this.stateFilePath,
      sessionFile: this.sessionFile,
      phase: this.publishedPhase,
      cutoffTimestamp: this.coveredCutoff,
      summaryChars: this.summary.length,
      estimate: this.estimate,
      triggerTokens: this.resolvedTrigger,
      keepTurns: this.keepTurns,
      pending: this.round !== undefined,
      pendingUntil:
        this.pendingWindow === null ? null : this.pendingWindow.deadline,
      pendingEpoch:
        this.pendingWindow === null ? null : this.pendingWindow.epoch,
      generation: this.generation,
      completedRounds: this.completedRounds,
      degraded: this.degraded,
      failure: this.failure,
      lastSkip: this.lastSkip,
      stopped: this.stopped,
      started: this.started,
    };
  }

  /** Report an evaluation that started no round, on the event and the status. */
  private skip(
    source: SmoothEvaluateSource,
    reason: SmoothSkipReason,
    detail: string,
  ): void {
    this.lastSkip = { reason, detail, at: this.now() };
    this.emit({ kind: "skipped", source, reason, detail });
  }

  private emit(event: SmoothContextEvent): void {
    if (!this.onEvent) return;
    try {
      this.onEvent(event);
    } catch {
      // A host callback must never break a round.
    }
  }

  /** One at a time: a step may end while another evaluation is still reading the transcript. */
  private evaluate(
    source: SmoothEvaluateSource,
    usedTokens = 0,
  ): Promise<SmoothContextStatus> {
    const evaluation = this.evaluating.then(() =>
      this.evaluateNow(source, usedTokens),
    );
    this.evaluating = evaluation.catch(() => undefined);
    return evaluation;
  }

  private async evaluateNow(
    source: SmoothEvaluateSource,
    usedTokens: number,
  ): Promise<SmoothContextStatus> {
    if (this.stopped) {
      this.skip(source, "stopped", "the controller is stopped");
      return this.getStatus();
    }
    if (this.round) {
      // A turn is being evaluated while the round that froze the prefix is still
      // summarizing it. The provisional window has to stay live across that
      // turn, otherwise the projection stops honouring it mid-flight and the
      // adapter preflight refuses the run instead of sending the lossless
      // sliding window.
      await this.renewPending(this.round);
      this.skip(
        source,
        "already-running",
        "a summarization round is already in flight; the provisional window was renewed",
      );
      return this.getStatus();
    }
    const read = await this.readBranch();
    if (this.stopped) {
      this.skip(source, "stopped", "the controller is stopped");
      return this.getStatus();
    }
    if (!read.ok) {
      // Fail closed: no transcript that can be proven to be this session's is a
      // reason to do nothing, never a reason to summarize the wrong branch.
      this.estimate = { chars: 0, tokens: 0, estimated: true };
      this.skip(source, read.reason, read.detail);
      return this.getStatus();
    }
    this.sessionFile = read.file;
    this.estimate = this.estimateFor(read.entries);
    if (this.degraded && this.now() < this.retryAt) {
      // The host owns the decision after a failure: the controller retries only
      // after the pause it was given and never replays the history instead.
      this.skip(
        source,
        "degraded",
        "a previous round failed (" +
          (this.failure ? this.failure.reason : "unknown") +
          "); call start() to re-arm",
      );
      return this.getStatus();
    }
    // Read the budget now, so a host that follows a model switch is honoured
    // on this turn and not on the one after it.
    const triggerTokens = this.currentTriggerTokens();
    if (triggerTokens === null) {
      this.recordFailure(
        source,
        this.generation,
        "trigger-unavailable",
        "the trigger budget is not a positive number, so no round was planned",
        false,
      );
      return this.getStatus();
    }
    this.resolvedTrigger = triggerTokens;
    if (Math.max(this.estimate.tokens, usedTokens) < triggerTokens) {
      this.skip(
        source,
        "below-trigger",
        "estimated " +
          String(this.estimate.tokens) +
          " tokens, below the trigger of " +
          String(triggerTokens),
      );
      return this.getStatus();
    }
    const decision = planSmoothRound({
      entries: read.entries,
      keepTurns: this.keepTurns,
      coveredCutoff: this.coveredCutoff,
    });
    if (!decision.ok) {
      this.skip(source, decision.reason, decision.detail);
      return this.getStatus();
    }
    // The provisional window is written before the caller may send the next
    // request; the summary itself still runs in the background.
    await this.beginRound(source, decision.plan, read.entries);
    return this.getStatus();
  }

  /** Read the budget source defensively: a host function may be wrong. */
  private currentTriggerTokens(): number | null {
    try {
      const value = this.triggerBudget();
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        return null;
      return value;
    } catch {
      return null;
    }
  }

  private estimateFor(entries: SmoothBranchEntry[]): SmoothContextEstimate {
    let chars = this.summary.length;
    for (const entry of entries) {
      if (this.coveredCutoff === null) chars += entry.chars;
      else if (
        entry.timestamp === null ||
        entry.timestamp >= this.coveredCutoff
      )
        chars += entry.chars;
    }
    return { chars, tokens: estimateSmoothTokens(chars), estimated: true };
  }

  private async beginRound(
    source: SmoothEvaluateSource,
    plan: SmoothRoundPlan,
    branch: SmoothBranchEntry[],
  ): Promise<void> {
    const generation = this.generation + 1;
    this.generation = generation;
    let frozenChars = 0;
    for (const entry of plan.frozen) frozenChars += entry.chars;
    const snapshot: SmoothSummarizeSnapshot = {
      sessionId: this.sessionId,
      generation,
      hash: hashEntries(plan.frozen),
      phase: "transition",
      cutoffTimestamp: plan.cutoffTimestamp,
      cutoffEntryId: plan.cutoffEntryId,
      lastFrozenEntryId: plan.lastFrozenEntryId,
      frozenTurns: plan.frozenTurns,
      retainedTurns: plan.retainedTurns,
      entries: plan.frozen,
      text: renderTranscript(plan.frozen),
      previousSummary: this.summary,
      estimate: {
        chars: frozenChars,
        tokens: estimateSmoothTokens(frozenChars),
        estimated: true,
      },
    };
    const estimate = this.estimateFor(branch);
    const controller = new AbortController();
    const round: ActiveRound = {
      generation,
      controller,
      timer: undefined,
      timedOut: false,
      cancelled: false,
      promise: Promise.resolve(),
      pendingDeadline: null,
    };
    this.round = round;
    this.degraded = false;
    const published = await this.publishPending(source, round, snapshot);
    this.emit({
      kind: "triggered",
      source,
      generation,
      cutoffTimestamp: plan.cutoffTimestamp,
      frozenTurns: plan.frozenTurns,
      retainedTurns: plan.retainedTurns,
      estimate,
      pendingUntil: published ? round.pendingDeadline : null,
      pendingPublished: published,
    });
    round.promise = this.runRound(source, round, snapshot).catch((error) => {
      this.recordFailure(
        source,
        round.generation,
        "summarize-failed",
        describeError(error),
      );
    });
  }

  /**
   * Publish the provisional window for a round that just froze a prefix.
   *
   * This is the front stage of a transition: the frozen prefix leaves the
   * request now, while the summary that will replace it is still being written
   * in the background. Nothing is lost by doing so - the ledger keeps every
   * message, the block names its own epoch and deadline, and releasePending()
   * puts the prefix back whenever the round does not publish.
   */
  private withStateLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.stateWriteChain.then(operation, operation);
    this.stateWriteChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async publishPending(
    source: SmoothEvaluateSource,
    round: ActiveRound,
    snapshot: SmoothSummarizeSnapshot,
  ): Promise<boolean> {
    return this.withStateLock(async () => {
      if (this.stopped || this.round !== round) return false;
      const startedAt = this.now();
      const deadline = startedAt + this.timeoutMs + SMOOTH_PENDING_SLACK_MS;
      const pendingBlock: SmoothStateFilePending = {
        epoch: round.generation,
        cutoffTimestamp: snapshot.cutoffTimestamp,
        windowTurns: this.keepTurns,
        cutoffEntryId: snapshot.cutoffEntryId,
        startedAt,
        deadline,
        ...(source === "step" ? { duringRun: true } : {}),
      };
      const state: SmoothStateFile = {
        phase: "transition",
        summary: this.summary,
        ...(this.coveredCutoff === null
          ? {}
          : { cutoffTimestamp: this.coveredCutoff }),
        pending: pendingBlock,
        sessionId: this.sessionId,
        ...(this.coveredEntryId === null
          ? {}
          : { cutoffEntryId: this.coveredEntryId }),
        generation: round.generation,
        updatedAt: new Date(startedAt).toISOString(),
      };
      try {
        await this.writeState(state);
      } catch (error) {
        // The round can still publish its summary, so this is retryable rather
        // than a degradation: the foreground simply keeps the full transcript.
        this.recordFailure(
          source,
          round.generation,
          "state-write-failed",
          describeError(error),
          false,
        );
        return false;
      }
      round.pendingDeadline = deadline;
      this.pendingWindow = {
        epoch: round.generation,
        deadline,
        block: pendingBlock,
      };
      return true;
    });
  }

  /**
   * Refresh the deadline of the provisional window a live round owns.
   *
   * The deadline exists only so a process that died without releasing the window
   * cannot keep the frozen prefix out of the request forever. While the round is
   * genuinely in flight there is no such risk, and letting the block expire
   * underneath a running round is what made the adapter's preflight refuse the
   * next turn ("a pending transition had already expired") instead of continuing
   * on the lossless sliding window. Renewal is best effort: a failed write keeps
   * the previous block, which is still bounded by its own deadline.
   */
  private async renewPending(round: ActiveRound): Promise<void> {
    return this.withStateLock(async () => {
      if (this.stopped || this.round !== round) return;
      const pending = this.pendingWindow;
      if (pending === null || pending.epoch !== round.generation) return;
      const deadline = this.now() + this.timeoutMs + SMOOTH_PENDING_SLACK_MS;
      if (deadline <= pending.deadline) return;
      const block: SmoothStateFilePending = { ...pending.block, deadline };
      const state: SmoothStateFile = {
        phase: "transition",
        summary: this.summary,
        ...(this.coveredCutoff === null
          ? {}
          : { cutoffTimestamp: this.coveredCutoff }),
        pending: block,
        sessionId: this.sessionId,
        ...(this.coveredEntryId === null
          ? {}
          : { cutoffEntryId: this.coveredEntryId }),
        generation: round.generation,
        updatedAt: new Date(this.now()).toISOString(),
      };
      try {
        await this.writeState(state);
      } catch {
        return;
      }
      round.pendingDeadline = deadline;
      this.pendingWindow = { epoch: round.generation, deadline, block };
    });
  }

  /**
   * Take the provisional window back on every terminal path that publishes no
   * summary, so history is never left out of the request because a round died.
   */
  private async releasePending(round: ActiveRound): Promise<void> {
    return this.withStateLock(() => this.releasePendingLocked(round));
  }

  private async releasePendingLocked(round: ActiveRound): Promise<void> {
    const pending = this.pendingWindow;
    if (pending === null || pending.epoch !== round.generation) return;
    this.pendingWindow = null;
    round.pendingDeadline = null;
    const published = await this.readPublishedGeneration();
    if (
      published !== null &&
      published.pendingEpoch !== null &&
      published.pendingEpoch > round.generation
    )
      // A newer round owns the file: a late release must not clobber its window.
      return;
    try {
      // No event of its own: the caller already reports why the round ended,
      // and the release is only the bookkeeping that closes the window.
      await this.restoreCheckpoint();
    } catch {
      // Leaving the block in place is the safe direction: it is still bounded by
      // its deadline, and the ledger still holds the frozen prefix.
    }
  }

  /** Write back the checkpoint that existed before the provisional window. */
  private async restoreCheckpoint(): Promise<void> {
    const checkpoint = this.checkpoint;
    if (
      checkpoint === null ||
      checkpoint.summary.length === 0 ||
      checkpoint.cutoffTimestamp === undefined
    ) {
      // Nothing was ever covered, so the honest state is "no checkpoint yet".
      await fs.rm(this.stateFilePath, { force: true });
      return;
    }
    // Written back verbatim: the checkpoint a round found is the checkpoint a
    // failed round leaves behind, byte for byte.
    await this.writeState(checkpoint);
  }

  /** Generation and pending epoch currently on disk, or null when unreadable. */
  private async readPublishedGeneration(): Promise<{
    generation: number;
    pendingEpoch: number | null;
  } | null> {
    try {
      const raw = await fs.readFile(this.stateFilePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) return null;
      return {
        generation:
          typeof parsed.generation === "number" &&
          Number.isFinite(parsed.generation)
            ? parsed.generation
            : 0,
        pendingEpoch:
          isRecord(parsed.pending) && typeof parsed.pending.epoch === "number"
            ? parsed.pending.epoch
            : null,
      };
    } catch {
      return null;
    }
  }

  /** Remember the covered fields a publish makes durable. */
  private rememberCheckpoint(state: SmoothStateFile): void {
    this.checkpoint = {
      phase: state.phase,
      summary: state.summary,
      ...(state.cutoffTimestamp === undefined
        ? {}
        : { cutoffTimestamp: state.cutoffTimestamp }),
      sessionId: state.sessionId,
      ...(state.cutoffEntryId === undefined
        ? {}
        : { cutoffEntryId: state.cutoffEntryId }),
      generation: state.generation,
      updatedAt: state.updatedAt,
    };
  }

  private async runRound(
    source: SmoothEvaluateSource,
    round: ActiveRound,
    snapshot: SmoothSummarizeSnapshot,
  ): Promise<void> {
    const signal = round.controller.signal;
    const outcomes: Promise<RoundOutcome>[] = [
      Promise.resolve()
        .then(() => this.summarize(snapshot, signal))
        .then(
          (text): RoundOutcome => ({
            ok: true,
            text: typeof text === "string" ? text : "",
          }),
          (error): RoundOutcome => ({
            ok: false,
            reason: "summarize-failed",
            detail: describeError(error),
          }),
        ),
      new Promise<RoundOutcome>((settle) => {
        round.timer = setTimeout(() => {
          round.timedOut = true;
          settle({
            ok: false,
            reason: "timeout",
            detail: "no summary within " + String(this.timeoutMs) + "ms",
          });
          // Abort after settling, so the reported reason stays the timeout and
          // not the cancellation it triggers.
          round.controller.abort();
        }, this.timeoutMs);
      }),
      new Promise<RoundOutcome>((settle) => {
        const onAbort = () =>
          settle({
            ok: false,
            reason: "aborted",
            detail: "the round was cancelled",
          });
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    ];
    let outcome: RoundOutcome;
    try {
      outcome = await Promise.race(outcomes);
    } finally {
      if (round.timer !== undefined) clearTimeout(round.timer);
      round.timer = undefined;
    }
    // A late result is already ignored at this point: the race settled without
    // it, and the generation check below rejects anything that outlives the
    // round it belongs to.
    if (this.round !== round) {
      this.emit({
        kind: "discarded",
        generation: round.generation,
        reason: "cancelled",
        detail: "a newer round replaced this one",
      });
      return;
    }
    try {
      if (!outcome.ok) {
        if (outcome.reason === "aborted" || round.cancelled) {
          // stop() cancels the round, and a summarizer that honours the signal
          // may also reject with its own cancellation error. Either way this is
          // a cancellation and not a summarization failure: report it, never
          // degrade on it, and never write a state file.
          await this.releasePending(round);
          this.discardCancelled(round, "the round was cancelled");
          return;
        }
        await this.releasePending(round);
        this.recordFailure(
          source,
          round.generation,
          round.timedOut ? "timeout" : outcome.reason,
          outcome.detail,
        );
        return;
      }
      await this.publish(source, round, snapshot, outcome.text);
    } finally {
      if (this.round === round) this.round = undefined;
    }
  }

  private async publish(
    source: SmoothEvaluateSource,
    round: ActiveRound,
    snapshot: SmoothSummarizeSnapshot,
    text: string,
  ): Promise<void> {
    const addition = text.trim();
    if (addition.length === 0) {
      await this.releasePending(round);
      this.recordFailure(
        source,
        round.generation,
        "empty-summary",
        "the summarizer returned no text",
      );
      return;
    }
    const merged = mergeSmoothSummaries(snapshot.previousSummary, addition);
    if (
      this.maxSummaryChars !== undefined &&
      merged.length > this.maxSummaryChars
    ) {
      await this.releasePending(round);
      this.recordFailure(
        source,
        round.generation,
        "summary-too-large",
        "the merged summary would be " +
          String(merged.length) +
          " chars, above maxSummaryChars " +
          String(this.maxSummaryChars),
      );
      return;
    }
    const fresh = await this.revalidate(snapshot);
    if (!fresh.ok) {
      await this.releasePending(round);
      this.emit({
        kind: "discarded",
        generation: round.generation,
        reason: "stale-result",
        detail: fresh.detail,
      });
      return;
    }
    const result = await this.withStateLock(async () => {
      if (this.stopped || this.round !== round) {
        await this.releasePendingLocked(round);
        return { outcome: "cancelled" as const };
      }
      // A late publish from an older generation must never overwrite the window a
      // newer round owns.
      const published = await this.readPublishedGeneration();
      if (published !== null && published.generation > round.generation) {
        this.pendingWindow = null;
        round.pendingDeadline = null;
        return { outcome: "stale" as const };
      }
      const state: SmoothStateFile = {
        phase: "transition",
        summary: merged,
        cutoffTimestamp: snapshot.cutoffTimestamp,
        sessionId: this.sessionId,
        cutoffEntryId: snapshot.cutoffEntryId,
        generation: round.generation,
        updatedAt: new Date(this.now()).toISOString(),
      };
      try {
        await this.writeState(state);
      } catch (error) {
        // The summary is good but nothing was published, so this is retryable
        // rather than a degradation. The provisional window is released, so the
        // frozen prefix is not left out of the request without a summary.
        await this.releasePendingLocked(round);
        return { outcome: "write-failed" as const, error };
      }
      if (this.stopped || this.round !== round) {
        return { outcome: "cancelled" as const };
      }
      // The published checkpoint carries no pending block: the window closed with
      // the summary, and the frozen prefix is now represented by that summary.
      this.pendingWindow = null;
      round.pendingDeadline = null;
      this.rememberCheckpoint(state);
      this.summary = merged;
      this.coveredCutoff = snapshot.cutoffTimestamp;
      this.coveredEntryId = snapshot.cutoffEntryId;
      this.publishedPhase = "transition";
      this.completedRounds += 1;
      this.publishedAt = this.now();
      this.failures = 0;
      this.failure = null;
      this.estimate = this.estimateFor(fresh.entries);
      return { outcome: "published" as const };
    });
    if (result.outcome === "cancelled") return this.discardCancelled(round);
    if (result.outcome === "stale") {
      this.emit({
        kind: "discarded",
        generation: round.generation,
        reason: "stale-result",
        detail: "a newer generation already published a state file",
      });
      return;
    }
    if (result.outcome === "write-failed") {
      this.recordFailure(
        source,
        round.generation,
        "state-write-failed",
        describeError(result.error),
        false,
      );
      return;
    }
    this.emit({
      kind: "summarized",
      source,
      generation: round.generation,
      cutoffTimestamp: snapshot.cutoffTimestamp,
      summaryChars: merged.length,
      accumulated: snapshot.previousSummary.trim().length > 0,
      estimate: this.estimate,
    });
  }

  private discardCancelled(
    round: ActiveRound,
    detail = "the controller moved on before the summary could be published",
  ): void {
    this.emit({
      kind: "discarded",
      generation: round.generation,
      reason: "cancelled",
      detail,
    });
  }

  /** Prove the frozen prefix and the cutoff still describe the live branch. */
  private async revalidate(
    snapshot: SmoothSummarizeSnapshot,
  ): Promise<
    { ok: true; entries: SmoothBranchEntry[] } | { ok: false; detail: string }
  > {
    const read = await this.readBranch();
    if (!read.ok) return { ok: false, detail: read.detail };
    this.sessionFile = read.file;
    const first = read.entries.findIndex(
      (entry) => entry.id === snapshot.entries[0]?.id,
    );
    const last = read.entries.findIndex(
      (entry) => entry.id === snapshot.lastFrozenEntryId,
    );
    if (first < 0 || last < first)
      return {
        ok: false,
        detail: "the frozen prefix is no longer part of the active branch",
      };
    const slice = read.entries.slice(first, last + 1);
    if (hashEntries(slice) !== snapshot.hash)
      return {
        ok: false,
        detail: "the frozen prefix changed while the summary was running",
      };
    // The boundary is exclusive, so the entry it names must still be newer than
    // the published cutoff. Anything weaker would let a rewrite turn that entry
    // into content the summary claims to cover.
    const cutoff = read.entries.find(
      (entry) => entry.id === snapshot.cutoffEntryId,
    );
    if (!cutoff || cutoff.timestamp === null)
      return {
        ok: false,
        detail: "the cutoff entry is no longer part of the active branch",
      };
    if (cutoff.timestamp <= snapshot.cutoffTimestamp)
      return {
        ok: false,
        detail: "the cutoff entry changed while the summary was running",
      };
    return { ok: true, entries: read.entries };
  }

  private recordFailure(
    source: SmoothEvaluateSource | "resume",
    generation: number,
    reason: SmoothFailureReason,
    detail: string,
    degraded = true,
  ): void {
    this.failure = { reason, detail, at: this.now() };
    if (degraded) {
      this.degraded = true;
      this.retryAt = this.now() + this.retryAfterMs * 2 ** this.failures;
      this.failures += 1;
    }
    this.emit({
      kind: "failed",
      source,
      generation,
      reason,
      detail,
      degraded: this.degraded,
    });
  }

  /** Atomic publish: the projection never reads a half-written state file. */
  private async writeState(state: SmoothStateFile): Promise<void> {
    await fs.mkdir(dirname(this.stateFilePath), { recursive: true });
    const temporary =
      this.stateFilePath +
      "." +
      String(process.pid) +
      "." +
      String(state.generation) +
      "." +
      randomUUID().slice(0, 8) +
      ".tmp";
    await fs.writeFile(
      temporary,
      JSON.stringify(state, null, 2) + LINE_BREAK,
      "utf8",
    );
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(temporary, this.stateFilePath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const transient =
          process.platform === "win32" &&
          (code === "EPERM" || code === "EBUSY" || code === "EACCES");
        const maxAttempts = transient ? 8 : 2;
        if (attempt >= maxAttempts) {
          await fs.rm(temporary, { force: true }).catch(() => undefined);
          throw error;
        }
        await new Promise((settle) => setTimeout(settle, 20 * (attempt + 1)));
      }
    }
  }

  private async loadState(): Promise<boolean> {
    let raw: string;
    try {
      raw = await fs.readFile(this.stateFilePath, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      this.summary = "";
      this.coveredCutoff = null;
      this.publishedPhase = null;
      if (code !== "ENOENT")
        this.recordFailure(
          "resume",
          0,
          "state-unreadable",
          "cannot read " + this.stateFilePath + ": " + describeError(error),
        );
      return false;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const phase =
      isRecord(parsed) && typeof parsed.phase === "string"
        ? parsed.phase
        : undefined;
    const validPhase =
      phase !== undefined &&
      (SMOOTH_PROJECTION_PHASES as readonly string[]).includes(phase);
    const summary = isRecord(parsed) ? parsed.summary : undefined;
    if (!validPhase || typeof summary !== "string") {
      this.summary = "";
      this.coveredCutoff = null;
      this.publishedPhase = null;
      this.recordFailure(
        "resume",
        0,
        "state-unreadable",
        "the smooth state file is not usable; refusing to overwrite potentially covered history",
      );
      return false;
    }
    this.summary = summary;
    this.publishedPhase = phase as SmoothPhase;
    const cutoff = isRecord(parsed) ? parsed.cutoffTimestamp : undefined;
    // A host-authored "global" state has no cutoff, so its coverage is unknown
    // and the next round conservatively covers the whole prefix.
    this.coveredCutoff =
      phase === "transition" &&
      typeof cutoff === "number" &&
      Number.isFinite(cutoff)
        ? cutoff
        : null;
    this.coveredEntryId =
      isRecord(parsed) && typeof parsed.cutoffEntryId === "string"
        ? parsed.cutoffEntryId
        : null;
    // A pending window in the file was written by a round of a process that is
    // not this one. start() releases it; the checkpoint without it is what the
    // controller keeps in memory.
    this.stalePending = isRecord(parsed) && isRecord(parsed.pending);
    this.pendingWindow = null;
    this.rememberCheckpoint({
      phase: phase as SmoothPhase,
      summary,
      ...(this.coveredCutoff === null
        ? {}
        : { cutoffTimestamp: this.coveredCutoff }),
      sessionId: this.sessionId,
      ...(this.coveredEntryId === null
        ? {}
        : { cutoffEntryId: this.coveredEntryId }),
      generation:
        isRecord(parsed) && typeof parsed.generation === "number"
          ? parsed.generation
          : 0,
      updatedAt:
        isRecord(parsed) && typeof parsed.updatedAt === "string"
          ? parsed.updatedAt
          : new Date(this.now()).toISOString(),
    });
    return true;
  }

  private async readBranch(): Promise<BranchRead> {
    let names: string[];
    try {
      names = await fs.readdir(this.sessionDir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return {
        ok: false,
        reason: "session-file-missing",
        detail:
          code === "ENOENT"
            ? "no Engine session directory at " + this.sessionDir
            : "cannot list " + this.sessionDir + ": " + describeError(error),
      };
    }
    const candidates = names.filter((name) => name.endsWith(".jsonl")).sort();
    if (candidates.length === 0)
      return {
        ok: false,
        reason: "session-file-missing",
        detail: "no JSONL session file in " + this.sessionDir,
      };

    // Every candidate is examined and the result is only used when exactly one
    // of them can be proven to be this session's transcript. Engine names session
    // files <fileTimestamp>_<sessionId>.jsonl and records the cwd it was started
    // in, and it starts a NEW file when it runs from another root, so an old
    // file that happens to carry the same id is a different session. Picking one
    // by name or write time would summarize a transcript the live process is not
    // writing, which is worse than doing nothing: the summary would then be
    // published as coverage of history that this session never had.
    const matched: { name: string; read: BranchRead }[] = [];
    const otherCwd: string[] = [];
    for (const name of candidates) {
      const file = join(this.sessionDir, name);
      let raw: string;
      try {
        raw = await fs.readFile(file, "utf8");
      } catch (error) {
        return {
          ok: false,
          reason: "session-file-unreadable",
          detail: "cannot read " + file + ": " + describeError(error),
        };
      }
      const parsed = parseSession(raw);
      if (!parsed || parsed.header.id !== this.sessionId) continue;
      const read: BranchRead = { ok: true, file, entries: parsed.entries };
      if (this.cwd === undefined) {
        matched.push({ name, read });
        continue;
      }
      const headerCwd = parsed.header.cwd;
      if (typeof headerCwd === "string" && samePath(headerCwd, this.cwd))
        matched.push({ name, read });
      else otherCwd.push(name);
    }

    if (matched.length === 0) {
      if (otherCwd.length > 0)
        return {
          ok: false,
          reason: "session-file-unreadable",
          detail:
            String(otherCwd.length) +
            " Engine session file(s) carry id " +
            this.sessionId +
            " but none of them records " +
            this.cwd +
            " as its cwd (" +
            otherCwd.join(", ") +
            "); Engine starts a new file when it runs from another root, so none of them is this session's transcript",
        };
      return {
        ok: false,
        reason: "session-file-missing",
        detail:
          "no Engine session file for " +
          this.sessionId +
          " in " +
          this.sessionDir,
      };
    }
    if (matched.length > 1)
      return {
        // Same reason as an unusable file on purpose: both are "this session's
        // transcript cannot be proven", and the detail says which one it is.
        ok: false,
        reason: "session-file-unreadable",
        detail:
          String(matched.length) +
          " Engine session files carry id " +
          this.sessionId +
          " (" +
          matched.map((candidate) => candidate.name).join(", ") +
          "); refusing to choose one, because summarizing the wrong transcript would publish coverage of history this session never had",
      };
    const only = matched[0];
    if (!only)
      return {
        ok: false,
        reason: "session-file-missing",
        detail:
          "no Engine session file for " +
          this.sessionId +
          " in " +
          this.sessionDir,
      };
    return only.read;
  }
}
