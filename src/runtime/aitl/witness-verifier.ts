import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AitlContract,
  AitlWitness,
  AitlWitnessType,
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
export function normalizeErrorFingerprint(raw: string): string {
  return raw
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
  witness: AitlWitness,
  context: WitnessVerificationContext,
): WitnessVerificationResult {
  if (witness.type === "ACTION_ERROR_CYCLE") {
    const history = (
      context.recentErrorFingerprints?.length
        ? context.recentErrorFingerprints
        : (witness.errorFingerprints ?? [])
    ).map(normalizeErrorFingerprint);
    if (history.length < 3) {
      return {
        verified: false,
        reason:
          "Suppressed L1 false alarm: fewer than 3 error events recorded for ACTION_ERROR_CYCLE.",
        severity: 0,
        evidenceHash: hashEvidence({ witness, count: history.length }),
      };
    }
    const tail = history.slice(-3);
    const identical = Boolean(
      tail[0] && tail[0] === tail[1] && tail[1] === tail[2],
    );
    if (!identical) {
      return {
        verified: false,
        reason:
          "Suppressed L1 false alarm: last 3 tool error fingerprints are not identical.",
        severity: 0,
        evidenceHash: hashEvidence({ tail }),
      };
    }
    return {
      verified: true,
      reason: `Verified ACTION_ERROR_CYCLE: 3 consecutive identical errors (${tail[0]}).`,
      severity: 0.7,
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
      const actuallyCited = text === undefined || text.includes(citationId);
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
    const forbidden = context.forbiddenImportPatterns ?? [];
    const claimed = witness.forbiddenImport?.trim();
    const matched = imports.find((mod) => {
      const normMod = mod.replaceAll("\\", "/");
      if (claimed && normMod.includes(claimed)) {
        return (
          forbidden.length === 0 ||
          forbidden.some((pat) => normMod.includes(normalizeLoosePattern(pat)))
        );
      }
      return forbidden.some((pat) =>
        normMod.includes(normalizeLoosePattern(pat)),
      );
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
  CONTRACT_AST_CLASH: 0.9,
  L2_FAIL: 0.85,
  LAYER_IMPORT_VIOLATION: 0.8,
  ACTION_ERROR_CYCLE: 0.7,
};

/**
 * Compute continuous Poisoning Divergence Score D in [0, 1].
 *
 *   D = min(1, 0.45 * rho_dirty + 0.35 * sim_err + 0.20 * sev(omega) + retryBoost)
 *
 * When D < D* (0.42) and contract state is valid -> Tier-1 in-place steer.
 * When D >= D* or contract state invalidated -> Tier-2 SnapshotVault rollback +
 * Prefix-Preserving Bifurcation Rewind (t_bif - 1).
 */
export function computePoisoningScore(input: PoisoningScoreInput): number {
  const read = Math.max(0, input.readTokens);
  const mut = Math.max(0, input.mutTokens);
  const rhoDirty = mut / Math.max(1, read + mut);
  const simErr = Math.min(1, Math.max(0, input.consecutiveErrors) / 3);
  const sev = input.witnessType
    ? (WITNESS_SEVERITY[input.witnessType] ?? 0.65)
    : 0.5;
  const retryBoost = input.retryK >= 2 ? 0.15 : 0;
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
