import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AitlBlackboardStore } from "../src/runtime/aitl/blackboard-store.js";
import {
  classifyContractSubtyping,
  compileDualTwins,
  normalizeContractSpec,
} from "../src/runtime/aitl/contracts-compiler.js";
import {
  computePoisoningScore,
  normalizeErrorFingerprint,
  verifyWitness,
} from "../src/runtime/aitl/witness-verifier.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { AitlContractSpec } from "../src/shared/aitl-contracts.js";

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
    } catch {}
  }
});

describe("AITL Dual Twins compiler (Code + Sci) & Subtyping-Guided CAS-RFC", () => {
  it("compiles software and TSUNAMI Sci Dual Twins (Mock_c / Audit_c)", () => {
    const artDir = makeTempDir("tsunami-aitl-twins-");
    const codeTwins = compileDualTwins(
      {
        runId: "r1",
        contractId: "AuthDTO",
        version: 1,
        domain: "code",
        spec: {
          domain: "code",
          schemaText: "{ token: string, userId: string, expiresAt?: number }",
          requiredFields: ["token", "userId"],
          optionalFields: ["expiresAt"],
          fieldTypes: {
            token: "string",
            userId: "string",
            expiresAt: "number",
          },
          exports: ["issueToken"],
        },
      },
      artDir,
    );
    expect(codeTwins.mockArtifactPath).toBeDefined();
    expect(codeTwins.auditArtifactPath).toBeDefined();
    expect(codeTwins.mockCode).toContain("createMockPayload");
    expect(codeTwins.auditCode).toContain("auditPayload");
    expect(fs.existsSync(codeTwins.mockArtifactPath!)).toBe(true);
    expect(fs.existsSync(codeTwins.auditArtifactPath!)).toBe(true);

    const sciTwins = compileDualTwins(
      {
        runId: "r1",
        contractId: "VortexField",
        version: 1,
        domain: "sci",
        spec: {
          domain: "sci",
          schemaText: "Monochromatic dual-vortex field E(r,phi,t) in (+,-,-,-)",
          sciSpec: {
            metricSignature: "(+,-,-,-)",
            fourierConvention: "exp(-i*k*x)/(2*pi)",
            symbols: {
              r: { dimension: "L", unit: "m", domain: "(0, oo)" },
              k: { dimension: "1/L", unit: "1/m", domain: "real, > 0" },
              E0: { dimension: "M*L/(T^3*I)", unit: "V/m" },
            },
            dimensionalEquations: [
              { name: "phase", expression: "k * r", expectedDimension: "1" },
            ],
            asymptoticLimits: [
              {
                expression: "exp(-k*r)",
                variable: "r",
                point: "oo",
                expected: "0",
              },
            ],
            identities: [{ lhs: "sin(x)**2 + cos(x)**2", rhs: "1" }],
            surrogateExpression: "E0 * exp(-k*r)",
          },
        },
      },
      artDir,
    );
    expect(sciTwins.mockCode).toContain("def mock_evaluate");
    expect(sciTwins.mockCode).toContain("(+,-,-,-)");
    expect(sciTwins.auditSciPayloads.map((p) => p.kind)).toEqual([
      "dimensional_check",
      "limit_check",
      "identity_check",
      "convention_check",
    ]);
    // P0-5: verify real mathskill-compatible payloads (unit_system, symbols, equivalence)
    const dimPayload = sciTwins.auditSciPayloads[0]!.computeTask!;
    expect(dimPayload.operation).toBe("dimensional_check");
    expect(dimPayload.unit_system).toBe("si");
    expect(dimPayload.expected_dimension).toBe("1");
    expect(dimPayload.symbol_dimensions).toEqual({
      r: "L",
      k: "1/L",
      E0: "M*L/(T^3*I)",
    });

    const limPayload = sciTwins.auditSciPayloads[1]!.computeTask!;
    expect(limPayload.operation).toBe("limit");
    expect(limPayload.expected).toBe("0");
    expect(
      (limPayload.symbols as Record<string, Record<string, boolean>>).k
        ?.positive,
    ).toBe(true);
    expect(
      (limPayload.symbols as Record<string, Record<string, boolean>>).r
        ?.positive,
    ).toBe(true);

    const identPayload = sciTwins.auditSciPayloads[2]!.computeTask!;
    expect(identPayload.operation).toBe("equivalence");
    expect(identPayload.left).toBe("sin(x)**2 + cos(x)**2");
    expect(identPayload.right).toBe("1");
    expect(
      (identPayload.symbols as Record<string, Record<string, boolean>>).x?.real,
    ).toBe(true);

    // Loose / creative LLM payloads (missing schemaText, object-valued asymptoticLimits,
    // missing name/variable, top-level snake_case Sci fields) must normalize cleanly without throwing!
    const looseSpec = normalizeContractSpec(
      {
        metric_signature: "(+,-,-,-)",
        symbols: { omega: "1/T", gamma: { dim: "1/T", unit: "rad/s" } },
        dimensionalEquations: [{ equation: "gamma / omega", dimension: "1" }],
        asymptoticLimits: {
          "omega -> 0": "1 / omega_0**2",
          "omega -> oo": "-1 / omega**2",
        },
        identities: ["G(-omega) = conj(G(omega))"],
      },
      "sci",
    );
    expect(looseSpec.domain).toBe("sci");
    expect(looseSpec.schemaText.length).toBeGreaterThan(0);
    expect(looseSpec.sciSpec?.asymptoticLimits).toHaveLength(2);
    expect(looseSpec.sciSpec?.dimensionalEquations?.[0]?.name).toBe("eq_1");
    const compiledLoose = compileDualTwins({
      runId: "r1",
      contractId: "LooseOscillator",
      version: 1,
      domain: "sci",
      spec: looseSpec,
    });
    expect(compiledLoose.auditSciPayloads.length).toBeGreaterThanOrEqual(4);
  });

  it("classifies SAFE_REFINEMENT (0 preemptions) vs BREAKING_CHANGE field-sliced cascade (Delta k = 0) and rejects CAS conflicts", () => {
    const dataDir = makeTempDir("tsunami-aitl-rfc-");
    const store = new RuntimeStore(dataDir);
    const bb = new AitlBlackboardStore(store.db);

    const run = bb.createRun({
      projectId: "proj",
      objective: "Test CAS-RFC",
      domain: "sci",
      caseInsensitiveFs: true,
    });
    bb.createTeam({
      runId: run.runId,
      teamId: "derivation",
      name: "Derivation",
      territoryGlobs: ["derivations/**"],
    });
    bb.createTeam({
      runId: run.runId,
      teamId: "plotting",
      name: "Plotting",
      territoryGlobs: ["plots/**"],
    });

    const v1Spec: AitlContractSpec = {
      domain: "sci",
      schemaText: "v1 (+,-,-,-) metric, symbols r, k",
      requiredFields: ["amplitude", "phase"],
      fieldTypes: { amplitude: "number", phase: "number" },
      sciSpec: {
        metricSignature: "(+,-,-,-)",
        fourierConvention: "exp(-i*k*x)/(2*pi)",
        symbols: {
          r: { dimension: "L", unit: "m" },
          k: { dimension: "1/L", unit: "1/m" },
        },
      },
    };
    bb.publishContract({
      runId: run.runId,
      contractId: "DispersionC",
      producerTeam: "derivation",
      consumerTeams: ["plotting"],
      spec: v1Spec,
    });

    const tProd = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_prod",
      title: "Derive dispersion",
      prompt: "derive",
      allowPaths: ["derivations/disp.py"],
      pinnedContracts: { DispersionC: 1 },
      usesFields: { DispersionC: ["metricSignature", "amplitude"] },
    });
    const tConsMetric = bb.createTask({
      runId: run.runId,
      teamId: "plotting",
      taskId: "t_cons_metric",
      title: "Plot covariant tensor",
      prompt: "plot metric",
      allowPaths: ["plots/tensor.py"],
      pinnedContracts: { DispersionC: 1 },
      usesFields: { DispersionC: ["metricSignature"] },
    });
    const tConsAmplitudeOnly = bb.createTask({
      runId: run.runId,
      teamId: "plotting",
      taskId: "t_cons_amp",
      title: "Plot scalar amplitude",
      prompt: "plot amplitude",
      allowPaths: ["plots/amp.py"],
      pinnedContracts: { DispersionC: 1 },
      usesFields: { DispersionC: ["amplitude"] },
    });

    // 1. SAFE_REFINEMENT: adding optional field + optional symbol -> 0 consumer preemptions!
    const safeSpec: AitlContractSpec = {
      ...v1Spec,
      optionalFields: ["label"],
      sciSpec: {
        ...v1Spec.sciSpec!,
        symbols: {
          ...v1Spec.sciSpec!.symbols,
          omega: { dimension: "1/T", unit: "rad/s" },
        },
      },
    };
    expect(classifyContractSubtyping(v1Spec, safeSpec).isSafeSub).toBe(true);
    const safeRfc = bb.proposeContractRfc({
      runId: run.runId,
      contractId: "DispersionC",
      proposerTeam: "derivation",
      baseVersion: 1,
      reason: "Add optional label & omega metadata",
      proposedSpec: safeSpec,
    });
    const safeDecided = bb.decideRfcAtomic({
      rfcId: safeRfc.rfcId,
      approve: true,
    });
    expect(safeDecided.isSafeSub).toBe(true);
    expect(safeDecided.preemptedTaskIds).toEqual([]);
    expect(safeDecided.silentlyUpgradedTaskIds.sort()).toEqual([
      tConsAmplitudeOnly.taskId,
      tConsMetric.taskId,
    ]);
    expect(
      bb.getTask(run.runId, tConsMetric.taskId)?.pinnedContracts.DispersionC,
    ).toBe(2);

    // 2. Stale CAS conflict (baseVersion = 1 while contract is now v2) -> rejected AND persisted as cas_conflict (P1-5)!
    const staleRfc = bb.proposeContractRfc({
      runId: run.runId,
      contractId: "DispersionC",
      proposerTeam: "derivation",
      baseVersion: 1,
      reason: "Stale update",
      proposedSpec: safeSpec,
    });
    expect(() =>
      bb.decideRfcAtomic({ rfcId: staleRfc.rfcId, approve: true }),
    ).toThrow(/CAS_VERSION_CONFLICT/);
    expect(bb.getRfc(staleRfc.rfcId)?.state).toBe("cas_conflict");

    // 3. BREAKING_CHANGE: flipping metricSignature (+,-,-,-) -> (-,+,+,+)
    // Preempts ONLY t_cons_metric (NOT t_cons_amp!), with retryCount unchanged (Delta k = 0)!
    bb.updateTask(run.runId, tConsMetric.taskId, { state: "COMPLETED" });
    bb.updateTask(run.runId, tConsAmplitudeOnly.taskId, { state: "COMPLETED" });
    const breakSpec: AitlContractSpec = {
      ...safeSpec,
      sciSpec: {
        ...safeSpec.sciSpec!,
        metricSignature: "(-,+,+,+)",
      },
    };
    const brkRfc = bb.proposeContractRfc({
      runId: run.runId,
      contractId: "DispersionC",
      proposerTeam: "derivation",
      baseVersion: 2,
      reason: "Switch to mostly-plus metric convention",
      proposedSpec: breakSpec,
    });
    const brkDecided = bb.decideRfcAtomic({
      rfcId: brkRfc.rfcId,
      approve: true,
    });
    expect(brkDecided.isSafeSub).toBe(false);
    expect(brkDecided.breakingFields).toContain("metricSignature");
    expect(brkDecided.preemptedTaskIds).toContain(tConsMetric.taskId);
    expect(brkDecided.preemptedTaskIds).not.toContain(
      tConsAmplitudeOnly.taskId,
    );
    expect(bb.getTask(run.runId, tConsMetric.taskId)?.state).toBe("PENDING");
    expect(bb.getTask(run.runId, tConsMetric.taskId)?.retryCount).toBe(0);
    expect(bb.getTask(run.runId, tConsAmplitudeOnly.taskId)?.state).toBe(
      "COMPLETED",
    );
    expect(
      bb.getTask(run.runId, tProd.taskId)?.pinnedContracts.DispersionC,
    ).toBe(3);

    // P0-8: updateTask can explicitly clear nullable columns while preserving omitted fields
    bb.updateTask(run.runId, tProd.taskId, {
      workerSessionId: "ws_1",
      workerRunId: "wr_1",
      bifurcationEntryId: "e_1",
      bifurcationTimestamp: "2026-12-29T00:00:00.000Z",
      lastFailureReason: "old fail",
      pendingGuidance: "fix it",
      lastVerifiedAt: "2026-12-29T00:00:01.000Z",
    });
    bb.updateTask(run.runId, tProd.taskId, { state: "PENDING" });
    expect(bb.getTask(run.runId, tProd.taskId)?.workerSessionId).toBe("ws_1");
    const cleared = bb.updateTask(run.runId, tProd.taskId, {
      workerSessionId: undefined,
      workerRunId: undefined,
      bifurcationEntryId: undefined,
      bifurcationTimestamp: undefined,
      lastFailureReason: undefined,
      pendingGuidance: undefined,
      lastVerifiedAt: undefined,
    });
    expect(cleared.workerSessionId).toBeUndefined();
    expect(cleared.workerRunId).toBeUndefined();
    expect(cleared.bifurcationEntryId).toBeUndefined();
    expect(cleared.bifurcationTimestamp).toBeUndefined();
    expect(cleared.lastFailureReason).toBeUndefined();
    expect(cleared.pendingGuidance).toBeUndefined();
    expect(cleared.lastVerifiedAt).toBeUndefined();

    // P1-6: Transitive SUSPENDED_UPSTREAM recovery across A -> B -> C and multi-breaker accuracy
    const tA = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_chain_a",
      title: "A",
      prompt: "A",
      allowPaths: ["derivations/a.py"],
    });
    const tX = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_chain_x",
      title: "X",
      prompt: "X",
      allowPaths: ["derivations/x.py"],
    });
    const tB = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_chain_b",
      title: "B",
      prompt: "B",
      allowPaths: ["derivations/b.py"],
      dependsOn: [tA.taskId],
    });
    const tC = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_chain_c",
      title: "C",
      prompt: "C",
      allowPaths: ["derivations/c.py"],
      dependsOn: [tB.taskId],
    });
    const tJoin = bb.createTask({
      runId: run.runId,
      teamId: "derivation",
      taskId: "t_chain_join",
      title: "Join",
      prompt: "Join",
      allowPaths: ["derivations/join.py"],
      dependsOn: [tB.taskId, tX.taskId],
    });
    bb.tripCircuitBreakerAtomic({
      runId: run.runId,
      taskId: tA.taskId,
      reason: "fail A",
    });
    bb.tripCircuitBreakerAtomic({
      runId: run.runId,
      taskId: tX.taskId,
      reason: "fail X",
    });
    expect(bb.getTask(run.runId, tB.taskId)?.state).toBe("SUSPENDED_UPSTREAM");
    expect(bb.getTask(run.runId, tC.taskId)?.state).toBe("SUSPENDED_UPSTREAM");
    expect(bb.getTask(run.runId, tJoin.taskId)?.state).toBe(
      "SUSPENDED_UPSTREAM",
    );

    // Redecomposing A recovers BOTH direct B AND transitive C, while tJoin stays suspended on X!
    bb.redecomposeTaskAtomic({
      runId: run.runId,
      parentTaskId: tA.taskId,
      children: [
        {
          taskId: "t_chain_a1",
          title: "A1",
          prompt: "A1",
          allowPaths: ["derivations/a.py"],
        },
      ],
    });
    expect(bb.getTask(run.runId, tB.taskId)?.state).toBe("PENDING");
    expect(bb.getTask(run.runId, tC.taskId)?.state).toBe("PENDING");
    expect(bb.getTask(run.runId, tJoin.taskId)?.state).toBe(
      "SUSPENDED_UPSTREAM",
    );

    store.close();
  });
});

