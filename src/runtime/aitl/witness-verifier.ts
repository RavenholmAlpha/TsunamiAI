import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AITL_DEFAULTS,
  type AitlContract,
  type AitlWitness,
  type AitlWitnessType,
} from "../../shared/aitl-contracts.js";
import { canonicalPath } from "../paths.js";
import { canonicalizeWorkspacePath, normalizeLeasePath } from "./path-lease.js";

/**
 * Deterministic Host-Side L1 Witness Verification (guarantees FPR_L1 = 0)
 * and Poisoning Divergence Score D vs D* calculator.
 *
 * Every asynchronous L1 preemption MUST attach a structured counterexample
 * witness omega. If Host-side deterministic verification returns `verified: false`,
 * the preemption is REJECTED and recorded as a suppressed false alarm.
 */

export interface WitnessVerificationContext {
  workspaceRoot: string;
  contracts: ReadonlyMap<string, AitlContract>;
  /** Forbidden cross-layer import prefixes/patterns for this team/task. */
  forbiddenImportPatterns?: readonly string[];
  /** Recorded normalized error fingerprints from recent tool_execution_end events. */
  recentErrorFingerprints?: readonly string[];
  /** Literature block IDs verified verbatim via `sci_show` in this session. */
  verifiedSciShowBlockIds?: ReadonlySet<string>;
  /** Optional direct file content override (used when checking in-memory diffs/reports). */
  observedContent?: string;
}

export interface WitnessVerificationResult {
  verified: boolean;
  reason: string;
  severity: number;
  evidenceHash: string;
}

/** Normalize a raw tool stderr/error string into a stable fingerprint. */
export function normalizeErrorFingerprint(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<TS>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<HEX>")
    .replace(/(?:[a-zA-Z]:)?[\\/][^\s:'"]+/g, "<PATH>")
    .replace(/:\d+:\d+/g, ":<LINE>:<COL>")
    .replace(/\bline\s+\d+\b/gi, "line <LINE>")
    .replace(/\s+/g, " ")
    .slice(0, 220)
    .toLowerCase();
}

const VALID_WITNESS_TYPES = new Set<AitlWitnessType>([
  "CONTRACT_AST_CLASH",
  "LAYER_IMPORT_VIOLATION",
  "ACTION_ERROR_CYCLE",
]);

function optTrimmedString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return undefined;
}

/**
 * Normalize loosely-shaped LLM witness payloads (supporting snake_case keys and
 * coercing primitive fields) into a validated `AitlWitness`.
 */
export function normalizeWitnessInput(raw: unknown): AitlWitness {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(
      "AITL_L1_WITNESS_REQUIRED: L1 preemption requires a typed witness object",
    );
  }
  const rec = raw as Record<string, unknown>;
  const rawType = String(rec.type ?? "").trim() as AitlWitnessType;
  if (!VALID_WITNESS_TYPES.has(rawType)) {
    throw new Error(
      `AITL_L1_WITNESS_INVALID: witness.type must be one of CONTRACT_AST_CLASH, LAYER_IMPORT_VIOLATION, ACTION_ERROR_CYCLE (got '${rawType || "missing"}')`,
    );
  }
  const targetPath = optTrimmedString(rec.targetPath ?? rec.target_path);
  const contractId = optTrimmedString(rec.contractId ?? rec.contract_id);
  const symbolOrField = optTrimmedString(
    rec.symbolOrField ?? rec.symbol_or_field ?? rec.symbol ?? rec.field,
  );
  const expected = optTrimmedString(rec.expected);
  const observed = optTrimmedString(rec.observed);
  const forbiddenImport = optTrimmedString(
    rec.forbiddenImport ?? rec.forbidden_import,
  );
  const unverifiedCitationId = optTrimmedString(
    rec.unverifiedCitationId ?? rec.unverified_citation_id,
  );
  const rawFps = rec.errorFingerprints ?? rec.error_fingerprints;
  const errorFingerprints = Array.isArray(rawFps)
    ? rawFps.map((fp) => String(fp ?? "").trim()).filter(Boolean)
    : typeof rawFps === "string" && rawFps.trim()
      ? [rawFps.trim()]
      : undefined;
  const summary =
    optTrimmedString(rec.summary ?? rec.reason ?? rec.description) ?? rawType;

  return {
    type: rawType,
    ...(targetPath ? { targetPath } : {}),
    ...(contractId ? { contractId } : {}),
    ...(symbolOrField ? { symbolOrField } : {}),
    ...(expected ? { expected } : {}),
    ...(observed ? { observed } : {}),
    ...(forbiddenImport ? { forbiddenImport } : {}),
    ...(unverifiedCitationId ? { unverifiedCitationId } : {}),
    ...(errorFingerprints && errorFingerprints.length > 0
      ? { errorFingerprints }
      : {}),
    summary,
  };
}

