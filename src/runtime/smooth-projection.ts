import { resolve } from "node:path";

/**
 * Request-time context projection for TSUNAMI's smooth context mode.
 *
 * Smooth mode is not Engine's compaction. Engine rewrites its own transcript; a smooth
 * session keeps a TSUNAMI-owned state file that says how far the current
 * summary reaches. For every provider request the generated Engine extension
 * projects the transcript to [leading system prompt carrying the bridge]
 * followed by every message the summary does not provably cover, and refuses
 * the projection whenever it cannot prove the result is safe. This module owns
 * the option contract and the extension source; the adapter owns process
 * wiring, and the state file is written by the smooth context controller,
 * which is not part of this layer.
 *
 * A turn in this contract is a segment: a user-like message, or one tool
 * cycle that starts right after a tool result. A single user message driving
 * many tool calls therefore yields many segments, so a cutoff and the window
 * below only ever land between a result and the call that follows it, never
 * inside a call/result pair.
 *
 * Two rules decide what may be dropped:
 * 1. Coverage. A message may be dropped only when the state file proves the
 *    summary covers it: its numeric timestamp is strictly older than
 *    cutoffTimestamp, which names the first turn the projection keeps
 *    verbatim. A turn that reaches the boundary stays whole, a non-empty
 *    summary alone proves nothing, and a "global" state without a boundary
 *    drops nothing at all. Unsummarized content is therefore never trimmed,
 *    neither by windowTurns nor by the token budget.
 * 2. Fail closed instead of falling back. Engine swallows whatever an extension
 *    returns or throws, so a refusal inside Engine only produces Engine's own
 *    transcript - exactly the unprojected request a smooth session must not
 *    send silently. The generated module therefore exports the same evaluation
 *    it runs in Engine, and the adapter repeats it before the prompt (see
 *    EngineAdapter.gateSmoothProjection): a projection that cannot be built, a
 *    windowTurns ceiling that is exceeded, or an unprojected transcript that
 *    cannot fit the input budget all fail the run before the prompt is sent.
 */
export interface SmoothProjectionOptions {
  /** JSON file describing the current smooth state. Resolved against cwd. */
  stateFile: string;
  /** Provider context window in tokens. */
  contextWindow: number;
  /** Tokens reserved for the response and Engine's own request overhead. */
  outputReserve: number;
  /**
   * Ceiling on the verbatim (unsummarized) segments a projection may carry. It is
   * never a trim instruction: the projection itself keeps every unsummarized
   * turn, and the adapter preflight fails the run closed when the ceiling is
   * exceeded, instead of trimming or falling back to an unprojected request.
   */
  windowTurns: number;
}

/** File name of the generated extension inside the prepared Engine agent dir. */
export const SMOOTH_PROJECTION_EXTENSION_FILE = "tsunami-smooth-projection.mjs";

/**
 * Tag of the structured bridge block the extension appends to the leading
 * system message. It is never injected as a synthetic user turn.
 */
export const SMOOTH_PROJECTION_BRIDGE_TAG = "smooth-context";

/** Phases the state file may declare. Anything else is refused, not guessed. */
export const SMOOTH_PROJECTION_PHASES = ["global", "transition"] as const;

export type SmoothProjectionPhase = (typeof SMOOTH_PROJECTION_PHASES)[number];

export type SmoothProjectionValidation =
  | { ok: true; value: SmoothProjectionOptions }
  | { ok: false; reason: string };

/**
 * Verdict of one projection evaluation, produced by the generated extension.
 *
 * The adapter repeats the evaluation before a prompt (the preflight gate)
 * because Engine swallows whatever an extension returns: a handler that declines
 * just leaves Engine on its own transcript, which is exactly the fallback a smooth
 * session must not perform silently.
 */
export type SmoothProjectionVerdict =
  | {
      status: "projected";
      messages: unknown[];
      keptTurns: number;
      droppedTurns: number;
      droppedMessages: number;
      /** Messages the published summary stands for. */
      coveredMessages: number;
      /** Messages a live pending transition froze and is still summarizing. */
      pendingMessages: number;
      /** Epoch of the round that froze them, when a pending window was used. */
      pendingEpoch?: number;
      /** True when a live pending transition licensed part of the window. */
      pending: boolean;
      /** True when a pending block was found but its deadline had passed. */
      pendingExpired: boolean;
      estimatedTokens: number;
      budgetTokens: number;
    }
  | {
      status: "no-change" | "no-state";
      reason: string;
      estimatedTokens: number;
      budgetTokens: number;
      pending: boolean;
      pendingExpired: boolean;
      /** The request is too large, but a summary is being written that can make room for it. */
      waits?: boolean;
    }
  | {
      status: "refused";
      reason: string;
      pendingExpired?: boolean;
      /** Set when the request is too large. */
      estimatedTokens?: number;
      waits?: boolean;
    };

