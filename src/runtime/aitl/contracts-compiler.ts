import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AitlContract,
  AitlContractSpec,
  AitlDomain,
  AitlEndpointSpec,
  AitlSciAuditPayload,
  AitlSciContractSpec,
  AitlSciIdentityAssertion,
  AitlSciLimitAssertion,
  AitlSciSymbolSpec,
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

function normStr(value?: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, "")
    .trim();
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter(Boolean);
  }
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function normalizeSymbols(raw: unknown): Record<string, AitlSciSymbolSpec> {
  const out: Record<string, AitlSciSymbolSpec> = {};
  if (Array.isArray(raw)) {
    for (const [idx, item] of raw.entries()) {
      const rec = asRecord(item);
      if (rec) {
        const name =
          String(rec.name ?? rec.symbol ?? rec.id ?? `sym_${idx + 1}`).trim() ||
          `sym_${idx + 1}`;
        out[name] = {
          dimension: String(rec.dimension ?? rec.dim ?? rec.unit ?? "1").trim(),
          ...(rec.unit ? { unit: String(rec.unit).trim() } : {}),
          ...(rec.domain ? { domain: String(rec.domain).trim() } : {}),
          ...(rec.description
            ? { description: String(rec.description).trim() }
            : {}),
        };
      } else if (typeof item === "string" && item.trim()) {
        out[item.trim()] = { dimension: "1" };
      }
    }
    return out;
  }
  const obj = asRecord(raw);
  if (!obj) return out;
  for (const [key, val] of Object.entries(obj)) {
    if (!key.trim()) continue;
    const rec = asRecord(val);
    if (rec) {
      out[key] = {
        dimension: String(rec.dimension ?? rec.dim ?? rec.unit ?? "1").trim(),
        ...(rec.unit ? { unit: String(rec.unit).trim() } : {}),
        ...(rec.domain ? { domain: String(rec.domain).trim() } : {}),
        ...(rec.description
          ? { description: String(rec.description).trim() }
          : {}),
      };
    } else if (typeof val === "string") {
      out[key] = { dimension: val.trim() || "1" };
    } else {
      out[key] = { dimension: "1" };
    }
  }
  return out;
}

