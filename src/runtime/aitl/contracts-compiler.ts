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

const MATHSKILL_RESERVED_NAMES = new Set([
  "pi",
  "E",
  "EulerGamma",
  "I",
  "oo",
  "zoo",
  "nan",
  "True",
  "False",
  "None",
  // Elementary & special functions in mathskill expressions.py
  "sin",
  "cos",
  "tan",
  "cot",
  "sec",
  "csc",
  "asin",
  "acos",
  "atan",
  "atan2",
  "sinh",
  "cosh",
  "tanh",
  "asinh",
  "acosh",
  "atanh",
  "exp",
  "log",
  "ln",
  "sqrt",
  "Abs",
  "abs",
  "sign",
  "re",
  "im",
  "conjugate",
  "conj",
  "arg",
  "besselj",
  "bessely",
  "besseli",
  "besselk",
  "hankel1",
  "hankel2",
  "jn",
  "yn",
  "airyai",
  "airybi",
  "airyaiprime",
  "airybiprime",
  "laguerre",
  "assoc_laguerre",
  "hermite",
  "legendre",
  "assoc_legendre",
  "chebyshevt",
  "chebyshevu",
  "gegenbauer",
  "jacobi",
  "sph_harm",
  "lg_mode_radial",
  "gamma",
  "loggamma",
  "digamma",
  "polygamma",
  "beta",
  "erf",
  "erfc",
  "erfi",
  "fresnels",
  "fresnelc",
  "Si",
  "Ci",
  "Ei",
  "li",
  "hyper1f1",
  "hyper2f1",
  "Heaviside",
  "DiracDelta",
  "KroneckerDelta",
  "factorial",
  "binomial",
  "zeta",
  "polylog",
]);

const SI_BASE_OR_ALIAS_RE =
  /\b(?:M|L|T|I|Theta|N|J|velocity|acceleration|force|power|pressure|frequency|charge|voltage|electric_field|magnetic_field|kg|m|s|A|K|mol)\b/;
const NATURAL_DIM_RE = /\b(?:E|GeV|MeV|eV|cross_section)\b/;

function inferSymbolAssumptions(
  spec?: AitlSciSymbolSpec,
  extraDomain?: string,
): Record<string, boolean> {
  const combined = `${spec?.domain ?? ""} ${extraDomain ?? ""}`
    .trim()
    .toLowerCase();
  if (!combined) return { real: true };
  if (combined.includes("complex")) return { complex: true };
  const out: Record<string, boolean> = { real: true };
  if (
    combined.includes("positive") ||
    /(?:^|[\s,(])>\s*0\b/.test(combined) ||
    combined.includes("(0,")
  ) {
    out.positive = true;
  } else if (
    combined.includes("nonnegative") ||
    combined.includes(">= 0") ||
    combined.includes("[0,")
  ) {
    out.nonnegative = true;
  } else if (
    combined.includes("negative") ||
    /(?:^|[\s,(])<\s*0\b/.test(combined) ||
    combined.includes(", 0)")
  ) {
    out.negative = true;
  }
  if (combined.includes("nonzero") || combined.includes("!= 0")) {
    out.nonzero = true;
  }
  if (/\b(?:integer|int)\b/.test(combined)) {
    out.integer = true;
  } else if (combined.includes("rational")) {
    out.rational = true;
  }
  return out;
}

function buildMathskillSymbols(
  declaredSymbols: Record<string, AitlSciSymbolSpec> | undefined,
  variableDomains: Record<string, string> | undefined,
  expressions: readonly string[],
  fallbackDomain?: string,
): Record<string, Record<string, boolean>> {
  const out: Record<string, Record<string, boolean>> = {};
  for (const [name, spec] of Object.entries(declaredSymbols ?? {})) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) continue;
    if (MATHSKILL_RESERVED_NAMES.has(name)) continue;
    out[name] = inferSymbolAssumptions(
      spec,
      variableDomains?.[name] ?? fallbackDomain,
    );
  }
  // Auto-declare any free identifier symbols referenced in expressions so
  // SymPy equivalence / limit never crashes on undeclared dummy variables (e.g. `x`).
  const identRe = /\b([A-Za-z][A-Za-z0-9_]{0,63})\b/g;
  for (const expr of expressions) {
    if (!expr) continue;
    for (const match of expr.matchAll(identRe)) {
      const name = match[1]!;
      const endIdx = (match.index ?? 0) + name.length;
      const nextChar = expr.slice(endIdx).trimStart()[0];
      if (nextChar === "(") continue; // function call, not scalar symbol
      if (MATHSKILL_RESERVED_NAMES.has(name) || name in out) continue;
      out[name] = inferSymbolAssumptions(
        undefined,
        variableDomains?.[name] ?? fallbackDomain,
      );
    }
  }
  return out;
}

