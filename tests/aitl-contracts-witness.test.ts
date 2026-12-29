import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

    // 2. Stale CAS conflict (baseVersion = 1 while contract is now v2) -> rejected!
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
  });
});