function hashEvidence(payload: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(payload))
    .digest("hex")
    .slice(0, 16);
}

function readTargetText(
  witness: AitlWitness,
  context: WitnessVerificationContext,
): string | undefined {
  if (typeof context.observedContent === "string") {
    return context.observedContent;
  }
  if (!witness.targetPath) return undefined;
  try {
    const { canonicalTarget } = canonicalizeWorkspacePath(
      context.workspaceRoot,
      witness.targetPath,
    );
    if (!fs.existsSync(canonicalTarget)) return undefined;
    return fs.readFileSync(canonicalTarget, "utf8");
  } catch {
    return undefined;
  }
}

/** Extract imported module specifiers from JS/TS/Python source text. */
export function extractImportedModules(source: string): string[] {
  const found = new Set<string>();
  const jsImport =
    /(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|require\s*\(\s*)["']([^"']+)["']/g;
  for (const match of source.matchAll(jsImport)) {
    if (match[1]) found.add(match[1].trim());
  }
  const pyFrom = /^\s*from\s+([a-zA-Z0-9_.-]+)\s+import\b/gm;
  for (const match of source.matchAll(pyFrom)) {
    if (match[1]) found.add(match[1].trim());
  }
  const pyImport = /^\s*import\s+([a-zA-Z0-9_.,\s]+)/gm;
  for (const match of source.matchAll(pyImport)) {
    for (const part of (match[1] ?? "").split(",")) {
      const mod = part
        .trim()
        .split(/\s+as\s+/i)[0]
        ?.trim();
      if (mod) found.add(mod);
    }
  }
  return [...found];
}

/**
 * Deterministic Witness Verifier (`VerifyWitness`).
 * Enforces FPR_L1 = 0 by verifying every claimed witness against real disk
 * state, active contract definitions, import AST/regex extraction, verified
 * `sci_show` logs, or recorded consecutive error fingerprints.
 */
export function verifyWitness(
  rawWitness: AitlWitness,
  context: WitnessVerificationContext,
): WitnessVerificationResult {
  let witness: AitlWitness;
  try {
    witness = normalizeWitnessInput(rawWitness);
  } catch (error) {
    return {
      verified: false,
      reason: error instanceof Error ? error.message : String(error),
      severity: 0,
      evidenceHash: hashEvidence({ witness: rawWitness }),
    };
  }

  if (witness.type === "ACTION_ERROR_CYCLE") {
    // FPR_L1 = 0: strictly verify against host-recorded tool error fingerprints,
    // never trusting caller-fabricated witness.errorFingerprints.
    const requiredStreak = AITL_DEFAULTS.l1TriggerConsecutiveErrors;
    const history = (context.recentErrorFingerprints ?? []).map(
      normalizeErrorFingerprint,
    );
    if (history.length < requiredStreak) {
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: fewer than ${requiredStreak} host-recorded error events for ACTION_ERROR_CYCLE.`,
        severity: 0,
        evidenceHash: hashEvidence({ witness, count: history.length }),
      };
    }
    const tail = history.slice(-requiredStreak);
    const identical = Boolean(tail[0] && tail.every((fp) => fp === tail[0]));
    if (!identical) {
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: last ${requiredStreak} host-recorded tool error fingerprints are not identical.`,
        severity: 0,
        evidenceHash: hashEvidence({ tail }),
      };
    }
    return {
      verified: true,
      reason: `Verified ACTION_ERROR_CYCLE: ${requiredStreak} consecutive identical errors (${tail[0]}).`,
      severity: 0.45,
      evidenceHash: hashEvidence({ cycle: tail[0] }),
    };
  }

  if (witness.type === "CONTRACT_AST_CLASH") {
    const contract = witness.contractId
      ? context.contracts.get(witness.contractId)
      : undefined;
    if (!contract) {
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: referenced contract '${witness.contractId ?? ""}' does not exist on global blackboard.`,
        severity: 0,
        evidenceHash: hashEvidence({ witness }),
      };
    }
    const text = readTargetText(witness, context);
    if (text === undefined) {
      return {
        verified: false,
        reason:
          "Suppressed L1 false alarm: target file does not exist on disk yet (cannot clash before write).",
        severity: 0,
        evidenceHash: hashEvidence({ witness }),
      };
    }

    // Sci contract clash: check metric signature, Fourier convention, or explicit observed mismatch.
    if (contract.domain === "sci" && contract.spec.sciSpec) {
      const sci = contract.spec.sciSpec;
      if (
        sci.metricSignature &&
        witness.symbolOrField === "metricSignature" &&
        witness.observed
      ) {
        const expectedNorm = sci.metricSignature.replace(/\s+/g, "");
        const observedNorm = witness.observed.replace(/\s+/g, "");
        const textNoSpace = text.replace(/\s+/g, "");
        if (
          observedNorm !== expectedNorm &&
          textNoSpace.includes(observedNorm)
        ) {
          return {
            verified: true,
            reason: `Verified Sci CONTRACT_AST_CLASH: file uses metric ${witness.observed} contradicting ${contract.contractId}@v${contract.version} (${sci.metricSignature}).`,
            severity: 0.9,
            evidenceHash: hashEvidence({
              contractId: contract.contractId,
              expected: sci.metricSignature,
              observed: witness.observed,
            }),
          };
        }
      }
      if (
        sci.fourierConvention &&
        witness.symbolOrField === "fourierConvention" &&
        witness.observed
      ) {
        const expectedNorm = sci.fourierConvention.replace(/\s+/g, "");
        const observedNorm = witness.observed.replace(/\s+/g, "");
        if (
          observedNorm !== expectedNorm &&
          text.replace(/\s+/g, "").includes(observedNorm)
        ) {
          return {
            verified: true,
            reason: `Verified Sci CONTRACT_AST_CLASH: Fourier convention ${witness.observed} contradicts ${sci.fourierConvention}.`,
            severity: 0.9,
            evidenceHash: hashEvidence({
              contractId: contract.contractId,
              observed: witness.observed,
            }),
          };
        }
      }
    }

    // Check required export or required field absence/mismatch in the actual file text.
    const requiredExports = contract.spec.exports ?? [];
    const requiredFields = contract.spec.requiredFields ?? [];
    const fieldOrSym = witness.symbolOrField?.trim();

    if (fieldOrSym && requiredExports.includes(fieldOrSym)) {
      const hasExport =
        new RegExp(
          `\\bexport\\s+(?:async\\s+)?(?:function|const|let|var|class|interface|type)\\s+${escapeRegExp(fieldOrSym)}\\b`,
        ).test(text) ||
        new RegExp(`\\bdef\\s+${escapeRegExp(fieldOrSym)}\\s*\\(`).test(text) ||
        new RegExp(`\\bclass\\s+${escapeRegExp(fieldOrSym)}\\b`).test(text) ||
        new RegExp(`export\\s*\\{[^}]*\\b${escapeRegExp(fieldOrSym)}\\b`).test(
          text,
        );
      if (!hasExport) {
        return {
          verified: true,
          reason: `Verified CONTRACT_AST_CLASH: required export '${fieldOrSym}' from ${contract.contractId}@v${contract.version} is missing in ${witness.targetPath ?? "target"}.`,
          severity: 0.9,
          evidenceHash: hashEvidence({
            contractId: contract.contractId,
            missingExport: fieldOrSym,
          }),
        };
      }
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: export '${fieldOrSym}' IS present in ${witness.targetPath ?? "target"}.`,
        severity: 0,
        evidenceHash: hashEvidence({ fieldOrSym }),
      };
    }

    if (fieldOrSym && requiredFields.includes(fieldOrSym)) {
      const hasExpected = new RegExp(
        `(?:["']${escapeRegExp(fieldOrSym)}["']|\\b${escapeRegExp(fieldOrSym)}\\b)`,
      ).test(text);
      const observedBad = witness.observed?.trim();
      const hasObservedBad = Boolean(
        observedBad && observedBad !== fieldOrSym && text.includes(observedBad),
      );
      if (!hasExpected || hasObservedBad) {
        return {
          verified: true,
          reason: `Verified CONTRACT_AST_CLASH: field '${fieldOrSym}' from ${contract.contractId}@v${contract.version} ${hasObservedBad ? `conflicts with observed '${observedBad}'` : "is missing"} in ${witness.targetPath ?? "target"}.`,
          severity: 0.9,
          evidenceHash: hashEvidence({
            contractId: contract.contractId,
            fieldOrSym,
            observedBad,
          }),
        };
      }
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: required field '${fieldOrSym}' is present without conflicting observed token.`,
        severity: 0,
        evidenceHash: hashEvidence({ fieldOrSym }),
      };
    }

    // Direct observed-vs-expected literal clash inside file
    if (
      witness.expected &&
      witness.observed &&
      witness.expected !== witness.observed &&
      text.includes(witness.observed) &&
      !text.includes(witness.expected)
    ) {
      return {
        verified: true,
        reason: `Verified CONTRACT_AST_CLASH: observed '${witness.observed}' instead of '${witness.expected}' for ${contract.contractId}@v${contract.version}.`,
        severity: 0.9,
        evidenceHash: hashEvidence({
          contractId: contract.contractId,
          expected: witness.expected,
          observed: witness.observed,
        }),
      };
    }

    return {
      verified: false,
      reason:
        "Suppressed L1 false alarm: could not deterministically reproduce claimed CONTRACT_AST_CLASH on disk.",
      severity: 0,
      evidenceHash: hashEvidence({ witness }),
    };
  }

  if (witness.type === "LAYER_IMPORT_VIOLATION") {
    // Variant A (TSUNAMI Sci): Unverified MethodCard / literature block cited without sci_show
    if (witness.unverifiedCitationId) {
      const citationId = witness.unverifiedCitationId.trim();
      const verifiedSet = context.verifiedSciShowBlockIds ?? new Set<string>();
      const text = readTargetText(witness, context);
      if (text === undefined) {
        return {
          verified: false,
          reason: `Suppressed L1 false alarm: target file not found or omitted for unverifiedCitationId '${citationId}'.`,
          severity: 0,
          evidenceHash: hashEvidence({
            citationId,
            targetPath: witness.targetPath,
          }),
        };
      }
      const actuallyCited = text.includes(citationId);
      if (actuallyCited && !verifiedSet.has(citationId)) {
        return {
          verified: true,
          reason: `Verified Sci LAYER_IMPORT_VIOLATION: citation '${citationId}' used without verbatim sci_show verification.`,
          severity: 0.8,
          evidenceHash: hashEvidence({ unverifiedCitationId: citationId }),
        };
      }
      return {
        verified: false,
        reason: `Suppressed L1 false alarm: citation '${citationId}' was verified via sci_show or not cited.`,
        severity: 0,
        evidenceHash: hashEvidence({ citationId }),
      };
    }

    // Variant B (Code): Cross-layer import actually present in source file
    const text = readTargetText(witness, context);
    if (text === undefined) {
      return {
        verified: false,
        reason:
          "Suppressed L1 false alarm: target file not found for LAYER_IMPORT_VIOLATION check.",
        severity: 0,
        evidenceHash: hashEvidence({ witness }),
      };
    }
    const imports = extractImportedModules(text);
    const forbidden = (context.forbiddenImportPatterns ?? [])
      .map((pat) => pat.trim())
      .filter(Boolean);
    if (forbidden.length === 0) {
      return {
        verified: false,
        reason:
          "Suppressed L1 false alarm: no forbiddenImportPatterns configured for this team/task (FPR_L1 = 0).",
        severity: 0,
        evidenceHash: hashEvidence({
          imports,
          claimed: witness.forbiddenImport,
        }),
      };
    }
    const claimed = witness.forbiddenImport?.trim();
    const matched = imports.find((mod) => {
      const normMod = mod.replaceAll("\\", "/");
      const violatesRule = forbidden.some((pat) =>
        normMod.includes(normalizeLoosePattern(pat)),
      );
      if (!violatesRule) return false;
      return !claimed || normMod.includes(claimed);
    });
    if (matched) {
      return {
        verified: true,
        reason: `Verified LAYER_IMPORT_VIOLATION: forbidden import '${matched}' found in ${witness.targetPath ?? "target"}.`,
        severity: 0.8,
        evidenceHash: hashEvidence({
          target: witness.targetPath,
          import: matched,
        }),
      };
    }
    return {
      verified: false,
      reason:
        "Suppressed L1 false alarm: no forbidden cross-layer import found in target file.",
      severity: 0,
      evidenceHash: hashEvidence({ imports }),
    };
  }

  return {
    verified: false,
    reason: `Unsupported witness type: ${String((witness as { type?: unknown }).type)}`,
    severity: 0,
    evidenceHash: hashEvidence({ witness }),
  };
}

function normalizeLoosePattern(pat: string): string {
  try {
    return normalizeLeasePath(pat).replace(/\/\*+$/, "");
  } catch {
    return pat.replaceAll("\\", "/").replace(/\/\*+$/, "");
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface PoisoningScoreInput {
  readTokens: number;
  mutTokens: number;
  consecutiveErrors: number;
  witnessType?: AitlWitnessType | "L2_FAIL";
  retryK: number;
}

const WITNESS_SEVERITY: Record<AitlWitnessType | "L2_FAIL", number> = {
  CONTRACT_AST_CLASH: 0.8,
  LAYER_IMPORT_VIOLATION: 0.8,
  ACTION_ERROR_CYCLE: 0.45,
  L2_FAIL: 0.45,
};

/**
 * Compute continuous Poisoning Divergence Score D in [0, 1] (Paper Eq. 7).
 *
 *   D = min(1, 0.45 * rho_dirty + 0.35 * min(1, consecutiveErrors / 2) + 0.20 * sev(omega) + retryBoost)
 *
 * where sev(omega) = 0.8 for structural/contract/layer witnesses and 0.45 for error-cycle/L2 failures,
 * and retryBoost = 0.25 when retryK >= 2.
 *
 * When D < D* (0.42) and contract state is valid -> Tier-1 in-place steer.
 * When D >= D* or contract state invalidated -> Tier-2 SnapshotVault rollback +
 * Prefix-Preserving Bifurcation Rewind (t_bif - 1).
 */
export function computePoisoningScore(input: PoisoningScoreInput): number {
  const read = Math.max(0, input.readTokens);
  const mut = Math.max(0, input.mutTokens);
  const rhoDirty = mut / Math.max(1, read + mut);
  const simErr = Math.min(1, Math.max(0, input.consecutiveErrors) / 2);
  const sev = input.witnessType
    ? (WITNESS_SEVERITY[input.witnessType] ?? 0.45)
    : 0.45;
  const retryBoost = input.retryK >= 2 ? 0.25 : 0;
  const raw = 0.45 * rhoDirty + 0.35 * simErr + 0.2 * sev + retryBoost;
  return Number(Math.min(1, Math.max(0, raw)).toFixed(4));
}

/** Resolve target directory relative path helper for tests & diagnostics. */
export function resolveRelativeForWitness(
  workspaceRoot: string,
  filePath: string,
): string {
  if (!path.isAbsolute(filePath)) return normalizeLeasePath(filePath);
  return normalizeLeasePath(
    path.relative(canonicalPath(workspaceRoot), canonicalPath(filePath)),
  );
}
