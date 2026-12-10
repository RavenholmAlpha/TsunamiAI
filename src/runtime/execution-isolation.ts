import crypto from "node:crypto";

export type ExecutionMode = "trusted_local" | "isolated";
const POLICY = "tsunami-isolation-v1:deny-unverified-backends";
export function executionCapabilities() {
  return {
    schemaVersion: 1 as const,
    probeVersion: 1,
    backend: "none",
    backendVersion: null,
    platform: process.platform,
    probedAt: new Date().toISOString(),
    policyHash: crypto.createHash("sha256").update(POLICY).digest("hex"),
    modes: ["trusted_local"] as ExecutionMode[],
    isolated: {
      available: false,
      reason:
        "No reviewed OS isolation backend is installed and verified by TSUNAMI",
      evidence: "backend-registry-empty",
    },
    // OS executable presence alone is not a security capability probe.
    implementationStatus: {
      F07A: "not_implemented",
      F07B: "fail_closed",
      F07C: "not_verified",
    },
  };
}
export function requireExecutionMode(
  mode: unknown = "trusted_local",
): ExecutionMode {
  if (mode === "trusted_local") return mode;
  if (mode === "isolated") {
    const error = new Error(
      "ISOLATION_UNAVAILABLE: No verified OS isolation backend; explicitly select trusted_local to run locally",
    );
    Object.assign(error, { code: "ISOLATION_UNAVAILABLE" });
    throw error;
  }
  throw new Error("Invalid execution mode");
}
