import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AitlBlackboardStore } from "../src/runtime/aitl/blackboard-store.js";
import {
  canonicalizeWorkspacePath,
  detectCaseInsensitiveFs,
  isPatternContainedInTerritory,
  isSharedManifestPath,
  matchPathPattern,
  normalizeLeasePath,
  patternsOverlap,
} from "../src/runtime/aitl/path-lease.js";
import {
  captureWorkspaceStatMap,
  detectUnleasedShellMutations,
  evaluateAitlShellCommand,
} from "../src/runtime/aitl/shell-guard.js";
import { AitlSnapshotVault } from "../src/runtime/aitl/snapshot-vault.js";
import { resolveRelativeForWitness } from "../src/runtime/aitl/witness-verifier.js";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";
import { canonicalPath } from "../src/runtime/paths.js";
import {
  selectBifurcationAssistantEntryId,
  truncateSessionBeforeBifurcation,
} from "../src/runtime/session-fork.js";
import { RuntimeStore } from "../src/runtime/store.js";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows transient locks
    }
  }
});

describe("AITL cross-platform path-lease geometry & symlink safety", () => {
  it("normalizes Windows backslashes, macOS NFD Unicode, and rejects traversal/.git", () => {
    expect(normalizeLeasePath(".\\src\\core\\\\auth.ts")).toBe(
      "src/core/auth.ts",
    );
    // macOS APFS NFD decomposed e + combining acute vs NFC composed é
    const nfd = "docs/cafe\u0301/theory.tex";
    const nfc = "docs/caf\u00e9/theory.tex";
    expect(normalizeLeasePath(nfd)).toBe(normalizeLeasePath(nfc));
    expect(matchPathPattern(nfd, nfc, false)).toBe(true);

    expect(() => normalizeLeasePath("../secret.env")).toThrow(/traversal/i);
    expect(() => normalizeLeasePath(".git/config")).toThrow(/forbidden/i);
    expect(() => normalizeLeasePath("C:\\Windows\\System32")).toThrow(
      /workspace-relative/i,
    );
  });

  it("detects case-insensitive lease collisions (NTFS/APFS) while preserving case-sensitive separation", () => {
    expect(patternsOverlap("src/Auth.ts", "src/auth.ts", true)).toBe(true);
    expect(patternsOverlap("src/Auth.ts", "src/auth.ts", false)).toBe(false);
    expect(patternsOverlap("src/core/**", "src/Core/login.ts", true)).toBe(
      true,
    );
    expect(patternsOverlap("src/core/**", "src/ui/**", true)).toBe(false);
    expect(patternsOverlap("src/a/*.ts", "src/a/*.css", true)).toBe(false);
    // P2-1: inline `**` overlap detection & recursive territory containment
    expect(patternsOverlap("src/**.ts", "src/a/b/*.ts", true)).toBe(true);
    expect(patternsOverlap("src/**.ts", "src/a/b/*.css", true)).toBe(false);
    expect(patternsOverlap("src/a**b.ts", "src/a/x/yb.ts", true)).toBe(true);
    expect(
      isPatternContainedInTerritory("src/core/auth.ts", ["src/core/**"], true),
    ).toBe(true);
    expect(
      isPatternContainedInTerritory("src/foo/*.ts", ["src/**/*.ts"], true),
    ).toBe(true);
    expect(
      isPatternContainedInTerritory("src/foo/**/*.ts", ["src/**/*.ts"], true),
    ).toBe(true);
    expect(
      isPatternContainedInTerritory("src/foo/*.js", ["src/**/*.ts"], true),
    ).toBe(false);
    expect(
      isPatternContainedInTerritory(
        "src/core/auth_*.ts",
        ["src/core/*.ts"],
        true,
      ),
    ).toBe(true);
    expect(
      isPatternContainedInTerritory(
        "src/core/sub/auth.ts",
        ["src/core/*.ts"],
        true,
      ),
    ).toBe(false);
    expect(
      isPatternContainedInTerritory("src/ui/app.tsx", ["src/core/**"], true),
    ).toBe(false);
    expect(isSharedManifestPath("SRC/INDEX.TS", ["src/index.ts"], true)).toBe(
      true,
    );

    const probeDir = makeTempDir("tsunami-aitl-ci-");
    fs.writeFileSync(path.join(probeDir, "ProbeFile.txt"), "ok", "utf8");
    const probed = detectCaseInsensitiveFs(probeDir);
    expect(typeof probed).toBe("boolean");
    if (process.platform === "win32") expect(probed).toBe(true);
  });

  it("blocks symlink escapes inside leased workspace", () => {
    const workspace = makeTempDir("tsunami-aitl-sym-");
    const outside = makeTempDir("tsunami-aitl-out-");
    const secretFile = path.join(outside, "secret.txt");
    fs.writeFileSync(secretFile, "secret", "utf8");
    const linkPath = path.join(workspace, "src", "escape.txt");
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    try {
      fs.symlinkSync(secretFile, linkPath);
    } catch {
      // Unprivileged Windows environments without Developer Mode may forbid symlinks; skip assertion cleanly.
      return;
    }
    expect(() =>
      canonicalizeWorkspacePath(workspace, "src/escape.txt"),
    ).toThrow(/Symbolic link/i);
  });

  it("handles macOS-style symlinked root aliases (/var <-> /private/var) for absolute paths while still blocking internal symlinks", () => {
    const parent = makeTempDir("tsunami-aitl-alias-");
    const realRoot = path.join(parent, "private_root");
    const aliasRoot = path.join(parent, "var_alias");
    fs.mkdirSync(path.join(realRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(realRoot, "src", "file.ts"), "export {};\n");
    try {
      fs.symlinkSync(
        realRoot,
        aliasRoot,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch {
      return;
    }

    // Passing alias absolute path against canonicalized realRoot (macOS /var vs /private/var)
    const targetViaAlias = path.join(aliasRoot, "src", "file.ts");
    const resolved = canonicalizeWorkspacePath(
      canonicalPath(realRoot),
      targetViaAlias,
    );
    expect(resolved.relPath).toBe("src/file.ts");
    expect(
      resolveRelativeForWitness(canonicalPath(realRoot), targetViaAlias),
    ).toBe("src/file.ts");

    // Passing non-existent new file through alias still resolves cleanly
    const newViaAlias = path.join(aliasRoot, "src", "new_file.ts");
    expect(
      canonicalizeWorkspacePath(canonicalPath(realRoot), newViaAlias).relPath,
    ).toBe("src/new_file.ts");
  });
});

describe("AITL dual-platform L0 shell write-side-channel guard & permissions extension", () => {
  it("blocks Windows PowerShell and macOS/POSIX Bash file-mutating side channels while allowing tests", () => {
    // Chief (Tier 0) is banned from all shell commands
    expect(evaluateAitlShellCommand("npm test", 0).allowed).toBe(false);

    // Allowed read/verify commands for Tier 1/2
    for (const safeCmd of [
      "npx vitest run tests/auth.test.ts",
      "pytest -q tests/test_solver.py",
      "git status --short",
      "git diff src/core/auth.ts",
      "npm run typecheck 2>&1",
      "tsc --noEmit > /dev/null",
      "tsc --noEmit > $null",
      "tsc --noEmit > NUL",
      // P2-2: quoted `>` comparisons must NOT trigger redirection false positives
      'python -c "assert x > 0"',
      "node -e 'if (a > b) console.log(1)'",
      'grep "x > 0" src/core/auth.ts',
      "git -C . status --short",
      'find . -name "*.ts"',
    ]) {
      expect(evaluateAitlShellCommand(safeCmd, 2).allowed, safeCmd).toBe(true);
    }

    // Blocked Windows PowerShell & macOS/POSIX Bash write side channels
    for (const badCmd of [
      "echo hacked > src/other.ts",
      "echo sneak > /dev/null.txt",
      "echo line >> src/other.ts",
      "cat a.txt | tee src/other.ts",
      "sed -i 's/a/b/g' src/other.ts",
      "sed -i '' 's/a/b/g' src/other.ts",
      "perl -pi -e 's/a/b/' src/other.ts",
      "rm -f src/other.ts",
      "mv src/a.ts src/b.ts",
      "git checkout -- .",
      "git reset --hard HEAD",
      // P2-2: git global flags, find -delete / -exec / xargs, nested shells, multiline scripts
      "git -C . reset --hard",
      'git -C "my repo" checkout -- .',
      "find . -delete",
      "find . -type f -exec rm -f {} +",
      "find . -name '*.tmp' | xargs rm",
      'sh -c "echo hacked > src/other.ts"',
      "powershell -EncodedCommand ZQBjAGgAbwA=",
      "python -c \"assert x > 0\nopen('src/other.ts', 'w').write('x')\"",
      "Set-Content -Path src/other.ts -Value 'x'",
      "Add-Content src/other.ts 'x'",
      "Get-Process | Out-File src/other.ts",
      "Remove-Item src/other.ts -Force",
      "sc src/other.ts 'x'",
      "[System.IO.File]::WriteAllText('src/other.ts', 'x')",
      `python -c "open('src/other.ts','w').write('x')"`,
      `node -e "require('fs').writeFileSync('src/other.ts','x')"`,
    ]) {
      expect(evaluateAitlShellCommand(badCmd, 2).allowed, badCmd).toBe(false);
    }
  });

  it("enforces L0 RBAC, freeze flag, lease bounds, manifest redirect, and shell guard inside generated tsunami-permissions.mjs", async () => {
    const workspace = makeTempDir("tsunami-aitl-ext-");
    const extDir = makeTempDir("tsunami-aitl-extmod-");
    fs.mkdirSync(path.join(workspace, "src", "core"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "src", "core", "a.ts"), "export {};");
    const freezeFile = path.join(extDir, "worker.frozen");

    const source = buildPermissionExtension({
      projectRoot: workspace,
      permissionMode: "yolo",
      includeCompatibilityTools: false,
      mutatingVaultTools: [],
      aitlGuard: {
        runId: "aitl_test",
        teamId: "team-a",
        taskId: "task-1",
        attempt: 1,
        tier: 2,
        role: "worker",
        isolation: "leased",
        allowPaths: ["src/core/a.ts"],
        sharedManifests: ["src/index.ts"],
        caseInsensitive: true,
        freezeFlagFile: freezeFile,
      },
    });
    const extFile = path.join(extDir, "tsunami-permissions.mjs");
    fs.writeFileSync(extFile, source, "utf8");
    const mod = (await import(pathToFileURL(extFile).href)) as {
      decision: (event: Record<string, unknown>) => Record<string, unknown>;
      checkAitlGuardSync: (
        current: Record<string, unknown>,
      ) =>
        | { block?: boolean; reason?: string; needsCowSnapshot?: boolean }
        | undefined;
    };

    // Inside exclusive lease (even with differing case on caseInsensitive volume) -> requires CoW snapshot, allowed
    const okDecision = mod.decision({
      toolName: "write",
      input: { path: "src/core/A.ts", content: "export const x = 1;" },
    });
    const okGuard = mod.checkAitlGuardSync(okDecision);
    expect(okGuard?.block).toBeUndefined();
    expect(okGuard?.needsCowSnapshot).toBe(true);

    // Outside lease -> blocked with AITL_L0_LEASE_DENIED
    const outsideDecision = mod.decision({
      toolName: "write",
      input: { path: "src/ui/other.ts", content: "bad" },
    });
    const outsideGuard = mod.checkAitlGuardSync(outsideDecision);
    expect(outsideGuard?.block).toBe(true);
    expect(outsideGuard?.reason).toContain("AITL_L0_LEASE_DENIED");

    // Shared manifest -> redirected to aitl_reg_intent
    const manifestDecision = mod.decision({
      toolName: "edit",
      input: { path: "src/index.ts" },
    });
    const manifestGuard = mod.checkAitlGuardSync(manifestDecision);
    expect(manifestGuard?.block).toBe(true);
    expect(manifestGuard?.reason).toContain("AITL_L0_MANIFEST_REDIRECT");

    // PowerShell & macOS Bash side channels -> both blocked
    const psDecision = mod.decision({
      toolName: "powershell",
      input: { command: "Set-Content src/ui/other.ts 'hack'" },
    });
    expect(mod.checkAitlGuardSync(psDecision)?.block).toBe(true);
    const bashDecision = mod.decision({
      toolName: "bash",
      input: { command: "sed -i '' 's/a/b/g' src/ui/other.ts" },
    });
    expect(mod.checkAitlGuardSync(bashDecision)?.block).toBe(true);

    // P2-2 in generated extension: quoted `>` allowed, git -C / find -delete / multiline blocked
    expect(
      mod.checkAitlGuardSync(
        mod.decision({
          toolName: "bash",
          input: { command: 'python -c "assert x > 0"' },
        }),
      )?.block,
    ).toBeUndefined();
    expect(
      mod.checkAitlGuardSync(
        mod.decision({
          toolName: "bash",
          input: { command: "git -C . reset --hard" },
        }),
      )?.block,
    ).toBe(true);
    expect(
      mod.checkAitlGuardSync(
        mod.decision({
          toolName: "bash",
          input: { command: "find . -delete" },
        }),
      )?.block,
    ).toBe(true);
    expect(
      mod.checkAitlGuardSync(
        mod.decision({
          toolName: "bash",
          input: {
            command:
              "python -c \"assert 1 > 0\nopen('src/ui/other.ts','w').write('x')\"",
          },
        }),
      )?.block,
    ).toBe(true);

    // In-flight Freeze flag -> immediately returns AITL_PREEMPTED_IN_FLIGHT
    fs.writeFileSync(freezeFile, "frozen", "utf8");
    const frozenGuard = mod.checkAitlGuardSync(okDecision);
    expect(frozenGuard?.block).toBe(true);
    expect(frozenGuard?.reason).toContain("AITL_PREEMPTED_IN_FLIGHT");
  });

  it("detects covert unleased shell mutations via post-tool lstat comparison", () => {
    const workspace = makeTempDir("tsunami-aitl-dirty-");
    fs.mkdirSync(path.join(workspace, "src"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "src", "leased.ts"), "v1");
    fs.writeFileSync(path.join(workspace, "src", "sibling.ts"), "v1");

    const before = captureWorkspaceStatMap(workspace);
    fs.writeFileSync(path.join(workspace, "src", "leased.ts"), "v2-longer");
    fs.writeFileSync(path.join(workspace, "src", "sibling.ts"), "clobbered!!");
    const after = captureWorkspaceStatMap(workspace);

    const dirty = detectUnleasedShellMutations(
      before,
      after,
      ["src/leased.ts"],
      true,
    );
    expect(dirty).toEqual(["src/sibling.ts"]);
  });
});

describe("AITL out-of-tree CoW SnapshotVault, CRDT manifests, & t_bif-1 rewind", () => {
  it("rolls back ONLY the failed task attempt with zero sibling corruption (Theorem 3.2)", () => {
    const dataDir = makeTempDir("tsunami-aitl-data-");
    const workspace = makeTempDir("tsunami-aitl-ws-");
    const store = new RuntimeStore(dataDir);
    const vault = new AitlSnapshotVault(store.db, dataDir);

    const fileA = path.join(workspace, "src", "taskA.ts");
    const fileNew = path.join(workspace, "src", "nested", "newByA.ts");
    const siblingB = path.join(workspace, "src", "siblingB.ts");
    fs.mkdirSync(path.dirname(fileA), { recursive: true });
    fs.writeFileSync(fileA, "export const a = 1;\n", "utf8");
    fs.writeFileSync(siblingB, "export const b = 1;\n", "utf8");

    // Task A captures CoW snapshots before mutating existing fileA and creating fileNew
    vault.captureBeforeMutate({
      runId: "run_1",
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: workspace,
      targetPath: "src/taskA.ts",
    });
    vault.captureBeforeMutate({
      runId: "run_1",
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: workspace,
      targetPath: "src/nested/newByA.ts",
    });

    // Task A mutates its files while concurrent sibling Task B mutates siblingB.ts
    fs.writeFileSync(fileA, "export const a = 999; // broken\n", "utf8");
    fs.mkdirSync(path.dirname(fileNew), { recursive: true });
    fs.writeFileSync(fileNew, "export const temp = true;\n", "utf8");
    fs.writeFileSync(
      siblingB,
      "export const b = 42; // sibling progress\n",
      "utf8",
    );

    // Attempt diff works without Git
    const diff = vault.computeAttemptDiff({
      runId: "run_1",
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: workspace,
    });
    expect(diff.changedFiles).toEqual(["src/nested/newByA.ts", "src/taskA.ts"]);
    expect(diff.diffText).toContain("+export const a = 999;");

    // Surgical rollback of Task A
    const rolled = vault.rollbackAttempt({
      runId: "run_1",
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: workspace,
    });
    expect(rolled.restoredPaths).toEqual(["src/taskA.ts"]);
    expect(rolled.deletedPaths).toEqual(["src/nested/newByA.ts"]);

    // Verify Task A reverted, empty nested dir pruned, and Sibling B untouched!
    expect(fs.readFileSync(fileA, "utf8")).toBe("export const a = 1;\n");
    expect(fs.existsSync(fileNew)).toBe(false);
    expect(fs.existsSync(path.dirname(fileNew))).toBe(false);
    expect(fs.readFileSync(siblingB, "utf8")).toBe(
      "export const b = 42; // sibling progress\n",
    );

    // Snapshots live strictly out-of-tree under dataDir (zero workspace pollution)
    expect(fs.existsSync(path.join(workspace, ".aitl"))).toBe(false);
    vault.cleanupRun("run_1");
    store.close();
  });

  it("synthesizes CRDT manifest intents commutatively, idempotently, and drops failed attempts cleanly", () => {
    const dataDir = makeTempDir("tsunami-aitl-crdt-data-");
    const ws1 = makeTempDir("tsunami-aitl-crdt-ws1-");
    const ws2 = makeTempDir("tsunami-aitl-crdt-ws2-");
    const runtimeStore = new RuntimeStore(dataDir);
    const bb = new AitlBlackboardStore(runtimeStore.db);

    const run1 = bb.createRun({
      projectId: "p1",
      objective: "CRDT order 1",
      caseInsensitiveFs: true,
    });
    bb.createTeam({
      runId: run1.runId,
      teamId: "t1",
      name: "Core",
      territoryGlobs: ["src/**"],
      sharedManifests: ["src/index.ts"],
    });
    // Buffer B then A, plus a failed attempt C that gets dropped
    bb.bufferManifestIntent({
      runId: run1.runId,
      teamId: "t1",
      taskId: "taskB",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "zeta",
      declaration: 'export * from "./zeta.js";',
    });
    bb.bufferManifestIntent({
      runId: run1.runId,
      teamId: "t1",
      taskId: "taskA",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "alpha",
      declaration: 'export * from "./alpha.js";',
    });
    bb.bufferManifestIntent({
      runId: run1.runId,
      teamId: "t1",
      taskId: "taskC",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "broken",
      declaration: 'export * from "./broken.js";',
    });
    bb.dropAttemptManifestIntents(run1.runId, "taskC", 1);
    bb.commitManifestIntentsAtomic({
      runId: run1.runId,
      taskId: "taskB",
      attempt: 1,
      workspaceRoot: ws1,
    });
    bb.commitManifestIntentsAtomic({
      runId: run1.runId,
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: ws1,
    });

    // Reverse commit order (A then B) in run2 must yield byte-identical file!
    const run2 = bb.createRun({
      projectId: "p1",
      objective: "CRDT order 2",
      caseInsensitiveFs: true,
    });
    bb.createTeam({
      runId: run2.runId,
      teamId: "t1",
      name: "Core",
      territoryGlobs: ["src/**"],
      sharedManifests: ["src/index.ts"],
    });
    bb.bufferManifestIntent({
      runId: run2.runId,
      teamId: "t1",
      taskId: "taskA",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "alpha",
      declaration: 'export * from "./alpha.js";',
    });
    bb.bufferManifestIntent({
      runId: run2.runId,
      teamId: "t1",
      taskId: "taskB",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "zeta",
      declaration: 'export * from "./zeta.js";',
    });
    bb.commitManifestIntentsAtomic({
      runId: run2.runId,
      taskId: "taskA",
      attempt: 1,
      workspaceRoot: ws2,
    });
    bb.commitManifestIntentsAtomic({
      runId: run2.runId,
      taskId: "taskB",
      attempt: 1,
      workspaceRoot: ws2,
    });

    const content1 = fs.readFileSync(path.join(ws1, "src", "index.ts"), "utf8");
    const content2 = fs.readFileSync(path.join(ws2, "src", "index.ts"), "utf8");
    expect(content1).toBe(
      '// <AITL_CRDT_BEGIN>\nexport * from "./alpha.js";\nexport * from "./zeta.js";\n// <AITL_CRDT_END>\n',
    );
    expect(content1).toBe(content2);
    runtimeStore.close();
  });

  it("preserves existing manifest content outside CRDT fences (.ts and .py) and snapshots before first synthesis (P0-4)", () => {
    const dataDir = makeTempDir("tsunami-aitl-crdt-preserve-data-");
    const ws = makeTempDir("tsunami-aitl-crdt-preserve-ws-");
    const runtimeStore = new RuntimeStore(dataDir);
    const bb = new AitlBlackboardStore(runtimeStore.db);
    const vault = new AitlSnapshotVault(runtimeStore.db, dataDir);

    const tsManifest = path.join(ws, "src", "index.ts");
    const pyManifest = path.join(ws, "derivations", "manifest.py");
    fs.mkdirSync(path.dirname(tsManifest), { recursive: true });
    fs.mkdirSync(path.dirname(pyManifest), { recursive: true });
    const originalTs =
      'export const EXISTING_HEADER = "keep-me";\n// <AITL_CRDT_BEGIN>\n// old\n// <AITL_CRDT_END>\nexport const EXISTING_FOOTER = "also-keep";\n';
    const originalPy = '"""Existing scientific registry."""\nCORE_CONST = 42\n';
    fs.writeFileSync(tsManifest, originalTs, "utf8");
    fs.writeFileSync(pyManifest, originalPy, "utf8");

    const run = bb.createRun({
      projectId: "p1",
      objective: "Preserve existing manifests",
      caseInsensitiveFs: true,
    });
    bb.createTeam({
      runId: run.runId,
      teamId: "t1",
      name: "Core",
      territoryGlobs: ["src/**", "derivations/**"],
      sharedManifests: ["src/index.ts", "derivations/manifest.py"],
    });

    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task1",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "beta",
      declaration: 'export * from "./beta.js";',
    });
    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task1",
      attempt: 1,
      manifestPath: "derivations/manifest.py",
      symbolKey: "field",
      declaration: "from .field import METRIC",
    });

    const snapHook = (manifestPath: string) => {
      vault.captureBeforeMutate({
        runId: run.runId,
        taskId: "__manifest__",
        attempt: 0,
        workspaceRoot: ws,
        targetPath: manifestPath,
      });
    };

    bb.commitManifestIntentsAtomic({
      runId: run.runId,
      taskId: "task1",
      attempt: 1,
      workspaceRoot: ws,
      beforeFirstSynthesis: snapHook,
    });

    // Second task commits another symbol into the same manifests
    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task2",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "alpha",
      declaration: 'export * from "./alpha.js";',
    });
    bb.commitManifestIntentsAtomic({
      runId: run.runId,
      taskId: "task2",
      attempt: 1,
      workspaceRoot: ws,
      beforeFirstSynthesis: snapHook,
    });

    const afterTs = fs.readFileSync(tsManifest, "utf8");
    expect(afterTs).toBe(
      'export const EXISTING_HEADER = "keep-me";\n// <AITL_CRDT_BEGIN>\nexport * from "./alpha.js";\nexport * from "./beta.js";\n// <AITL_CRDT_END>\nexport const EXISTING_FOOTER = "also-keep";\n',
    );
    const afterPy = fs.readFileSync(pyManifest, "utf8");
    expect(afterPy).toContain(
      '"""Existing scientific registry."""\nCORE_CONST = 42\n',
    );
    expect(afterPy).toContain(
      "# <AITL_CRDT_BEGIN>\nfrom .field import METRIC\n# <AITL_CRDT_END>\n",
    );

    // Pre-synthesis CoW snapshot can restore the original manifests cleanly!
    vault.rollbackAttempt({
      runId: run.runId,
      taskId: "__manifest__",
      attempt: 0,
      workspaceRoot: ws,
    });
    expect(fs.readFileSync(tsManifest, "utf8")).toBe(originalTs);
    expect(fs.readFileSync(pyManifest, "utf8")).toBe(originalPy);
    vault.cleanupRun(run.runId);
    runtimeStore.close();
  });

  it("keeps identical CRDT declarations idempotent while rejecting conflicting declarations for the same symbol_key (Gap 3)", () => {
    const dataDir = makeTempDir("tsunami-aitl-crdt-conflict-data-");
    const ws = makeTempDir("tsunami-aitl-crdt-conflict-ws-");
    const runtimeStore = new RuntimeStore(dataDir);
    const bb = new AitlBlackboardStore(runtimeStore.db);

    const run = bb.createRun({
      projectId: "p1",
      objective: "CRDT conflict detection",
      caseInsensitiveFs: true,
    });
    bb.createTeam({
      runId: run.runId,
      teamId: "t1",
      name: "Core",
      territoryGlobs: ["src/**"],
      sharedManifests: ["src/index.ts"],
    });

    // Task 1 commits symbol `auth`
    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task1",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "auth",
      declaration: 'export { auth } from "./auth-v1.js";',
    });
    bb.commitManifestIntentsAtomic({
      runId: run.runId,
      taskId: "task1",
      attempt: 1,
      workspaceRoot: ws,
    });

    // Task 2 registers IDENTICAL declaration for `auth` -> idempotent!
    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task2",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "auth",
      declaration: 'export { auth } from "./auth-v1.js";',
    });
    bb.commitManifestIntentsAtomic({
      runId: run.runId,
      taskId: "task2",
      attempt: 1,
      workspaceRoot: ws,
    });
    const manifestAfterIdempotent = fs.readFileSync(
      path.join(ws, "src", "index.ts"),
      "utf8",
    );
    expect(manifestAfterIdempotent).toBe(
      '// <AITL_CRDT_BEGIN>\nexport { auth } from "./auth-v1.js";\n// <AITL_CRDT_END>\n',
    );

    // Task 3 registers CONFLICTING declaration for `auth` -> throws AITL_CRDT_SYMBOL_CONFLICT and keeps manifest intact!
    bb.bufferManifestIntent({
      runId: run.runId,
      teamId: "t1",
      taskId: "task3",
      attempt: 1,
      manifestPath: "src/index.ts",
      symbolKey: "auth",
      declaration: 'export { auth } from "./auth-v2-conflict.js";',
    });
    expect(() =>
      bb.commitManifestIntentsAtomic({
        runId: run.runId,
        taskId: "task3",
        attempt: 1,
        workspaceRoot: ws,
      }),
    ).toThrow(/AITL_CRDT_SYMBOL_CONFLICT/);
    expect(fs.readFileSync(path.join(ws, "src", "index.ts"), "utf8")).toBe(
      manifestAfterIdempotent,
    );
    runtimeStore.close();
  });

  it("truncates Engine JSONL transcript at t_bif - 1 preserving read-only exploration prefix", async () => {
    const dir = makeTempDir("tsunami-aitl-fork-");
    const sessionId = "sess_worker_1";
    const file = path.join(dir, `2026-12-28T00-00-00-000Z_${sessionId}.jsonl`);
    const lines = [
      JSON.stringify({
        type: "session",
        id: sessionId,
        cwd: dir,
        timestamp: "2026-12-28T00:00:00.000Z",
      }),
      JSON.stringify({
        type: "message",
        id: "e1",
        timestamp: "2026-12-28T00:00:01.000Z",
        message: { role: "user", content: "Inspect codebase then implement" },
      }),
      JSON.stringify({
        type: "message",
        id: "e2",
        timestamp: "2026-12-28T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", name: "read", arguments: { path: "a.ts" } },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "e3",
        timestamp: "2026-12-28T00:00:03.000Z",
        message: { role: "toolResult", content: "file content of a.ts" },
      }),
      JSON.stringify({
        type: "message",
        id: "e4_write",
        timestamp: "2026-12-28T00:00:04.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", name: "write", arguments: { path: "b.ts" } },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: "e5_bad",
        timestamp: "2026-12-28T00:00:05.000Z",
        message: { role: "toolResult", content: "poisoned failure trace" },
      }),
    ];
    fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8");

    const res = await truncateSessionBeforeBifurcation({
      sourceDir: dir,
      sourceSessionId: sessionId,
    });
    expect(res.rewound).toBe(true);
    expect(res.preservedReadPrefix).toBe(true);
    expect(res.keptEntries).toBe(4); // session header + e1 + e2 + e3
    expect(res.droppedEntries).toBe(2); // e4_write + e5_bad

    const keptIds = fs
      .readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { id?: string }).id);
    expect(keptIds).toEqual([sessionId, "e1", "e2", "e3"]);
  });

  it("preserves assistant/toolResult pairing on mixed [read, write] turns and selects assistant bifurcation ID (P1-7)", async () => {
    const dir = makeTempDir("tsunami-aitl-pair-");
    const sessionId = "sess_worker_pair";
    const file = path.join(dir, `2026-12-28T00-00-00-000Z_${sessionId}.jsonl`);
    const entries = [
      {
        type: "session",
        id: sessionId,
        cwd: dir,
        timestamp: "2026-12-28T00:00:00.000Z",
      },
      {
        type: "message",
        id: "u1",
        timestamp: "2026-12-28T00:00:01.000Z",
        message: { role: "user", content: "Inspect then write" },
      },
      {
        type: "message",
        id: "a_read",
        timestamp: "2026-12-28T00:00:02.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call_1", name: "read", arguments: {} },
          ],
        },
      },
      {
        type: "message",
        id: "tr_1",
        timestamp: "2026-12-28T00:00:03.000Z",
        message: { role: "toolResult", toolCallId: "call_1", content: "ok" },
      },
      // Mixed turn containing BOTH read and write toolCalls:
      {
        type: "message",
        id: "a_mixed",
        timestamp: "2026-12-28T00:00:04.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "call_2", name: "read", arguments: {} },
            { type: "toolCall", id: "call_3", name: "write", arguments: {} },
          ],
        },
      },
      {
        type: "message",
        id: "tr_2",
        timestamp: "2026-12-28T00:00:05.000Z",
        message: { role: "toolResult", toolCallId: "call_2", content: "ok2" },
      },
    ];

    // selectBifurcationAssistantEntryId picks a_mixed instead of trailing toolResult tr_2!
    expect(selectBifurcationAssistantEntryId(entries)).toBe("a_mixed");

    fs.writeFileSync(
      file,
      `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`,
      "utf8",
    );

    // Even if beforeTimestamp is later than tr_2 (captured inside write tool hook),
    // entryCallsMutatingTool + pair-trimming cuts cleanly before a_mixed leaving valid pairs!
    const res = await truncateSessionBeforeBifurcation({
      sourceDir: dir,
      sourceSessionId: sessionId,
      beforeTimestamp: "2026-12-28T00:00:09.000Z",
    });
    expect(res.rewound).toBe(true);
    expect(res.preservedReadPrefix).toBe(true);
    const keptIds = fs
      .readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { id?: string }).id);
    expect(keptIds).toEqual([sessionId, "u1", "a_read", "tr_1"]);
  });
});