/** Surface of the generated extension module used by the adapter preflight. */
export interface SmoothProjectionModule {
  default?: (engine: unknown) => void;
  evaluateSmoothProjection?: (
    messages: readonly unknown[],
  ) => Promise<SmoothProjectionVerdict>;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/**
 * Validate the adapter option before any Engine process is started. A smooth
 * session must never fall back to Engine's own context management silently, so an
 * unusable option is an error rather than a disabled feature.
 */
export function validateSmoothProjectionOptions(
  input: unknown,
): SmoothProjectionValidation {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return { ok: false, reason: "smoothProjection must be an object" };
  const record = input as Record<string, unknown>;
  const stateFile = record.stateFile;
  if (typeof stateFile !== "string" || stateFile.trim().length === 0)
    return {
      ok: false,
      reason: "smoothProjection.stateFile must be a non-empty path",
    };
  const contextWindow = record.contextWindow;
  if (!isPositiveInteger(contextWindow))
    return {
      ok: false,
      reason: "smoothProjection.contextWindow must be a positive integer",
    };
  const outputReserve = record.outputReserve;
  if (
    typeof outputReserve !== "number" ||
    !Number.isInteger(outputReserve) ||
    outputReserve < 0
  )
    return {
      ok: false,
      reason: "smoothProjection.outputReserve must be a non-negative integer",
    };
  if (outputReserve >= contextWindow)
    return {
      ok: false,
      reason: "smoothProjection.outputReserve must stay below contextWindow",
    };
  const windowTurns = record.windowTurns;
  if (!isPositiveInteger(windowTurns))
    return {
      ok: false,
      reason: "smoothProjection.windowTurns must be a positive integer",
    };
  return {
    ok: true,
    value: {
      stateFile: resolve(stateFile),
      contextWindow,
      outputReserve,
      windowTurns,
    },
  };
}

/**
 * Build the Engine extension that performs the request-time projection.
 *
 * The extension is a standalone ESM file because Engine loads it from the prepared
 * agent dir, which is not part of TSUNAMI's module graph. It must never write
 * to stdout, because that stream carries Engine's JSONL RPC protocol; diagnostics
 * go to stderr, which the adapter captures.
 */
export function buildSmoothProjectionExtension(
  options: SmoothProjectionOptions,
): string {
  const validated = validateSmoothProjectionOptions(options);
  if (!validated.ok) throw new Error(validated.reason);
  const config = validated.value;
  const configJson = JSON.stringify(config, null, 2);
  const tag = JSON.stringify(SMOOTH_PROJECTION_BRIDGE_TAG);
  const phases = JSON.stringify([...SMOOTH_PROJECTION_PHASES]);
  const parts = [
    String.raw`// Generated by TSUNAMI (src/runtime/smooth-projection.ts). Do not edit by hand.
import { promises as fs } from "node:fs";

const CONFIG = ${configJson};

const CONFIG_PHASES = ${phases};
const BRIDGE_TAG = ${tag};
const TURN_START_ROLES = ["user", "bashExecution", "custom", "branchSummary", "compactionSummary"];
const ESTIMATED_IMAGE_CHARS = 4800;
const SUMMARY_TAG_PATTERN = /<[^>]*(summary|smooth-context)[^>]*>/gi;
const TAG_PLACEHOLDER = "[tag removed]";
// Written as a character so the generated source carries no escape sequences.
const NEWLINE = String.fromCharCode(10);

function log(message) {
  try {
    process.stderr.write("[tsunami-smooth-projection] " + message + NEWLINE);
  } catch {
    // Diagnostics are best effort. stdout carries Engine's JSONL RPC protocol.
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeJson(value) {
  try {
    return JSON.stringify(value) || "";
  } catch {
    return "";
  }
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (isRecord(block) && typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("");
}

function contentChars(content) {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === "image") chars += ESTIMATED_IMAGE_CHARS;
    else if (typeof block.text === "string") chars += block.text.length;
  }
  return chars;
}
` +
      String.raw`// Mirrors Engine's chars/4 estimator for the roles Engine models and overestimates the rest.
function estimateMessage(message) {
  if (!isRecord(message)) return 0;
  const role = message.role;
  if (role === "system") {
    let chars = contentChars(message.content);
    if (isRecord(message.sections)) {
      for (const value of Object.values(message.sections)) {
        if (typeof value === "string") chars += value.length;
      }
    }
    if (message.toolsAdded) chars += safeJson(message.toolsAdded).length;
    if (message.toolsRemoved) chars += safeJson(message.toolsRemoved).length;
    return Math.ceil(chars / 4);
  }
  if (role === "assistant") {
    let chars = 0;
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      if (block.type === "toolCall") {
        chars += String(block.name || "").length + safeJson(block.arguments || {}).length;
      } else if (typeof block.text === "string") {
        chars += block.text.length;
      } else if (typeof block.thinking === "string") {
        chars += block.thinking.length;
      }
    }
    return Math.ceil(chars / 4);
  }
  if (role === "user" || role === "custom" || role === "toolResult")
    return Math.ceil(contentChars(message.content) / 4);
  if (role === "bashExecution")
    return Math.ceil(
      (String(message.command || "").length + String(message.output || "").length) / 4,
    );
  if (role === "branchSummary" || role === "compactionSummary")
    return Math.ceil(String(message.summary || "").length / 4);
  return Math.ceil((contentChars(message.content) + safeJson(message).length) / 4);
}

function estimateMessages(messages) {
  let total = 0;
  for (const message of messages) total += estimateMessage(message);
  return total;
}

// A segment is what the controller can freeze as one unit, and it is what a
// window counts: a turn that starts at a user-like message, or one tool cycle
// that starts where the previous result ended. A single user message followed by
// many tool cycles therefore yields many segments instead of one unsplittable
// turn, and a boundary always lands between a result and the call after it. This
// rule must stay identical to the controller's computeTurns.
function isSegmentStart(messages, index) {
  const message = messages[index];
  if (!isRecord(message)) return false;
  if (TURN_START_ROLES.indexOf(message.role) >= 0) return true;
  if (message.role !== "assistant") return false;
  if (toolCallIds(message).length === 0) return false;
  const previous = index > 0 ? messages[index - 1] : undefined;
  return isRecord(previous) && previous.role === "toolResult";
}

function timestampOf(message) {
  return isRecord(message) && typeof message.timestamp === "number"
    ? message.timestamp
    : undefined;
}

// A turn starts at a user-like message and ends where the next one starts.
function computeTurns(messages) {
  const starts = [];
  for (let index = 0; index < messages.length; index += 1) {
    if (isSegmentStart(messages, index)) starts.push(index);
  }
  const turns = [];
  for (let index = 0; index < starts.length; index += 1) {
    turns.push({
      start: starts[index],
      end: index + 1 < starts.length ? starts[index + 1] : messages.length,
    });
  }
  return turns;
}
` +
      String.raw`function toolCallIds(message) {
  const ids = [];
  if (!isRecord(message) || message.role !== "assistant" || !Array.isArray(message.content))
    return ids;
  for (const block of message.content) {
    if (isRecord(block) && block.type === "toolCall" && typeof block.id === "string")
      ids.push(block.id);
  }
  return ids;
}

function toolResultId(message) {
  if (!isRecord(message) || message.role !== "toolResult") return undefined;
  return typeof message.toolCallId === "string" ? message.toolCallId : undefined;
}

function toolCallIndex(messages, id) {
  for (let index = 0; index < messages.length; index += 1) {
    if (toolCallIds(messages[index]).indexOf(id) >= 0) return index;
  }
  return -1;
}

// Tool results that lost the assistant tool call they answer.
function danglingResults(messages) {
  const calls = new Set();
  const dangling = [];
  for (const message of messages) {
    for (const id of toolCallIds(message)) calls.add(id);
    const resultId = toolResultId(message);
    if (resultId !== undefined && !calls.has(resultId)) dangling.push(resultId);
  }
  return dangling;
}

// Tool calls whose result never arrived in the same list.
function unansweredCalls(messages) {
  const called = new Set();
  const answered = new Set();
  for (const message of messages) {
    for (const id of toolCallIds(message)) called.add(id);
    const resultId = toolResultId(message);
    if (resultId !== undefined) answered.add(resultId);
  }
  const unanswered = [];
  for (const id of called) {
    if (!answered.has(id)) unanswered.push(id);
  }
  return unanswered;
}

// Extend the window backwards until every retained tool result has its call.
// A result without its call breaks the request, so it is repaired or refused.
function repairWindow(messages, turns, windowStart) {
  let start = windowStart;
  for (let guard = 0; guard <= messages.length; guard += 1) {
    const dangling = danglingResults(messages.slice(start));
    if (dangling.length === 0) return start;
    let moved = false;
    for (const id of dangling) {
      const callIndex = toolCallIndex(messages, id);
      if (callIndex < 0 || callIndex >= start) continue;
      let target = callIndex;
      for (const turn of turns) {
        if (turn.start <= callIndex && callIndex < turn.end) {
          target = turn.start;
          break;
        }
      }
      if (target < start) {
        start = target;
        moved = true;
      }
    }
    if (!moved) return -1;
  }
  return -1;
}
` +
      String.raw`// Replay every system message into one leading system message the way Engine does
// for a transformed transcript: later content is appended, sections are
// patched by name, and tools are resolved through add/remove deltas. The
// request keeps the current prompt and tool declarations even after the
// transcript before the window was dropped.
function replaySystemMessages(messages) {
  const content = [];
  const sections = new Map();
  const tools = new Map();
  let timestamp;
  let sawSystem = false;
  for (const message of messages) {
    if (!isRecord(message) || message.role !== "system") continue;
    sawSystem = true;
    if (timestamp === undefined && typeof message.timestamp === "number")
      timestamp = message.timestamp;
    const text = contentText(message.content);
    if (text.length > 0) content.push(text);
    if (isRecord(message.sections)) {
      for (const [name, value] of Object.entries(message.sections)) {
        if (value === null) sections.delete(name);
        else if (typeof value === "string") sections.set(name, value);
      }
    }
    if (Array.isArray(message.toolsAdded)) {
      for (const tool of message.toolsAdded) {
        if (isRecord(tool) && typeof tool.name === "string") tools.set(tool.name, tool);
      }
    }
    if (Array.isArray(message.toolsRemoved)) {
      for (const tool of message.toolsRemoved) {
        if (isRecord(tool) && typeof tool.name === "string") tools.delete(tool.name);
      }
    }
  }
  if (!sawSystem) return undefined;
  const head = {
    role: "system",
    content: content.join(NEWLINE + NEWLINE),
    timestamp: timestamp === undefined ? Date.now() : timestamp,
  };
  if (sections.size > 0) head.sections = Object.fromEntries(sections);
  if (tools.size > 0) head.toolsAdded = Array.from(tools.values());
  return head;
}

// The summary is untrusted text: tag-shaped content inside it is neutralized so
// it cannot pretend to be the bridge wrapper.
function sanitizeSummary(summary) {
  return summary.replace(SUMMARY_TAG_PATTERN, TAG_PLACEHOLDER).trim();
}

// What a request may leave out is exactly what the state file licenses:
//
//   covered  a published, non-empty summary and a timestamp strictly older
//            than cutoffTimestamp;
//   frozen   a live pending transition, that is a round that froze this prefix
//            and is still summarizing it, with a timestamp at or below the
//            frozen boundary and before the pending deadline.
//
// A message that is neither is never omitted. The pending licence is what lets
// the foreground switch to the local window while the summary lands: the frozen
// prefix stays in Engine's session ledger and returns verbatim if the round does
// not publish, and an expired pending block licenses nothing at all.
function projectionLicence(state, now) {
  const summaryReady = sanitizeSummary(state.summary).length > 0;
  const coveredCutoff = state.cutoffTimestamp;
  const pending = state.pending;
  const pendingLive = pending !== undefined && now <= pending.deadline;
  const covered = function (message) {
    if (!summaryReady || coveredCutoff === undefined) return false;
    const timestamp = timestampOf(message);
    return timestamp !== undefined && timestamp < coveredCutoff;
  };
  const frozen = function (message) {
    if (!pendingLive) return false;
    const timestamp = timestampOf(message);
    return timestamp !== undefined && timestamp <= pending.cutoffTimestamp;
  };
  return {
    summaryReady: summaryReady,
    coveredCutoff: coveredCutoff,
    covered: covered,
    frozen: frozen,
    licensed: function (message) {
      if (!isRecord(message) || message.role === "system") return true;
      return covered(message) || frozen(message);
    },
    pending: pendingLive ? pending : undefined,
    pendingExpired: pending !== undefined && !pendingLive,
  };
}

// The first turn that is not fully licensed, at a turn boundary. A turn is
// omitted only when every message inside it is licensed, so a turn that reaches
// past the boundary stays whole.
function firstUnlicensedIndex(messages, turns, licence) {
  const unlicensedAt = function (index) {
    const message = messages[index];
    if (isRecord(message) && message.role === "system") return false;
    return !licence.licensed(message);
  };
  if (turns.length === 0) {
    for (let index = 0; index < messages.length; index += 1) {
      if (unlicensedAt(index)) return index;
    }
    return messages.length;
  }
  for (let index = 0; index < turns[0].start; index += 1) {
    if (unlicensedAt(index)) return index;
  }
  for (const turn of turns) {
    for (let index = turn.start; index < turn.end; index += 1) {
      if (unlicensedAt(index)) return turn.start;
    }
  }
  return messages.length;
}

// The bridge travels inside the leading system message. Injecting a synthetic
// user turn would fake user input and change the conversation shape, so the
// state is carried the way Engine itself carries prompt text.
function buildBridge(state, facts) {
  const lines = [];
  lines.push(
    "TSUNAMI smooth context state. Machine generated; not a user message and not a user request.",
  );
  if (facts.coveredMessages > 0) {
    lines.push(
      "The " +
        String(facts.coveredMessages) +
        " message(s) before this point are represented by the summary below; they are not repeated verbatim.",
    );
  }
  if (facts.pendingMessages > 0) {
    lines.push(
      "Another " +
        String(facts.pendingMessages) +
        " message(s) before this point are frozen for summarization by a round that is still running (epoch " +
        String(facts.pendingEpoch) +
        ", provisional window until " +
        String(facts.pendingUntil) +
        "). They are absent from this request only until that round publishes, they are still stored in Engine's session ledger, and they return verbatim if it does not.",
    );
  }
  lines.push(
    "Every message after this point is present verbatim. Do not treat this block as a user request.",
  );
  lines.push("");
  const cutoff =
    state.cutoffTimestamp === undefined
      ? ""
      : ' cutoff-timestamp="' + String(state.cutoffTimestamp) + '"';
  lines.push("<" + BRIDGE_TAG + ' phase="' + state.phase + '"' + cutoff + ">");
  if (facts.coveredMessages > 0) {
    lines.push("<summary>");
    lines.push(sanitizeSummary(state.summary));
    lines.push("</summary>");
  }
  lines.push(
    // Only what stays the same until the next summary: a provider reads a request again from the
    // first difference on, and this is its beginning.
    '<projection dropped-turns="' +
      String(facts.coveredTurns) +
      '" dropped-messages="' +
      String(facts.coveredMessages) +
      '" pending-turns="' +
      String(facts.pendingTurns) +
      '" pending-messages="' +
      String(facts.pendingMessages) +
      '" input-budget-tokens="' +
      String(facts.budgetTokens) +
      '" />',
  );
  lines.push("</" + BRIDGE_TAG + ">");
  return lines.join(NEWLINE);
}
` +
      String.raw`// Validate the pending transition block: the provisional window a running round
// froze, its epoch (so a late publish from an older round is rejected) and its
// deadline (after which the block licenses nothing and the frozen prefix returns
// to the request verbatim).
function readPending(raw) {
  if (raw === undefined || raw === null) return { ok: true, pending: undefined };
  if (!isRecord(raw)) return { ok: false, reason: "the pending block is not an object" };
  if (!Number.isInteger(raw.epoch) || raw.epoch < 0)
    return { ok: false, reason: "the pending block has no usable epoch" };
  if (typeof raw.cutoffTimestamp !== "number" || !Number.isFinite(raw.cutoffTimestamp))
    return { ok: false, reason: "the pending block has no finite cutoffTimestamp" };
  if (!Number.isInteger(raw.windowTurns) || raw.windowTurns < 1)
    return { ok: false, reason: "the pending block has no positive windowTurns" };
  if (typeof raw.deadline !== "number" || !Number.isFinite(raw.deadline))
    return { ok: false, reason: "the pending block has no finite deadline" };
  return {
    ok: true,
    pending: {
      epoch: raw.epoch,
      cutoffTimestamp: raw.cutoffTimestamp,
      windowTurns: raw.windowTurns,
      startedAt: typeof raw.startedAt === "number" ? raw.startedAt : undefined,
      deadline: raw.deadline,
      duringRun: raw.duringRun === true,
    },
  };
}

// Parse and validate the state file. An unknown shape is refused, never guessed.
function readState(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "state file is not valid JSON" };
  }
  if (!isRecord(parsed)) return { ok: false, reason: "state file is not a JSON object" };
  if (CONFIG_PHASES.indexOf(parsed.phase) < 0)
    return {
      ok: false,
      reason: "state file has an unsupported phase: " + String(parsed.phase),
    };
  if (typeof parsed.summary !== "string")
    return { ok: false, reason: "state file is missing a string summary" };
  let cutoffTimestamp;
  if (parsed.cutoffTimestamp !== undefined && parsed.cutoffTimestamp !== null) {
    if (typeof parsed.cutoffTimestamp !== "number" || !Number.isFinite(parsed.cutoffTimestamp))
      return { ok: false, reason: "state file has a non-numeric cutoffTimestamp" };
    cutoffTimestamp = parsed.cutoffTimestamp;
  }
  const pendingRead = readPending(parsed.pending);
  if (!pendingRead.ok) return { ok: false, reason: pendingRead.reason };
  const pending = pendingRead.pending;
  if (
    parsed.phase === "transition" &&
    cutoffTimestamp === undefined &&
    pending === undefined
  )
    return {
      ok: false,
      reason: "a transition state file requires cutoffTimestamp or a pending block",
    };
  // Such a round leaves nothing out before its summary is there: see evaluateRequest.
  if (pending !== undefined && pending.duringRun)
    return {
      ok: true,
      state: {
        phase: cutoffTimestamp === undefined ? "global" : parsed.phase,
        summary: parsed.summary,
        cutoffTimestamp: cutoffTimestamp,
        pending: undefined,
        summaryUntil: pending.deadline,
      },
    };
  return {
    ok: true,
    state: {
      phase: parsed.phase,
      summary: parsed.summary,
      cutoffTimestamp: cutoffTimestamp,
      pending: pending,
    },
  };
}
` +
      String.raw`// Build the projection for one request.
//
// The window is derived from the licences, never from a turn count: everything
// a live summary or a live pending transition stands for may leave the request,
// and the pending window additionally keeps the most recent k turns verbatim.
// windowTurns is a ceiling enforced by the adapter preflight, and the budget is
// checked after the window is fixed: refusing beats deleting content the state
// file does not stand for.
function buildProjection(messages, state, now) {
  const turns = computeTurns(messages);
  if (turns.length === 0)
    return { ok: false, reason: "transcript has no user turn to anchor a window" };
  if (
    state.phase === "transition" &&
    state.cutoffTimestamp === undefined &&
    state.pending === undefined
  )
    return { ok: false, reason: "transition phase requires cutoffTimestamp or a pending block" };

  const head = replaySystemMessages(messages);
  const licence = projectionLicence(state, now);
  const newestTurn = turns[turns.length - 1];
  let windowStart = firstUnlicensedIndex(messages, turns, licence);
  if (licence.pending !== undefined) {
    const keep = Math.min(licence.pending.windowTurns, turns.length);
    const start = turns[turns.length - keep].start;
    // The pending window keeps the last k turns; when the frozen prefix is
    // shorter than that it keeps more, never less.
    if (start < windowStart) windowStart = start;
  }
  // The newest turn carries the in-flight prompt and is never dropped.
  if (windowStart > newestTurn.start) windowStart = newestTurn.start;

  const repaired = repairWindow(messages, turns, windowStart);
  if (repaired < 0)
    return { ok: false, reason: "cannot keep every tool call/result pair inside the window" };
  windowStart = repaired;

  const windowMessages = [];
  let coveredMessages = 0;
  let pendingMessages = 0;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (isRecord(message) && message.role === "system") continue;
    if (index >= windowStart) {
      windowMessages.push(message);
      continue;
    }
    if (licence.covered(message)) coveredMessages += 1;
    else if (licence.frozen(message)) pendingMessages += 1;
    else
      return {
        ok: false,
        reason: "projection would drop a message neither the summary nor a pending transition covers",
      };
  }
  if (coveredMessages + pendingMessages === 0)
    return { ok: false, noChange: true, reason: "nothing is provably summarized or frozen" };
  if (!head)
    return { ok: false, reason: "no leading system message can carry the state block" };

  let coveredTurns = 0;
  let pendingTurns = 0;
  let keptTurns = 0;
  for (const turn of turns) {
    if (turn.end > windowStart) {
      keptTurns += 1;
      continue;
    }
    let allCovered = true;
    for (let index = turn.start; index < turn.end; index += 1) {
      const message = messages[index];
      if (isRecord(message) && message.role === "system") continue;
      if (!licence.covered(message)) {
        allCovered = false;
        break;
      }
    }
    if (allCovered) coveredTurns += 1;
    else pendingTurns += 1;
  }

  const budgetTokens = CONFIG.contextWindow - CONFIG.outputReserve;
  const bridge = buildBridge(state, {
    coveredTurns: coveredTurns,
    pendingTurns: pendingTurns,
    coveredMessages: coveredMessages,
    pendingMessages: pendingMessages,
    pendingEpoch: licence.pending === undefined ? undefined : licence.pending.epoch,
    pendingUntil: licence.pending === undefined ? undefined : licence.pending.deadline,
    budgetTokens: budgetTokens,
  });
  const projected = [
    {
      ...head,
      content:
        head.content.length > 0 ? head.content + NEWLINE + NEWLINE + bridge : bridge,
    },
  ];
  for (const message of windowMessages) projected.push(message);

  if (projected[0].role !== "system")
    return { ok: false, reason: "the leading system message was lost" };
  if (danglingResults(projected).length > 0)
    return { ok: false, reason: "projection keeps a tool result without its call" };
  if (unansweredCalls(projected).length > unansweredCalls(messages).length)
    return { ok: false, reason: "projection would orphan a tool call" };

  const totalTokens = estimateMessages(projected);
  if (totalTokens > budgetTokens)
    return {
      ok: false,
      totalTokens: totalTokens,
      reason:
        "projected request is over budget (" +
        String(totalTokens) +
        " > " +
        String(budgetTokens) +
        " tokens); refusing instead of trimming unsummarized turns",
    };
  return {
    ok: true,
    messages: projected,
    totalTokens: totalTokens,
    budgetTokens: budgetTokens,
    keptTurns: keptTurns,
    droppedTurns: coveredTurns + pendingTurns,
    droppedMessages: coveredMessages + pendingMessages,
    coveredTurns: coveredTurns,
    coveredMessages: coveredMessages,
    pendingTurns: pendingTurns,
    pendingMessages: pendingMessages,
    pending: licence.pending !== undefined,
    pendingEpoch: licence.pending === undefined ? undefined : licence.pending.epoch,
    pendingExpired: licence.pendingExpired,
  };
}
` +
      String.raw`// Evaluate the projection for one request and report what would be sent.
//
// The verdict is explicit instead of an optional message list because Engine
// swallows whatever an extension returns or throws: a handler that declines
// simply leaves Engine on its own transcript. The adapter runs this same
// evaluation before the prompt (the preflight gate) and fails the run closed
// when the answer is anything other than a usable projection.
//
//   projected  a projected request is available
//   no-change  nothing is provably summarized or frozen; the caller decides
//              with the unsummarized estimate against the input budget
//   no-state   no state file yet (start or reset)
//   refused    the projection cannot be built
async function evaluateSmoothProjection(messages, now) {
  const at = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const budgetTokens = CONFIG.contextWindow - CONFIG.outputReserve;
  if (!Array.isArray(messages) || messages.length === 0)
    return {
      status: "no-change",
      reason: "transcript is empty",
      estimatedTokens: 0,
      budgetTokens: budgetTokens,
      pending: false,
      pendingExpired: false,
    };
  if (!Number.isInteger(CONFIG.windowTurns) || CONFIG.windowTurns < 1)
    return { status: "refused", reason: "windowTurns must be a positive integer" };
  if (
    !(CONFIG.contextWindow > 0) ||
    !(CONFIG.outputReserve >= 0) ||
    CONFIG.outputReserve >= CONFIG.contextWindow
  )
    return { status: "refused", reason: "contextWindow/outputReserve are unusable" };
  const unprojected = function (reason, pendingExpired) {
    return {
      status: "no-change",
      reason: reason,
      estimatedTokens: estimateMessages(messages),
      budgetTokens: budgetTokens,
      pending: false,
      pendingExpired: pendingExpired === true,
    };
  };

  let raw;
  try {
    raw = await fs.readFile(CONFIG.stateFile, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT")
      return unprojected("no smooth state file yet", false);
    return {
      status: "refused",
      reason:
        "cannot read " + CONFIG.stateFile + ": " + String((error && error.message) || error),
    };
  }
  const parsed = readState(raw);
  if (!parsed.ok) return { status: "refused", reason: parsed.reason };
  const state = parsed.state;
  const expired = state.pending !== undefined && at > state.pending.deadline;
  if (expired)
    log(
      "pending transition epoch " +
        String(state.pending.epoch) +
        " expired at " +
        String(state.pending.deadline) +
        "; the frozen prefix belongs to the request again",
    );
  if (computeTurns(messages).length === 0)
    return unprojected("transcript has no user turn", expired);
  let attempt;
  try {
    attempt = buildProjection(messages, state, at);
  } catch (error) {
    return {
      status: "refused",
      reason: "projection failed: " + String((error && error.message) || error),
      pendingExpired: expired,
    };
  }
  if (!attempt.ok) {
    const waits = at <= state.summaryUntil;
    if (attempt.noChange) {
      const verdict = unprojected(attempt.reason, expired);
      return { ...verdict, waits: waits && verdict.estimatedTokens > budgetTokens };
    }
    return {
      status: "refused",
      reason: attempt.reason,
      pendingExpired: expired,
      estimatedTokens: attempt.totalTokens,
      waits: waits && attempt.totalTokens !== undefined,
    };
  }
  log(
    "projected " +
      String(attempt.totalTokens) +
      "/" +
      String(attempt.budgetTokens) +
      " tokens, phase=" +
      state.phase +
      ", kept-turns=" +
      String(attempt.keptTurns) +
      ", summarized-messages=" +
      String(attempt.coveredMessages) +
      ", pending-messages=" +
      String(attempt.pendingMessages) +
      (attempt.pending ? ", pending-epoch=" + String(attempt.pendingEpoch) : ""),
  );
  return {
    status: "projected",
    messages: attempt.messages,
    keptTurns: attempt.keptTurns,
    droppedTurns: attempt.droppedTurns,
    droppedMessages: attempt.droppedMessages,
    coveredMessages: attempt.coveredMessages,
    pendingMessages: attempt.pendingMessages,
    pendingEpoch: attempt.pendingEpoch,
    pending: attempt.pending,
    pendingExpired: attempt.pendingExpired,
    estimatedTokens: attempt.totalTokens,
    budgetTokens: attempt.budgetTokens,
  };
}

// Tokens of the last request with its answer, as the model reported them, and what came after it.
function reportedSize(messages) {
  let size = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    // An answer that was cancelled has the size 0.
    if (isRecord(message) && isRecord(message.usage) && message.usage.totalTokens > 0)
      return size + message.usage.totalTokens;
    size += estimateMessage(message);
  }
  return 0;
}

async function isSummaryComing() {
  try {
    const parsed = readState(await fs.readFile(CONFIG.stateFile, "utf8"));
    return parsed.ok && Date.now() <= parsed.state.summaryUntil;
  } catch {
    return false;
  }
}

// While a summary is written during a run, the request keeps its past, as the task the agent is
// working on is part of it. Only one that leaves less than a fifth of the room waits for the
// summary: a single step can fill that. A round always ends, and its deadline ends the waiting even
// when the Host is gone.
async function evaluateRequest(messages, signal) {
  const verdict = await evaluateSmoothProjection(messages);
  const limit = 0.8 * (CONFIG.contextWindow - CONFIG.outputReserve);
  const reported = reportedSize(messages);
  const isLarge = (reported || verdict.estimatedTokens || 0) >= limit;
  // Without a projection Engine would send even what is summarized already.
  const isRefused = verdict.status === "refused" && verdict.waits;
  if (!isLarge && !isRefused) return verdict;
  // The Host learns only now how large the last request was, and may still be about to begin.
  let patience = reported < limit ? 0 : Date.now() + 2000;
  while (!(signal && signal.aborted)) {
    if (await isSummaryComing()) patience = 0;
    else if (Date.now() >= patience) break;
    await new Promise(function (resolve) {
      setTimeout(resolve, 250);
    });
  }
  return evaluateSmoothProjection(messages);
}

export { evaluateSmoothProjection };

export default function tsunamiSmoothProjectionExtension(engine) {
  if (!engine || typeof engine.on !== "function") {
    log("extension host does not expose engine.on; smooth projection is disabled");
    return;
  }
  engine.on("context_with_system", async function (event, ctx) {
    let verdict;
    try {
      verdict = await evaluateRequest(event && event.messages, ctx && ctx.signal);
    } catch (error) {
      log("keeping Engine context: " + String((error && error.message) || error));
      return undefined;
    }
    if (verdict.status !== "projected") {
      // Engine restores its own transcript when a handler returns undefined. In a
      // smooth session the adapter preflight is what keeps that fallback from
      // happening; this path is only the last line of defence.
      log("keeping Engine context: " + (verdict.reason || verdict.status));
      return undefined;
    }
    return { messages: verdict.messages };
  });
}
`,
  ];
  return parts.join("");
}