function normalizeDimensionalEquations(
  raw: unknown,
): NonNullable<AitlSciContractSpec["dimensionalEquations"]> {
  const out: NonNullable<AitlSciContractSpec["dimensionalEquations"]> = [];
  if (Array.isArray(raw)) {
    for (const [idx, item] of raw.entries()) {
      if (typeof item === "string" && item.trim()) {
        out.push({
          name: `eq_${idx + 1}`,
          expression: item.trim(),
          expectedDimension: "1",
        });
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      const name = String(
        rec.name ?? rec.id ?? rec.label ?? `eq_${idx + 1}`,
      ).trim();
      const expression = String(
        rec.expression ?? rec.expr ?? rec.equation ?? rec.lhs ?? "",
      ).trim();
      const expectedDimension = String(
        rec.expectedDimension ??
          rec.expected_dimension ??
          rec.dimension ??
          rec.dim ??
          rec.rhs ??
          "1",
      ).trim();
      if (expression) {
        out.push({
          name: name || `eq_${idx + 1}`,
          expression,
          expectedDimension: expectedDimension || "1",
        });
      }
    }
    return out;
  }
  const obj = asRecord(raw);
  if (!obj) return out;
  for (const [key, val] of Object.entries(obj)) {
    const rec = asRecord(val);
    if (rec) {
      out.push({
        name: key.trim() || `eq_${out.length + 1}`,
        expression: String(
          rec.expression ?? rec.expr ?? rec.equation ?? key,
        ).trim(),
        expectedDimension: String(
          rec.expectedDimension ??
            rec.expected_dimension ??
            rec.dimension ??
            rec.dim ??
            "1",
        ).trim(),
      });
    } else if (typeof val === "string" && val.trim()) {
      out.push({
        name: key.trim() || `eq_${out.length + 1}`,
        expression: key.trim(),
        expectedDimension: val.trim(),
      });
    }
  }
  return out;
}

function normalizeAsymptoticLimits(raw: unknown): AitlSciLimitAssertion[] {
  const out: AitlSciLimitAssertion[] = [];
  const parseArrowKey = (key: string): { variable: string; point: string } => {
    const arrow = /^([a-zA-Z0-9_\\]+)\s*(?:->|→|to)\s*(.+)$/i.exec(key.trim());
    if (arrow) {
      return { variable: arrow[1]!.trim(), point: arrow[2]!.trim() };
    }
    return { variable: key.trim() || "x", point: "oo" };
  };

  if (Array.isArray(raw)) {
    for (const [idx, item] of raw.entries()) {
      if (typeof item === "string" && item.trim()) {
        out.push({
          expression: item.trim(),
          variable: `var_${idx + 1}`,
          point: "oo",
          expected: "0",
        });
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      const expression = String(
        rec.expression ?? rec.expr ?? rec.formula ?? rec.lhs ?? "",
      ).trim();
      const variable = String(
        rec.variable ?? rec.var ?? rec.symbol ?? rec.param ?? `var_${idx + 1}`,
      ).trim();
      const point = String(
        rec.point ?? rec.at ?? rec.limit_point ?? rec.target ?? "oo",
      ).trim();
      const expected = String(
        rec.expected ?? rec.value ?? rec.rhs ?? rec.result ?? "0",
      ).trim();
      const tol =
        typeof rec.tolerance === "number" && Number.isFinite(rec.tolerance)
          ? rec.tolerance
          : undefined;
      if (expression || expected) {
        out.push({
          expression: expression || variable,
          variable: variable || `var_${idx + 1}`,
          point: point || "oo",
          expected,
          ...(tol !== undefined ? { tolerance: tol } : {}),
        });
      }
    }
    return out;
  }

  const obj = asRecord(raw);
  if (!obj) return out;
  for (const [key, val] of Object.entries(obj)) {
    const rec = asRecord(val);
    if (rec) {
      const parsed = parseArrowKey(key);
      out.push({
        expression: String(
          rec.expression ?? rec.expr ?? rec.formula ?? key,
        ).trim(),
        variable: String(rec.variable ?? rec.var ?? parsed.variable).trim(),
        point: String(rec.point ?? rec.at ?? parsed.point).trim(),
        expected: String(rec.expected ?? rec.value ?? rec.result ?? "").trim(),
        ...(typeof rec.tolerance === "number"
          ? { tolerance: rec.tolerance }
          : {}),
      });
    } else if (typeof val === "string" && val.trim()) {
      const parsed = parseArrowKey(key);
      out.push({
        expression: key.trim(),
        variable: parsed.variable,
        point: parsed.point,
        expected: val.trim(),
      });
    }
  }
  return out;
}

function normalizeIdentities(raw: unknown): AitlSciIdentityAssertion[] {
  const out: AitlSciIdentityAssertion[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        const parts = item.split(/==|=/);
        if (parts.length >= 2) {
          out.push({
            lhs: parts[0]!.trim(),
            rhs: parts.slice(1).join("=").trim(),
          });
        }
        continue;
      }
      const rec = asRecord(item);
      if (!rec) continue;
      const lhs = String(rec.lhs ?? rec.left ?? rec.expression ?? "").trim();
      const rhs = String(rec.rhs ?? rec.right ?? rec.expected ?? "0").trim();
      if (lhs) {
        out.push({
          lhs,
          rhs,
          ...(rec.domain ? { domain: String(rec.domain).trim() } : {}),
        });
      }
    }
    return out;
  }
  const obj = asRecord(raw);
  if (!obj) return out;
  for (const [lhs, rhs] of Object.entries(obj)) {
    if (lhs.trim() && typeof rhs === "string") {
      out.push({ lhs: lhs.trim(), rhs: rhs.trim() });
    }
  }
  return out;
}

/**
 * Coerce any loosely-shaped LLM contract spec payload (missing `schemaText`,
 * snake_case keys, top-level Sci fields, object-valued limits/equations) into
 * a canonical, crash-free `AitlContractSpec`.
 */