describe("AITL deterministic L1 Witness Verification (FPR_L1 = 0) & Poisoning Score D/D*", () => {
  it("verifies real CONTRACT_AST_CLASH, LAYER_IMPORT_VIOLATION (code + Sci), ACTION_ERROR_CYCLE and suppresses false alarms", () => {
    const ws = makeTempDir("tsunami-aitl-wit-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "src", "service.ts"),
      `import { db } from "../ui/forbiddenWidget.js";\nexport function wrongName() { return db; }\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(ws, "src", "derivation.tex"),
      `Using metric (-,+,+,+) and MethodCard [card_99] we obtain E = 0.\n`,
      "utf8",
    );

    const contracts = new Map([
      [
        "AuthC",
        {
          contractId: "AuthC",
          runId: "r",
          version: 1,
          domain: "code" as const,
          producerTeam: "core",
          consumerTeams: ["ui"],
          status: "active" as const,
          compiledHash: "h1",
          createdAt: "",
          updatedAt: "",
          spec: {
            domain: "code" as const,
            schemaText: "export issueToken",
            exports: ["issueToken"],
          },
        },
      ],
      [
        "SciC",
        {
          contractId: "SciC",
          runId: "r",
          version: 1,
          domain: "sci" as const,
          producerTeam: "deriv",
          consumerTeams: ["plot"],
          status: "active" as const,
          compiledHash: "h2",
          createdAt: "",
          updatedAt: "",
          spec: {
            domain: "sci" as const,
            schemaText: "metric (+,-,-,-)",
            sciSpec: {
              metricSignature: "(+,-,-,-)",
              symbols: {},
            },
          },
        },
      ],
    ]);

    // 1. Valid CONTRACT_AST_CLASH (missing export issueToken)
    expect(
      verifyWitness(
        {
          type: "CONTRACT_AST_CLASH",
          contractId: "AuthC",
          targetPath: "src/service.ts",
          symbolOrField: "issueToken",
          summary: "missing issueToken",
        },
        { workspaceRoot: ws, contracts },
      ).verified,
    ).toBe(true);

    // False alarm: file does not exist -> FPR_L1 = 0 suppressed!
    expect(
      verifyWitness(
        {
          type: "CONTRACT_AST_CLASH",
          contractId: "AuthC",
          targetPath: "src/nonexistent.ts",
          symbolOrField: "issueToken",
          summary: "premature alarm",
        },
        { workspaceRoot: ws, contracts },
      ).verified,
    ).toBe(false);

    // Sci metric contradiction -> verified
    expect(
      verifyWitness(
        {
          type: "CONTRACT_AST_CLASH",
          contractId: "SciC",
          targetPath: "src/derivation.tex",
          symbolOrField: "metricSignature",
          observed: "(-,+,+,+)",
          summary: "wrong metric sign",
        },
        { workspaceRoot: ws, contracts },
      ).verified,
    ).toBe(true);

    // 2. LAYER_IMPORT_VIOLATION (Code cross-layer + Sci unverified MethodCard citation)
    expect(
      verifyWitness(
        {
          type: "LAYER_IMPORT_VIOLATION",
          targetPath: "src/service.ts",
          forbiddenImport: "ui/forbiddenWidget",
          summary: "core imports ui",
        },
        {
          workspaceRoot: ws,
          contracts,
          forbiddenImportPatterns: ["ui/**"],
        },
      ).verified,
    ).toBe(true);

    // Sci citation without sci_show -> verified violation
    expect(
      verifyWitness(
        {
          type: "LAYER_IMPORT_VIOLATION",
          targetPath: "src/derivation.tex",
          unverifiedCitationId: "card_99",
          summary: "uncited MethodCard used as proof",
        },
        {
          workspaceRoot: ws,
          contracts,
          verifiedSciShowBlockIds: new Set(["blk_01"]),
        },
      ).verified,
    ).toBe(true);

    // Once sci_show verified card_99 -> suppressed false alarm!
    expect(
      verifyWitness(
        {
          type: "LAYER_IMPORT_VIOLATION",
          targetPath: "src/derivation.tex",
          unverifiedCitationId: "card_99",
          summary: "already verified",
        },
        {
          workspaceRoot: ws,
          contracts,
          verifiedSciShowBlockIds: new Set(["card_99"]),
        },
      ).verified,
    ).toBe(false);

    // P2-6: Omitting targetPath (or missing file) must NEVER verify an unverifiedCitationId (FPR_L1 = 0)
    expect(
      verifyWitness(
        {
          type: "LAYER_IMPORT_VIOLATION",
          unverifiedCitationId: "fabricated_block_id",
          summary: "hallucinated citation without target file",
        },
        {
          workspaceRoot: ws,
          contracts,
          verifiedSciShowBlockIds: new Set(),
        },
      ).verified,
    ).toBe(false);

    // P2-6: ACTION_ERROR_CYCLE must ONLY trust host-recorded recentErrorFingerprints (never fabricated witness fingerprints)
    expect(
      verifyWitness(
        {
          type: "ACTION_ERROR_CYCLE",
          errorFingerprints: ["fake err", "fake err", "fake err"],
          summary: "fabricated cycle",
        },
        {
          workspaceRoot: ws,
          contracts,
          recentErrorFingerprints: [],
        },
      ).verified,
    ).toBe(false);

    // P1-1: snake_case / loosely-typed witness payloads normalize safely without throwing
    expect(
      verifyWitness(
        {
          type: "CONTRACT_AST_CLASH",
          contract_id: "AuthC",
          target_path: "src/service.ts",
          symbol_or_field: "issueToken",
          observed: 123,
          summary: "snake_case witness",
        } as unknown as import("../src/shared/aitl-contracts.js").AitlWitness,
        { workspaceRoot: ws, contracts },
      ).verified,
    ).toBe(true);

    // 3. ACTION_ERROR_CYCLE: 3 identical normalized errors (despite timestamps/line numbers)
    const fp1 = normalizeErrorFingerprint(
      "2026-12-28T01:02:03Z TypeError at /tmp/a/foo.ts:12:4: cannot read x",
    );
    const fp2 = normalizeErrorFingerprint(
      "2026-12-28T01:02:09Z TypeError at C:\\temp\\b\\foo.ts:18:9: cannot read x",
    );
    expect(fp1).toBe(fp2);
    expect(
      verifyWitness(
        { type: "ACTION_ERROR_CYCLE", summary: "looping" },
        {
          workspaceRoot: ws,
          contracts,
          recentErrorFingerprints: [fp1, fp2, fp1],
        },
      ).verified,
    ).toBe(true);
    expect(
      verifyWitness(
        { type: "ACTION_ERROR_CYCLE", summary: "not a cycle" },
        {
          workspaceRoot: ws,
          contracts,
          recentErrorFingerprints: [fp1, "different error", fp1],
        },
      ).verified,
    ).toBe(false);
  });

  it("computes Poisoning Score D distinguishing Tier-1 Steer (D < D*) vs Tier-2 Rewind (D >= D*)", () => {
    const lowD = computePoisoningScore({
      readTokens: 4000,
      mutTokens: 200,
      consecutiveErrors: 0,
      witnessType: "CONTRACT_AST_CLASH",
      retryK: 0,
    });
    expect(lowD).toBeLessThan(0.42);

    const highD = computePoisoningScore({
      readTokens: 800,
      mutTokens: 2400,
      consecutiveErrors: 3,
      witnessType: "CONTRACT_AST_CLASH",
      retryK: 2,
    });
    expect(highD).toBeGreaterThanOrEqual(0.42);

    // Gap 6: Exact Paper Eq.7 calibration (sim_err = min(1, err/2), sev 0.80 vs 0.45, retryBoost = k >= 2 ? 0.25 : 0)
    expect(
      computePoisoningScore({
        readTokens: 1000,
        mutTokens: 0,
        consecutiveErrors: 0,
        witnessType: "CONTRACT_AST_CLASH",
        retryK: 0,
      }),
    ).toBeCloseTo(0.16, 4);
    expect(
      computePoisoningScore({
        readTokens: 1000,
        mutTokens: 0,
        consecutiveErrors: 0,
        witnessType: "CONTRACT_AST_CLASH",
        retryK: 1,
      }),
    ).toBeCloseTo(0.16, 4);
    expect(
      computePoisoningScore({
        readTokens: 1000,
        mutTokens: 0,
        consecutiveErrors: 0,
        witnessType: "CONTRACT_AST_CLASH",
        retryK: 2,
      }),
    ).toBeCloseTo(0.41, 4);
    expect(
      computePoisoningScore({
        readTokens: 0,
        mutTokens: 0,
        consecutiveErrors: 2,
        witnessType: "ACTION_ERROR_CYCLE",
        retryK: 0,
      }),
    ).toBeCloseTo(0.44, 4);
  });

  it("enforces Wave 2 Eq.7 errorStreakTrigger=2, fail-closed empty forbiddenImportPatterns, executable Code Audit_c, and safe numeric Sci Mock_c", async () => {
    const ws = makeTempDir("tsunami-aitl-w2-wit-");
    const artDir = makeTempDir("tsunami-aitl-w2-twins-");
    fs.mkdirSync(path.join(ws, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, "src", "service.ts"),
      `import { widget } from "../ui/widget.js";\nexport function run() { return widget; }\n`,
      "utf8",
    );

    // Gap 6: LAYER_IMPORT_VIOLATION fails closed when forbiddenImportPatterns is empty!
    expect(
      verifyWitness(
        {
          type: "LAYER_IMPORT_VIOLATION",
          targetPath: "src/service.ts",
          forbiddenImport: "ui/widget",
          summary: "no patterns configured",
        },
        {
          workspaceRoot: ws,
          contracts: new Map(),
          forbiddenImportPatterns: [],
        },
      ).verified,
    ).toBe(false);

    // Gap 6: ACTION_ERROR_CYCLE verifies at errorStreakTrigger = 2 consecutive identical host fingerprints
    const fp = normalizeErrorFingerprint("TypeError at foo.ts:10:2: boom");
    expect(
      verifyWitness(
        { type: "ACTION_ERROR_CYCLE", summary: "2-streak loop" },
        {
          workspaceRoot: ws,
          contracts: new Map(),
          recentErrorFingerprints: [fp, fp],
        },
      ).verified,
    ).toBe(true);

    // Gap 1: Executable Code Dual-Twin Audit_c (.mjs) validates payloads, runtime exports, and static source!
    const codeTwins = compileDualTwins(
      {
        runId: "r_w2",
        contractId: "BillingApi",
        version: 1,
        domain: "code",
        spec: {
          domain: "code",
          schemaText: "BillingApi contract",
          requiredFields: ["invoiceId", "amount"],
          fieldTypes: { invoiceId: "string", amount: "number" },
          exports: ["createInvoice"],
          endpoints: [{ method: "POST", path: "/api/invoices" }],
        },
      },
      artDir,
    );
    const auditMod = (await import(
      pathToFileURL(codeTwins.auditArtifactPath!).href
    )) as {
      auditPayload: (p: unknown) => { ok: boolean; errors: string[] };
      auditModuleExports: (m: Record<string, unknown>) => {
        ok: boolean;
        errors: string[];
      };
      auditSourceText: (s: string) => { ok: boolean; errors: string[] };
    };
    expect(auditMod.auditPayload({ invoiceId: "inv_1", amount: 99 }).ok).toBe(
      true,
    );
    expect(
      auditMod.auditPayload({ invoiceId: "inv_1", amount: "bad" }).ok,
    ).toBe(false);
    expect(auditMod.auditModuleExports({ createInvoice: () => null }).ok).toBe(
      true,
    );
    expect(auditMod.auditModuleExports({}).ok).toBe(false);
    expect(
      auditMod.auditSourceText(
        `export function createInvoice() { return { invoiceId: "1", amount: 10, route: "/api/invoices" }; }`,
      ).ok,
    ).toBe(true);
    const badSource = auditMod.auditSourceText(`export function other() {}`);
    expect(badSource.ok).toBe(false);
    expect(badSource.errors.length).toBeGreaterThanOrEqual(3);

    // Gap 1: Sci Mock_c evaluates SURROGATE_EXPR safely (no raw eval) and returns numeric value
    const sciTwins = compileDualTwins(
      {
        runId: "r_w2",
        contractId: "DecayWave",
        version: 1,
        domain: "sci",
        spec: {
          domain: "sci",
          schemaText: "Decay wave surrogate",
          sciSpec: {
            metricSignature: "(+,-,-,-)",
            fourierConvention: "exp(-i*k*x)/(2*pi)",
            symbols: {
              E0: { dimension: "V/m" },
              k: { dimension: "1/L" },
              r: { dimension: "L" },
            },
            surrogateExpression: "E0 * exp(-k * r)",
          },
        },
      },
      artDir,
    );
    expect(sciTwins.mockCode).toContain("_evaluate_surrogate");
    expect(sciTwins.mockCode).not.toMatch(/\beval\s*\(/);
    const venvPy = path.resolve(
      process.cwd(),
      ".venv",
      "Scripts",
      "python.exe",
    );
    const pyBin = fs.existsSync(venvPy) ? venvPy : null;
    if (pyBin) {
      const pyOut = execFileSync(
        pyBin,
        [
          "-c",
          `import importlib.util, json; spec = importlib.util.spec_from_file_location("m", r"${sciTwins.mockArtifactPath!.replace(/\\/g, "\\\\")}"); mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod); print(json.dumps(mod.mock_evaluate(E0=2.0, k=0.5, r=2.0)))`,
        ],
        { encoding: "utf8", timeout: 15_000 },
      );
      const parsed = JSON.parse(pyOut.trim()) as {
        value: number;
        metric_signature: string;
      };
      expect(parsed.value).toBeCloseTo(2 * Math.exp(-1), 6);
      expect(parsed.metric_signature).toBe("(+,-,-,-)");
    }
  });
});