function detectDimensionalUnitSystem(
  symbolDims: Record<string, string>,
  expectedDim: string,
): "si" | "natural" | "auto" {
  const allVals = [...Object.values(symbolDims), expectedDim];
  if (allVals.some((val) => SI_BASE_OR_ALIAS_RE.test(val))) return "si";
  if (allVals.some((val) => NATURAL_DIM_RE.test(val))) return "natural";
  return "auto";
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
      `import ast`,
      `import math`,
      ``,
      `CONTRACT_ID = ${JSON.stringify(contract.contractId)}`,
      `CONTRACT_VERSION = ${contract.version}`,
      `METRIC_SIGNATURE = ${JSON.stringify(sci.metricSignature ?? null)}`,
      `FOURIER_CONVENTION = ${JSON.stringify(sci.fourierConvention ?? null)}`,
      `SYMBOLS = ${JSON.stringify(sci.symbols ?? {}, null, 2)}`,
      `VARIABLE_DOMAINS = ${JSON.stringify(sci.variableDomains ?? {}, null, 2)}`,
      `SURROGATE_EXPR = ${JSON.stringify(surrogateExpr)}`,
      ``,
      `_SAFE_FUNCS = {`,
      `    "sin": math.sin, "cos": math.cos, "tan": math.tan,`,
      `    "asin": math.asin, "acos": math.acos, "atan": math.atan,`,
      `    "sinh": math.sinh, "cosh": math.cosh, "tanh": math.tanh,`,
      `    "exp": math.exp, "log": math.log, "sqrt": math.sqrt,`,
      `    "abs": abs, "Abs": abs,`,
      `}`,
      `_SAFE_CONSTS = {"pi": math.pi, "e": math.e, "E": math.e}`,
      ``,
      `def _eval_ast_node(node, env):`,
      `    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):`,
      `        return float(node.value)`,
      `    if isinstance(node, ast.Name):`,
      `        if node.id in env:`,
      `            return float(env[node.id])`,
      `        if node.id in _SAFE_CONSTS:`,
      `            return float(_SAFE_CONSTS[node.id])`,
      `        raise KeyError(f"unbound symbol: {node.id}")`,
      `    if isinstance(node, ast.UnaryOp):`,
      `        val = _eval_ast_node(node.operand, env)`,
      `        if isinstance(node.op, ast.UAdd):`,
      `            return +val`,
      `        if isinstance(node.op, ast.USub):`,
      `            return -val`,
      `        raise ValueError("unsupported unary op")`,
      `    if isinstance(node, ast.BinOp):`,
      `        l = _eval_ast_node(node.left, env)`,
      `        r = _eval_ast_node(node.right, env)`,
      `        if isinstance(node.op, ast.Add):`,
      `            return l + r`,
      `        if isinstance(node.op, ast.Sub):`,
      `            return l - r`,
      `        if isinstance(node.op, ast.Mult):`,
      `            return l * r`,
      `        if isinstance(node.op, ast.Div):`,
      `            return l / r`,
      `        if isinstance(node.op, ast.Pow):`,
      `            return l ** r`,
      `        raise ValueError("unsupported binary op")`,
      `    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:`,
      `        fn = _SAFE_FUNCS.get(node.func.id)`,
      `        if fn is None:`,
      `            raise ValueError(f"unsupported function: {node.func.id}")`,
      `        return float(fn(*(_eval_ast_node(a, env) for a in node.args)))`,
      `    raise ValueError("unsupported expression construct")`,
      ``,
      `def _evaluate_surrogate(expr, inputs):`,
      `    normalized = str(expr).replace("^", "**")`,
      `    try:`,
      `        tree = ast.parse(normalized, mode="eval")`,
      `        return _eval_ast_node(tree.body, inputs), None`,
      `    except Exception as ast_err:`,
      `        try:`,
      `            import sympy as sp`,
      `            sym_map = {k: sp.Symbol(k) for k in set(list(SYMBOLS.keys()) + list(inputs.keys()))}`,
      `            parsed = sp.sympify(normalized, locals=sym_map)`,
      `            subbed = parsed.subs({sym_map[k]: v for k, v in inputs.items() if k in sym_map})`,
      `            if getattr(subbed, "free_symbols", set()):`,
      `                return str(subbed), None`,
      `            return float(subbed.evalf()), None`,
      `        except Exception:`,
      `            return None, str(ast_err)`,
      ``,
      `def mock_evaluate(**kwargs):`,
      `    """Dimensionally and asymptotically valid surrogate stub for downstream plotting/report teams."""`,
      `    value, eval_error = _evaluate_surrogate(SURROGATE_EXPR, kwargs)`,
      `    out = {`,
      `        "contract_id": CONTRACT_ID,`,
      `        "version": CONTRACT_VERSION,`,
      `        "metric_signature": METRIC_SIGNATURE,`,
      `        "fourier_convention": FOURIER_CONVENTION,`,
      `        "surrogate_expression": SURROGATE_EXPR,`,
      `        "inputs": kwargs,`,
      `        "value": value,`,
      `    }`,
      `    if eval_error is not None:`,
      `        out["eval_error"] = eval_error`,
      `    return out`,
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
      const unitSystem = detectDimensionalUnitSystem(symbolDims, eqDim);
      auditSciPayloads.push({
        id: `dim_${idx + 1}_${safeFileSegment(eqName, `eq_${idx + 1}`)}`,
        kind: "dimensional_check",
        description: `Dimensional homogeneity for ${eqName}: ${eqExpr} == [${eqDim}]`,
        computeTask: {
          operation: "dimensional_check",
          expression: eqExpr,
          symbol_dimensions: symbolDims,
          unit_system: unitSystem,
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
      const limitSymbols = buildMathskillSymbols(
        sci.symbols,
        sci.variableDomains,
        [limExpr, limExpected, limVar],
      );
      auditSciPayloads.push({
        id: `limit_${idx + 1}_${safeFileSegment(limVar, `var_${idx + 1}`)}`,
        kind: "limit_check",
        description: `Asymptotic limit ${limExpr} as ${limVar} -> ${limPoint} == ${limExpected}`,
        computeTask: {
          operation: "limit",
          symbols: limitSymbols,
          expression: limExpr,
          variable: limVar,
          point: limPoint,
          expected: limExpected,
          ...(lim?.tolerance !== undefined ? { tolerance: lim.tolerance } : {}),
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
      const identSymbols = buildMathskillSymbols(
        sci.symbols,
        sci.variableDomains,
        [lhs, rhs],
        ident?.domain,
      );
      const isComplex = Boolean(
        ident?.domain?.toLowerCase().includes("complex") ||
          Object.values(identSymbols).some((s) => s.complex),
      );
      auditSciPayloads.push({
        id: `identity_${idx + 1}`,
        kind: "identity_check",
        description: `Identity check: (${lhs}) == (${rhs})`,
        computeTask: {
          operation: "equivalence",
          symbols: identSymbols,
          left: lhs,
          right: rhs,
          ...(isComplex ? { domain: "complex" } : {}),
        },
        expected: "proven_equal",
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
      `export function auditSourceText(sourceText) {`,
      `  const text = String(sourceText ?? "");`,
      `  const errors = [];`,
      `  const esc = (s) => String(s).replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");`,
      `  for (const sym of CONTRACT_SPEC.exports) {`,
      `    const safe = esc(sym);`,
      `    const hasExport =`,
      `      new RegExp("\\\\bexport\\\\s+(?:declare\\\\s+)?(?:async\\\\s+)?(?:function|const|let|var|class|interface|type|enum)\\\\s+" + safe + "\\\\b").test(text) ||`,
      `      new RegExp("\\\\bexport\\\\s*\\\\{[^}]*\\\\b" + safe + "\\\\b").test(text) ||`,
      `      new RegExp("\\\\bmodule\\\\.exports\\\\." + safe + "\\\\b").test(text) ||`,
      `      new RegExp("\\\\bdef\\\\s+" + safe + "\\\\s*\\\\(").test(text) ||`,
      `      new RegExp("\\\\bclass\\\\s+" + safe + "\\\\b").test(text);`,
      `    if (!hasExport) errors.push("Missing required export in source: " + sym);`,
      `  }`,
      `  for (const field of CONTRACT_SPEC.requiredFields) {`,
      `    const safe = esc(field);`,
      `    const hasField = new RegExp("(?:[\\\"']" + safe + "[\\\"']|\\\\b" + safe + "\\\\b)").test(text);`,
      `    if (!hasField) errors.push("Missing required field in source: " + field);`,
      `  }`,
      `  for (const ep of CONTRACT_SPEC.endpoints ?? []) {`,
      `    if (ep?.path && !text.includes(ep.path)) {`,
      `      errors.push("Missing required endpoint path in source: " + ep.method + " " + ep.path);`,
      `    }`,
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