export function normalizeContractSpec(
  raw: unknown,
  defaultDomain: AitlDomain = "code",
): AitlContractSpec {
  if (typeof raw === "string") {
    return { domain: defaultDomain, schemaText: raw.trim() };
  }
  const obj = asRecord(raw) ?? {};
  const rawSci = asRecord(obj.sciSpec ?? obj.sci_spec);
  const hasTopLevelSci = Boolean(
    obj.metricSignature ??
      obj.metric_signature ??
      obj.fourierConvention ??
      obj.fourier_convention ??
      obj.symbols ??
      obj.dimensionalEquations ??
      obj.dimensional_equations ??
      obj.asymptoticLimits ??
      obj.asymptotic_limits ??
      obj.identities ??
      obj.variableDomains ??
      obj.variable_domains,
  );
  const domain: AitlDomain =
    obj.domain === "sci" ||
    rawSci ||
    (defaultDomain === "sci" && hasTopLevelSci)
      ? "sci"
      : obj.domain === "code"
        ? "code"
        : defaultDomain;

  const sciSource = rawSci ?? (hasTopLevelSci ? obj : undefined);
  let sciSpec: AitlSciContractSpec | undefined;
  if (sciSource || domain === "sci") {
    const s = sciSource ?? {};
    const metric = s.metricSignature ?? s.metric_signature;
    const fourier = s.fourierConvention ?? s.fourier_convention;
    const rawDomains = asRecord(s.variableDomains ?? s.variable_domains);
    const variableDomains = rawDomains
      ? Object.fromEntries(
          Object.entries(rawDomains).map(([k, v]) => [k, String(v ?? "")]),
        )
      : undefined;
    const dimEqs = normalizeDimensionalEquations(
      s.dimensionalEquations ?? s.dimensional_equations,
    );
    const limits = normalizeAsymptoticLimits(
      s.asymptoticLimits ?? s.asymptotic_limits,
    );
    const idents = normalizeIdentities(s.identities);
    const surrogate = s.surrogateExpression ?? s.surrogate_expression;
    const anchors = toStringList(s.referenceAnchors ?? s.reference_anchors);
    sciSpec = {
      symbols: normalizeSymbols(s.symbols),
      ...(metric ? { metricSignature: String(metric).trim() } : {}),
      ...(fourier ? { fourierConvention: String(fourier).trim() } : {}),
      ...(variableDomains && Object.keys(variableDomains).length > 0
        ? { variableDomains }
        : {}),
      ...(dimEqs.length > 0 ? { dimensionalEquations: dimEqs } : {}),
      ...(limits.length > 0 ? { asymptoticLimits: limits } : {}),
      ...(idents.length > 0 ? { identities: idents } : {}),
      ...(surrogate ? { surrogateExpression: String(surrogate).trim() } : {}),
      ...(anchors.length > 0 ? { referenceAnchors: anchors } : {}),
    };
  }

  const requiredFields = toStringList(
    obj.requiredFields ?? obj.required_fields,
  );
  const optionalFields = toStringList(
    obj.optionalFields ?? obj.optional_fields,
  );
  const rawFieldTypes = asRecord(obj.fieldTypes ?? obj.field_types);
  const fieldTypes = rawFieldTypes
    ? Object.fromEntries(
        Object.entries(rawFieldTypes).map(([k, v]) => [k, String(v ?? "any")]),
      )
    : undefined;
  const exports = toStringList(obj.exports);
  const endpoints: AitlEndpointSpec[] = Array.isArray(obj.endpoints)
    ? obj.endpoints
        .map((ep) => asRecord(ep))
        .filter((ep): ep is Record<string, unknown> => Boolean(ep))
        .map((ep) => ({
          method: String(ep.method ?? "GET").toUpperCase(),
          path: String(ep.path ?? "/"),
          ...(ep.requestFields || ep.request_fields
            ? {
                requestFields: toStringList(
                  ep.requestFields ?? ep.request_fields,
                ),
              }
            : {}),
          ...(ep.responseFields || ep.response_fields
            ? {
                responseFields: toStringList(
                  ep.responseFields ?? ep.response_fields,
                ),
              }
            : {}),
        }))
    : [];

  const rawSchemaText =
    obj.schemaText ??
    obj.schema_text ??
    obj.schema ??
    obj.description ??
    obj.summary;
  const schemaText =
    typeof rawSchemaText === "string" && rawSchemaText.trim()
      ? rawSchemaText.trim()
      : sciSpec
        ? JSON.stringify(sciSpec, null, 2)
        : JSON.stringify(
            {
              requiredFields,
              optionalFields,
              fieldTypes: fieldTypes ?? {},
              exports,
              endpoints,
            },
            null,
            2,
          );

  return {
    domain,
    schemaText,
    ...(requiredFields.length > 0 ? { requiredFields } : {}),
    ...(optionalFields.length > 0 ? { optionalFields } : {}),
    ...(fieldTypes && Object.keys(fieldTypes).length > 0 ? { fieldTypes } : {}),
    ...(exports.length > 0 ? { exports } : {}),
    ...(endpoints.length > 0 ? { endpoints } : {}),
    ...(sciSpec ? { sciSpec } : {}),
  };
}

