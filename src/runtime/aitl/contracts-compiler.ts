import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AitlContract,
  AitlContractSpec,
  AitlSciAuditPayload,
} from "../../shared/aitl-contracts.js";

/**
 * Contract-Compiled Dual Twins (Mock_c / Audit_c) & Subtyping-Guided CAS-RFC
 * classifier for BOTH general software engineering contracts AND TSUNAMI Sci
 * scientific derivation contracts.
 */

export interface SubtypingClassification {
  /** True iff nextSpec is a Liskov behavioral subtype of currentSpec (zero consumer preemptions). */
  isSafeSub: boolean;
  /** Fine-grained breaking slice Delta F_brk used to preempt ONLY consumers whose Uses(c) intersects it. */
  breakingFields: string[];
  summary: string;
}

function normStr(value?: string): string {
  return (value ?? "").replace(/\s+/g, "").trim();
}

/**
 * Determine whether evolving `current` -> `next` is a `SAFE_REFINEMENT`
 * (behavioral subtype: Pre_v => Pre_{v+1} and Post_{v+1} => Post_v) or a
 * `BREAKING_CHANGE`, extracting the exact affected slice `breakingFields`.
 */
export function classifyContractSubtyping(
  current: AitlContractSpec,
  next: AitlContractSpec,
): SubtypingClassification {
  const breaking = new Set<string>();

  if (current.domain !== next.domain) {
    return {
      isSafeSub: false,
      breakingFields: ["domain"],
      summary: `Contract domain changed (${current.domain} -> ${next.domain})`,
    };
  }

  // 1. Software contract subtyping rules
  const curReq = new Set(current.requiredFields ?? []);
  const nextReq = new Set(next.requiredFields ?? []);
  const curOpt = new Set(current.optionalFields ?? []);
  const nextOpt = new Set(next.optionalFields ?? []);
  const curTypes = current.fieldTypes ?? {};
  const nextTypes = next.fieldTypes ?? {};

  // Removing a previously required field breaks consumers reading it.
  for (const field of curReq) {
    if (!nextReq.has(field)) breaking.add(field);
  }
  // Adding a brand-new required field strengthens the precondition (breaks producers/callers).
  for (const field of nextReq) {
    if (!curReq.has(field)) breaking.add(field);
  }
  // Removing an existing optional field breaks consumers referencing it.
  for (const field of curOpt) {
    if (!nextOpt.has(field) && !nextReq.has(field)) breaking.add(field);
  }
  // Changing the type of any existing field is breaking.
  for (const [field, prevType] of Object.entries(curTypes)) {
    const nextType = nextTypes[field];
    if (nextType !== undefined && normStr(prevType) !== normStr(nextType)) {
      breaking.add(field);
    }
  }
  // Removing a previously promised export breaks importers.
  const nextExports = new Set(next.exports ?? []);
  for (const sym of current.exports ?? []) {
    if (!nextExports.has(sym)) breaking.add(sym);
  }
  // Endpoint compatibility
  const nextEndpointMap = new Map(
    (next.endpoints ?? []).map((ep) => [
      `${ep.method.toUpperCase()} ${ep.path}`,
      ep,
    ]),
  );
  for (const ep of current.endpoints ?? []) {
    const key = `${ep.method.toUpperCase()} ${ep.path}`;
    const updated = nextEndpointMap.get(key);
    if (!updated) {
      breaking.add(key);
      continue;
    }
    const updatedRes = new Set(updated.responseFields ?? []);
    for (const rf of ep.responseFields ?? []) {
      if (!updatedRes.has(rf)) breaking.add(rf);
    }
    const prevReqSet = new Set(ep.requestFields ?? []);
    for (const qf of updated.requestFields ?? []) {
      if (!prevReqSet.has(qf)) breaking.add(qf);
    }
  }

  // 2. Scientific derivation contract subtyping rules (TSUNAMI Sci)
  if (current.domain === "sci" || current.sciSpec || next.sciSpec) {
    const curSci = current.sciSpec;
    const nextSci = next.sciSpec;
    if (curSci && !nextSci) {
      breaking.add("sciSpec");
    } else if (curSci && nextSci) {
      if (
        curSci.metricSignature &&
        normStr(curSci.metricSignature) !== normStr(nextSci.metricSignature)
      ) {
        breaking.add("metricSignature");
      }
      if (
        curSci.fourierConvention &&
        normStr(curSci.fourierConvention) !== normStr(nextSci.fourierConvention)
      ) {
        breaking.add("fourierConvention");
      }
      const nextSymbols = nextSci.symbols ?? {};
      for (const [symName, symSpec] of Object.entries(curSci.symbols ?? {})) {
        const nextSym = nextSymbols[symName];
        if (!nextSym) {
          breaking.add(`symbol:${symName}`);
          breaking.add(symName);
          continue;
        }
        if (normStr(symSpec.dimension) !== normStr(nextSym.dimension)) {
          breaking.add(`symbol:${symName}`);
          breaking.add(symName);
        }
        if (
          symSpec.unit &&
          nextSym.unit &&
          normStr(symSpec.unit) !== normStr(nextSym.unit)
        ) {
          breaking.add(`unit:${symName}`);
          breaking.add(symName);
        }
        if (
          symSpec.domain &&
          nextSym.domain &&
          normStr(symSpec.domain) !== normStr(nextSym.domain)
        ) {
          breaking.add(`domain:${symName}`);
          breaking.add(symName);
        }
      }
      for (const [varName, dom] of Object.entries(
        curSci.variableDomains ?? {},
      )) {
        const nextDom = nextSci.variableDomains?.[varName];
        if (nextDom !== undefined && normStr(dom) !== normStr(nextDom)) {
          breaking.add(`domain:${varName}`);
          breaking.add(varName);
        }
      }
      const nextLimits = nextSci.asymptoticLimits ?? [];
      for (const lim of curSci.asymptoticLimits ?? []) {
        const match = nextLimits.find(
          (cand) =>
            normStr(cand.expression) === normStr(lim.expression) &&
            normStr(cand.variable) === normStr(lim.variable) &&
            normStr(cand.point) === normStr(lim.point),
        );
        if (!match || normStr(match.expected) !== normStr(lim.expected)) {
          breaking.add(`limit:${lim.variable}->${lim.point}`);
        }
      }
      const nextEqs = nextSci.dimensionalEquations ?? [];
      for (const eq of curSci.dimensionalEquations ?? []) {
        const match = nextEqs.find((cand) => cand.name === eq.name);
        if (
          !match ||
          normStr(match.expectedDimension) !== normStr(eq.expectedDimension)
        ) {
          breaking.add(`dim_eq:${eq.name}`);
        }
      }
    }
  }

  const breakingFields = [...breaking].sort();
  const isSafeSub = breakingFields.length === 0;
  return {
    isSafeSub,
    breakingFields,
    summary: isSafeSub
      ? "SAFE_REFINEMENT: behavioral subtype preserved (0 consumer preemptions)"
      : `BREAKING_CHANGE: affected slice [${breakingFields.join(", ")}]`,
  };
}

