import fs from "node:fs";
import path from "node:path";
import { canonicalPath } from "../paths.js";

/**
 * Cross-platform Path Lease Geometry & Symlink Escape Guard for AITL.
 *
 * Handles:
 * - macOS `/var` <-> `/private/var` canonicalization via `canonicalPath`
 * - Unicode NFC normalization (macOS APFS NFD vs Linux/Windows NFC)
 * - Windows backslashes -> POSIX `/`
 * - Case-insensitive filesystems (Windows NTFS & default macOS APFS) detected
 *   via `lstatSync(..., { bigint: true })` inode/device probing
 * - Sound conservative overlap detection between globs/prefixes/files
 */

const FORBIDDEN_TOP_SEGMENTS = new Set([".git"]);

/** Normalize a relative path or glob pattern into canonical NFC POSIX form. */
export function normalizeLeasePath(raw: string): string {
  if (typeof raw !== "string") throw new Error("Lease path must be a string");
  if (raw.includes("\0")) throw new Error("Lease path contains NUL byte");
  const normalized = raw
    .normalize("NFC")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  if (!normalized) throw new Error(`Invalid empty lease path: ${raw}`);
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Lease path must be workspace-relative: ${raw}`);
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment === ".." || segment === ".") {
      throw new Error(`Lease path must not contain traversal segments: ${raw}`);
    }
  }
  if (FORBIDDEN_TOP_SEGMENTS.has(segments[0]!.toLowerCase())) {
    throw new Error(`Lease path targets forbidden metadata directory: ${raw}`);
  }
  return normalized;
}

/** Case-fold helper when the backing volume is case-insensitive. */
export function foldPathCase(value: string, caseInsensitive: boolean): string {
  const nfc = value.normalize("NFC");
  return caseInsensitive ? nfc.toLowerCase() : nfc;
}

/**
 * Detect whether the filesystem hosting `dirPath` is case-insensitive (NTFS /
 * default APFS). Probes existing entries using `lstatSync(..., { bigint: true })`
 * `ino`/`dev` comparison — the same mechanism used in `path-policy-source.ts`.
 */
export function detectCaseInsensitiveFs(
  dirPath: string,
  override?: boolean,
): boolean {
  if (typeof override === "boolean") return override;
  const resolved = canonicalPath(dirPath);
  const probeInDir = (folder: string): boolean | undefined => {
    try {
      const entries = fs.readdirSync(folder);
      for (const name of entries) {
        const upper = name.toUpperCase();
        const lower = name.toLowerCase();
        if (upper === lower) continue;
        try {
          const statU = fs.lstatSync(path.join(folder, upper), {
            bigint: true,
          });
          const statL = fs.lstatSync(path.join(folder, lower), {
            bigint: true,
          });
          return statU.ino === statL.ino && statU.dev === statL.dev;
        } catch {
          return false;
        }
      }
    } catch {
      return undefined;
    }
    return undefined;
  };

  let cur = resolved;
  for (let depth = 0; depth < 6; depth += 1) {
    const probed = probeInDir(cur);
    if (probed !== undefined) return probed;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  // Safe platform default when directory tree has no alphabetic entries yet.
  return process.platform === "win32" || process.platform === "darwin";
}

export interface ResolvedWorkspaceTarget {
  canonicalRoot: string;
  canonicalTarget: string;
  relPath: string;
}

function resolveRelativeInsideWorkspace(
  workspaceRoot: string,
  canonicalRoot: string,
  targetPath: string,
): string {
  if (!path.isAbsolute(targetPath)) {
    const candidate = path.resolve(canonicalRoot, targetPath);
    const rel = path.relative(canonicalRoot, candidate);
    if (
      rel === ".." ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      throw new Error(`Path escapes workspace root: ${targetPath}`);
    }
    return rel;
  }

  const resolvedTarget = path.resolve(targetPath);
  // 1. Direct match against canonicalRoot (e.g. /private/var/...)
  const relCanonical = path.relative(canonicalRoot, resolvedTarget);
  if (
    relCanonical !== ".." &&
    !relCanonical.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relCanonical)
  ) {
    return relCanonical;
  }

  // 2. Direct match against un-canonicalized alias root (e.g. macOS /var/... or /tmp/...)
  const resolvedRootAlias = path.resolve(workspaceRoot);
  const relAlias = path.relative(resolvedRootAlias, resolvedTarget);
  if (
    relAlias !== ".." &&
    !relAlias.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relAlias)
  ) {
    return relAlias;
  }

  // 3. Cross-alias match (e.g. workspaceRoot is /private/var/... while targetPath is /var/...):
  //    walk ancestors of resolvedTarget until one canonicalizes to canonicalRoot, preserving
  //    trailing segments verbatim so internal symlinks inside the workspace are still caught.
  const trailing: string[] = [];
  let probe = resolvedTarget;
  for (;;) {
    try {
      if (canonicalPath(probe) === canonicalRoot) {
        return trailing.join(path.sep);
      }
    } catch {
      // keep walking up
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    trailing.unshift(path.basename(probe));
    probe = parent;
  }

  throw new Error(`Path escapes workspace root: ${targetPath}`);
}

/**
 * Resolve a target path against `workspaceRoot`, rejecting symlink escapes,
 * NUL bytes, and paths leaving the canonical workspace root (handling macOS
 * `/var` <-> `/private/var`, `/tmp` <-> `/private/tmp`, and Windows 8.3 short paths).
 */
export function canonicalizeWorkspacePath(
  workspaceRoot: string,
  targetPath: string,
): ResolvedWorkspaceTarget {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("Target path must be a non-empty string");
  }
  if (targetPath.includes("\0")) {
    throw new Error("Target path contains NUL byte");
  }
  const canonicalRoot = canonicalPath(workspaceRoot);
  const relCandidate = resolveRelativeInsideWorkspace(
    workspaceRoot,
    canonicalRoot,
    targetPath,
  );
  const candidate = path.resolve(canonicalRoot, relCandidate);

  // Walk existing ancestors inside workspace to catch any intermediate symlink escape.
  const segments = relCandidate.split(path.sep).filter(Boolean);
  let cursor = canonicalRoot;
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        // Symlink must stay contained or is rejected outright for write leases.
        throw new Error(`Symbolic link traversal denied: ${targetPath}`);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") break;
      throw error;
    }
  }

  const canonicalTarget = canonicalPath(candidate);
  const relAfterReal = path.relative(canonicalRoot, canonicalTarget);
  if (
    relAfterReal === ".." ||
    relAfterReal.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relAfterReal)
  ) {
    throw new Error(`Canonical path escapes workspace root: ${targetPath}`);
  }
  if (!relAfterReal) {
    throw new Error("Target path must reference a file inside the workspace");
  }
  const relPath = normalizeLeasePath(relAfterReal);
  return { canonicalRoot, canonicalTarget, relPath };
}

/** Compile a normalized POSIX glob (`*`, `**`, `?`) into a RegExp. */
function globToRegExp(pattern: string, caseInsensitive: boolean): RegExp {
  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
          continue;
        }
        regex += ".*";
        i += 2;
        continue;
      }
      regex += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }
    if ("\\^$.|+()[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i += 1;
  }
  regex += "$";
  return new RegExp(regex, caseInsensitive ? "i" : "");
}

/** True when `relPath` matches a normalized lease/territory glob pattern. */
export function matchPathPattern(
  relPath: string,
  pattern: string,
  caseInsensitive: boolean,
): boolean {
  const normPath = normalizeLeasePath(relPath);
  const normPat = normalizeLeasePath(pattern);
  if (normPat === "*" || normPat === "**") return true;
  if (!normPat.includes("*") && !normPat.includes("?")) {
    return (
      foldPathCase(normPath, caseInsensitive) ===
      foldPathCase(normPat, caseInsensitive)
    );
  }
  return globToRegExp(normPat, caseInsensitive).test(normPath);
}

export function matchesAnyPattern(
  relPath: string,
  patterns: readonly string[],
  caseInsensitive: boolean,
): boolean {
  return patterns.some((pat) =>
    matchPathPattern(relPath, pat, caseInsensitive),
  );
}

/** Extract the literal directory/file prefix before the first wildcard. */
function staticPrefix(pattern: string): {
  prefix: string;
  hasWildcard: boolean;
} {
  const idx = pattern.search(/[*?]/);
  if (idx < 0) return { prefix: pattern, hasWildcard: false };
  return { prefix: pattern.slice(0, idx), hasWildcard: true };
}

/**
 * Sound conservative check for whether two lease patterns could match a common
 * file (Lambda(tau_i) intersect Lambda(tau_j) != empty).
 *
 * Guarantees zero false negatives: if two patterns could possibly name the
 * same file on the active filesystem (including case-insensitive collisions on
 * NTFS / APFS), returns `true`.
 */
export function patternsOverlap(
  leftRaw: string,
  rightRaw: string,
  caseInsensitive: boolean,
): boolean {
  const left = normalizeLeasePath(leftRaw);
  const right = normalizeLeasePath(rightRaw);

  const a = staticPrefix(left);
  const b = staticPrefix(right);

  if (!a.hasWildcard && !b.hasWildcard) {
    return (
      foldPathCase(left, caseInsensitive) ===
      foldPathCase(right, caseInsensitive)
    );
  }
  if (!a.hasWildcard && b.hasWildcard) {
    return matchPathPattern(left, right, caseInsensitive);
  }
  if (a.hasWildcard && !b.hasWildcard) {
    return matchPathPattern(right, left, caseInsensitive);
  }

  // Both have wildcards: compare literal prefixes segment-by-segment.
  const leftSegs = left.split("/");
  const rightSegs = right.split("/");
  const minLen = Math.min(leftSegs.length, rightSegs.length);
  for (let i = 0; i < minLen; i += 1) {
    const ls = leftSegs[i]!;
    const rs = rightSegs[i]!;
    if (ls === "**" || rs === "**") return true;
    const lHasWild = ls.includes("*") || ls.includes("?");
    const rHasWild = rs.includes("*") || rs.includes("?");
    if (!lHasWild && !rHasWild) {
      if (
        foldPathCase(ls, caseInsensitive) !== foldPathCase(rs, caseInsensitive)
      ) {
        return false;
      }
      continue;
    }
    if (!lHasWild && rHasWild) {
      if (!globToRegExp(rs, caseInsensitive).test(ls)) return false;
      continue;
    }
    if (lHasWild && !rHasWild) {
      if (!globToRegExp(ls, caseInsensitive).test(rs)) return false;
      continue;
    }
    // Both segments contain wildcards: conservative overlap unless extensions clearly differ.
    const lExt = /\.[a-zA-Z0-9]+$/.exec(ls)?.[0];
    const rExt = /\.[a-zA-Z0-9]+$/.exec(rs)?.[0];
    if (
      lExt &&
      rExt &&
      foldPathCase(lExt, caseInsensitive) !==
        foldPathCase(rExt, caseInsensitive)
    ) {
      return false;
    }
  }
  // If lengths differ and neither ended with `**`, they cannot match the same depth.
  if (leftSegs.length !== rightSegs.length) {
    return leftSegs.includes("**") || rightSegs.includes("**");
  }
  return true;
}

/** Verify whether a task's lease pattern is contained inside team territory Gamma(g). */
export function isPatternContainedInTerritory(
  leasePatternRaw: string,
  territoryGlobs: readonly string[],
  caseInsensitive: boolean,
): boolean {
  const leasePattern = normalizeLeasePath(leasePatternRaw);
  const { hasWildcard } = staticPrefix(leasePattern);
  for (const rawTerr of territoryGlobs) {
    const terr = normalizeLeasePath(rawTerr);
    if (terr === "*" || terr === "**") return true;
    if (!hasWildcard) {
      if (matchPathPattern(leasePattern, terr, caseInsensitive)) return true;
      continue;
    }
    // Wildcard lease pattern: exact match or recursive directory prefix containment.
    if (
      foldPathCase(leasePattern, caseInsensitive) ===
      foldPathCase(terr, caseInsensitive)
    ) {
      return true;
    }
    if (terr.endsWith("/**")) {
      const dirPrefix = foldPathCase(terr.slice(0, -2), caseInsensitive); // includes '/'
      if (foldPathCase(leasePattern, caseInsensitive).startsWith(dirPrefix)) {
        return true;
      }
    }
    if (terr.endsWith("/*")) {
      const dirPrefix = foldPathCase(terr.slice(0, -1), caseInsensitive);
      const foldedLease = foldPathCase(leasePattern, caseInsensitive);
      if (
        foldedLease.startsWith(dirPrefix) &&
        !foldedLease.slice(dirPrefix.length).includes("/") &&
        !foldedLease.includes("**")
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Check whether a path is a declared shared manifest P_man (must use aitl_reg_intent). */
export function isSharedManifestPath(
  relPath: string,
  sharedManifests: readonly string[],
  caseInsensitive: boolean,
): boolean {
  return matchesAnyPattern(relPath, sharedManifests, caseInsensitive);
}