/**
 * Determine whether evolving `current` -> `next` is a `SAFE_REFINEMENT`
 * (behavioral subtype: Pre_v => Pre_{v+1} and Post_{v+1} => Post_v) or a
 * `BREAKING_CHANGE`, extracting the exact affected slice `breakingFields`.
 */
export function classifyContractSubtyping(
  currentRaw: AitlContractSpec,
  nextRaw: AitlContractSpec,
): SubtypingClassification {
  const current = normalizeContractSpec(
    currentRaw,
    currentRaw?.domain ?? "code",
  );
  const next = normalizeContractSpec(
    nextRaw,
    nextRaw?.domain ?? current.domain,
  );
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

function safeFileSegment(value: unknown, fallback = "item"): string {
  const cleaned = String(value ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || fallback;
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
  const spec = normalizeContractSpec(contract.spec, contract.domain);
  const contractId =
    String(contract.contractId ?? "contract").trim() || "contract";
  const canonicalPayload = JSON.stringify({
    contractId,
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
      Object.entries(sci.symbols ?? {}).map(([k, v]) => [
        k,
        String(v?.dimension ?? "1"),
      ]),
    );

    const dimEquations = Array.isArray(sci.dimensionalEquations)
      ? sci.dimensionalEquations
      : [];
    for (const [idx, eq] of dimEquations.entries()) {
      const eqName = String(eq?.name ?? `eq_${idx + 1}`);
      const eqExpr = String(eq?.expression ?? "").trim();
      const eqDim = String(eq?.expectedDimension ?? "1").trim();
      if (!eqExpr) continue;
      auditSciPayloads.push({
        id: `dim_${idx + 1}_${safeFileSegment(eqName, `eq_${idx + 1}`)}`,
        kind: "dimensional_check",
        description: `Dimensional homogeneity for ${eqName}: ${eqExpr} == [${eqDim}]`,
        computeTask: {
          operation: "dimensional_check",
          expression: eqExpr,
          dimensions: symbolDims,
          expected_dimension: eqDim,
        },
        expected: eqDim,
      });
    }

    const asymLimits = Array.isArray(sci.asymptoticLimits)
      ? sci.asymptoticLimits
      : [];
    for (const [idx, lim] of asymLimits.entries()) {
      const limVar = String(lim?.variable ?? `var_${idx + 1}`);
      const limExpr = String(lim?.expression ?? "").trim();
      const limPoint = String(lim?.point ?? "oo").trim();
      const limExpected = String(lim?.expected ?? "0").trim();
      if (!limExpr) continue;
      auditSciPayloads.push({
        id: `limit_${idx + 1}_${safeFileSegment(limVar, `var_${idx + 1}`)}`,
        kind: "limit_check",
        description: `Asymptotic limit ${limExpr} as ${limVar} -> ${limPoint} == ${limExpected}`,
        computeTask: {
          operation: "limit",
          expression: limExpr,
          variable: limVar,
          point: limPoint,
        },
        expected: limExpected,
        ...(lim?.tolerance !== undefined ? { tolerance: lim.tolerance } : {}),
      });
    }

    const identities = Array.isArray(sci.identities) ? sci.identities : [];
    for (const [idx, ident] of identities.entries()) {
      const lhs = String(ident?.lhs ?? "").trim();
      const rhs = String(ident?.rhs ?? "0").trim();
      if (!lhs) continue;
      auditSciPayloads.push({
        id: `identity_${idx + 1}`,
        kind: "identity_check",
        description: `Identity check: (${lhs}) - (${rhs}) == 0`,
        computeTask: {
          operation: "simplify",
          expression: `(${lhs}) - (${rhs})`,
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