export interface CompiledDualTwins {
  compiledHash: string;
  mockCode: string;
  auditCode: string;
  auditSciPayloads: AitlSciAuditPayload[];
  mockArtifactPath?: string;
  auditArtifactPath?: string;
}

function safeFileSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]+/g, "_");
}

function defaultMockValueForType(typeStr: string | undefined, field: string) {
  const t = (typeStr ?? "string").toLowerCase();
  if (t.includes("number") || t.includes("int") || t.includes("float")) {
    return 1;
  }
  if (t.includes("bool")) return true;
  if (t.includes("array") || t.endsWith("[]")) return [];
  if (t.includes("object") || t.includes("record")) return {};
  return `mock_${field}`;
}

/**
 * Deterministically compile a Layer-1 Global Contract `sigma` into Dual Twins:
 * - `Mock_c`: Consumer-side stub (software mock module OR dimensionally/asymptotically
 *   consistent scientific surrogate function for parallel plotting/report teams).
 * - `Audit_c`: Producer-side conformance oracle (executable contract assertion module
 *   OR `sci_compute` dimensional/limit/identity compliance payloads).
 */
export function compileDualTwins(
  contract: Pick<
    AitlContract,
    "runId" | "contractId" | "version" | "domain" | "spec"
  >,
  artifactDir?: string,
): CompiledDualTwins {
  const spec = contract.spec;
  const canonicalPayload = JSON.stringify({
    contractId: contract.contractId,
    version: contract.version,
    domain: contract.domain,
    spec,
  });
  const compiledHash = crypto
    .createHash("sha256")
    .update(canonicalPayload)
    .digest("hex");

  let mockCode: string;
  let auditCode: string;
  const auditSciPayloads: AitlSciAuditPayload[] = [];
  let mockExt = ".mjs";
  let auditExt = ".mjs";

  if (contract.domain === "sci" || spec.sciSpec) {
    mockExt = ".py";
    auditExt = ".json";
    const sci = spec.sciSpec ?? { symbols: {} };
    const symbolNames = Object.keys(sci.symbols ?? {});
    const surrogateExpr =
      sci.surrogateExpression?.trim() ||
      (symbolNames.length > 0 ? symbolNames.join(" * ") : "1.0");

    mockCode = [
      `# Auto-compiled AITL Sci Dual Twin (Mock_c) for ${contract.contractId}@v${contract.version}`,
      `# Metric: ${sci.metricSignature ?? "unspecified"} | Fourier: ${sci.fourierConvention ?? "unspecified"}`,
      `CONTRACT_ID = ${JSON.stringify(contract.contractId)}`,
      `CONTRACT_VERSION = ${contract.version}`,
      `METRIC_SIGNATURE = ${JSON.stringify(sci.metricSignature ?? null)}`,
      `FOURIER_CONVENTION = ${JSON.stringify(sci.fourierConvention ?? null)}`,
      `SYMBOLS = ${JSON.stringify(sci.symbols ?? {}, null, 2)}`,
      `VARIABLE_DOMAINS = ${JSON.stringify(sci.variableDomains ?? {}, null, 2)}`,
      `SURROGATE_EXPR = ${JSON.stringify(surrogateExpr)}`,
      ``,
      `def mock_evaluate(**kwargs):`,
      `    """Dimensionally and asymptotically valid surrogate stub for downstream plotting/report teams."""`,
      `    return {`,
      `        "contract_id": CONTRACT_ID,`,
      `        "version": CONTRACT_VERSION,`,
      `        "metric_signature": METRIC_SIGNATURE,`,
      `        "fourier_convention": FOURIER_CONVENTION,`,
      `        "surrogate_expression": SURROGATE_EXPR,`,
      `        "inputs": kwargs,`,
      `    }`,
      ``,
    ].join("\n");

    // Compile deterministic sci_compute Audit_c payloads
    const symbolDims = Object.fromEntries(
      Object.entries(sci.symbols ?? {}).map(([k, v]) => [k, v.dimension]),
    );

    for (const [idx, eq] of (sci.dimensionalEquations ?? []).entries()) {
      auditSciPayloads.push({
        id: `dim_${idx + 1}_${safeFileSegment(eq.name)}`,
        kind: "dimensional_check",
        description: `Dimensional homogeneity for ${eq.name}: ${eq.expression} == [${eq.expectedDimension}]`,
        computeTask: {
          operation: "dimensional_check",
          expression: eq.expression,
          dimensions: symbolDims,
          expected_dimension: eq.expectedDimension,
        },
        expected: eq.expectedDimension,
      });
    }

    for (const [idx, lim] of (sci.asymptoticLimits ?? []).entries()) {
      auditSciPayloads.push({
        id: `limit_${idx + 1}_${safeFileSegment(lim.variable)}`,
        kind: "limit_check",
        description: `Asymptotic limit ${lim.expression} as ${lim.variable} -> ${lim.point} == ${lim.expected}`,
        computeTask: {
          operation: "limit",
          expression: lim.expression,
          variable: lim.variable,
          point: lim.point,
        },
        expected: lim.expected,
        ...(lim.tolerance !== undefined ? { tolerance: lim.tolerance } : {}),
      });
    }

    for (const [idx, ident] of (sci.identities ?? []).entries()) {
      auditSciPayloads.push({
        id: `identity_${idx + 1}`,
        kind: "identity_check",
        description: `Identity check: (${ident.lhs}) - (${ident.rhs}) == 0`,
        computeTask: {
          operation: "simplify",
          expression: `(${ident.lhs}) - (${ident.rhs})`,
        },
        expected: "0",
      });
    }

    if (sci.metricSignature || sci.fourierConvention) {
      auditSciPayloads.push({
        id: "conventions_signature",
        kind: "convention_check",
        description: `Verify declared metric (${sci.metricSignature ?? "any"}) and Fourier (${sci.fourierConvention ?? "any"}) conventions`,
        expected: JSON.stringify({
          metricSignature: sci.metricSignature ?? null,
          fourierConvention: sci.fourierConvention ?? null,
        }),
      });
    }

    auditCode = JSON.stringify(
      {
        contractId: contract.contractId,
        version: contract.version,
        domain: "sci",
        compiledHash,
        metricSignature: sci.metricSignature ?? null,
        fourierConvention: sci.fourierConvention ?? null,
        symbols: sci.symbols ?? {},
        payloads: auditSciPayloads,
      },
      null,
      2,
    );
  } else {
    // Software engineering Dual Twins (ESM Mock_c + Audit_c)
    const reqFields = spec.requiredFields ?? [];
    const optFields = spec.optionalFields ?? [];
    const fieldTypes = spec.fieldTypes ?? {};
    const sampleObj: Record<string, unknown> = {};
    for (const f of [...reqFields, ...optFields]) {
      sampleObj[f] = defaultMockValueForType(fieldTypes[f], f);
    }

    mockCode = [
      `// Auto-compiled AITL Dual Twin (Mock_c) for ${contract.contractId}@v${contract.version}`,
      `export const CONTRACT_META = ${JSON.stringify({ contractId: contract.contractId, version: contract.version, requiredFields: reqFields, optionalFields: optFields, fieldTypes, exports: spec.exports ?? [], endpoints: spec.endpoints ?? [] }, null, 2)};`,
      `export function createMockPayload(overrides = {}) {`,
      `  return { ...${JSON.stringify(sampleObj, null, 2)}, ...overrides };`,
      `}`,
      ``,
    ].join("\n");

    auditCode = [
      `// Auto-compiled AITL Dual Twin (Audit_c) for ${contract.contractId}@v${contract.version}`,
      `export const CONTRACT_SPEC = ${JSON.stringify({ contractId: contract.contractId, version: contract.version, requiredFields: reqFields, optionalFields: optFields, fieldTypes, exports: spec.exports ?? [], endpoints: spec.endpoints ?? [] }, null, 2)};`,
      `export function auditPayload(payload) {`,
      `  const errors = [];`,
      `  if (!payload || typeof payload !== "object") return { ok: false, errors: ["Payload must be an object"] };`,
      `  for (const field of CONTRACT_SPEC.requiredFields) {`,
      `    if (!(field in payload) || payload[field] === undefined) errors.push("Missing required field: " + field);`,
      `  }`,
      `  for (const [field, expectedType] of Object.entries(CONTRACT_SPEC.fieldTypes)) {`,
      `    if (!(field in payload) || payload[field] === undefined) continue;`,
      `    const val = payload[field];`,
      `    const norm = String(expectedType).toLowerCase();`,
      `    if (norm === "string" && typeof val !== "string") errors.push("Field " + field + " expected string");`,
      `    if ((norm === "number" || norm === "integer" || norm === "float") && typeof val !== "number") errors.push("Field " + field + " expected number");`,
      `    if (norm === "boolean" && typeof val !== "boolean") errors.push("Field " + field + " expected boolean");`,
      `    if ((norm === "array" || norm.endsWith("[]")) && !Array.isArray(val)) errors.push("Field " + field + " expected array");`,
      `  }`,
      `  return { ok: errors.length === 0, errors };`,
      `}`,
      `export function auditModuleExports(mod) {`,
      `  const errors = [];`,
      `  for (const sym of CONTRACT_SPEC.exports) {`,
      `    if (!(sym in mod)) errors.push("Missing required export: " + sym);`,
      `  }`,
      `  return { ok: errors.length === 0, errors };`,
      `}`,
      ``,
    ].join("\n");
  }

  let mockArtifactPath: string | undefined;
  let auditArtifactPath: string | undefined;
  if (artifactDir) {
    fs.mkdirSync(artifactDir, { recursive: true });
    const base = `${safeFileSegment(contract.contractId)}_v${contract.version}`;
    mockArtifactPath = path.join(artifactDir, `mock_${base}${mockExt}`);
    auditArtifactPath = path.join(artifactDir, `audit_${base}${auditExt}`);
    fs.writeFileSync(mockArtifactPath, mockCode, "utf8");
    fs.writeFileSync(auditArtifactPath, auditCode, "utf8");
  }

  return {
    compiledHash,
    mockCode,
    auditCode,
    auditSciPayloads,
    ...(mockArtifactPath ? { mockArtifactPath } : {}),
    ...(auditArtifactPath ? { auditArtifactPath } : {}),
  };
}
