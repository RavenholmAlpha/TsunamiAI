import { describe, expect, it } from "vitest";
import {
  boundDiagnostic,
  redactDiagnosticText,
} from "../src/renderer/ui/redactDiagnostic";
import { safeDiagnostic } from "../src/renderer/ui/TechnicalErrorDetails";
import {
  redactionExamples,
  requestFailure,
  syntheticSecrets,
} from "./technical-error-redaction.fixture";

describe("browser diagnostic redaction", () => {
  it.each([32768, 60000, 65537])(
    "bounds malformed input/work at %i characters without reflecting a secret tail",
    (size) => {
      const error = requestFailure(
        "safe reason " +
          "{".repeat(size) +
          '"apiKey":"SYNTHETIC_UNPROCESSED_TAIL"',
      );
      const start = performance.now();
      const result = safeDiagnostic(new Error(error));
      expect(performance.now() - start).toBeLessThan(1500);
      expect(result).toContain("diagnostic omitted");
      expect(result).not.toContain("SYNTHETIC_UNPROCESSED_TAIL");
      for (const identity of ["REQUEST_TIMEOUT", "unknown", "approval-op"])
        expect(result).toContain(identity);
      expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(2400);
    },
  );
  it.each(redactionExamples)(
    "sanitizes $name before display/copy bounding",
    ({ text }) => {
      const result = safeDiagnostic(new Error(requestFailure(text)));
      for (const secret of syntheticSecrets)
        expect(result).not.toContain(secret);
      expect(result).toContain("[redacted");
      expect(result).toContain("REQUEST_TIMEOUT");
      expect(result).toContain("unknown");
      expect(result).toContain("approval-op");
      expect(result).toContain("safe");
      expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(2400);
    },
  );
  it("fails closed on ambiguous bare values and masks quoted escapes without changing safe fields", () => {
    expect(
      redactDiagnosticText(
        "safe reason apiKey=opaque secret with spaces; code=REQUEST_TIMEOUT",
      ),
    ).toBe('safe reason apiKey="[redacted]"; code=REQUEST_TIMEOUT');
    for (const key of [
      "apiKey",
      "API_KEY",
      "access_token",
      "Access-Token",
      "refreshToken",
      "AUTHORIZATION",
      "password",
      "client_secret",
    ]) {
      const secret = 'SYNTHETIC_QUOTED_"_\\_END';
      const payload = JSON.stringify({
        reason: "safe reason",
        nested: [{ [key]: secret }],
        apiKeyCount: 12,
      });
      const redacted = redactDiagnosticText(payload);
      expect(redacted).not.toContain("SYNTHETIC_QUOTED");
      expect(JSON.parse(redacted).apiKeyCount).toBe(12);
      expect(JSON.parse(redacted).reason).toBe("safe reason");
    }
  });
  it("preserves ordinary diagnostic text and public field names", () => {
    const text =
      "build passed: 12 tests; reason=retry safe; operationId=op123; code=REQUEST_TIMEOUT";
    expect(redactDiagnosticText(text)).toBe(text);
    const json = JSON.stringify({
      reason: "provider refused",
      code: "REQUEST_TIMEOUT",
      outcome: "unknown",
      operationId: "op123",
      safeCount: 12,
    });
    expect(JSON.parse(redactDiagnosticText(json))).toEqual(JSON.parse(json));
  });
  it("redacts complete long values before applying UTF8 limit, retaining operation identity", () => {
    const text = JSON.stringify({
      reason: "safe reason",
      apiKey: "汉😀".repeat(1500) + "SYNTHETIC_HIDDEN_TAIL",
      after: "safe tail",
    });
    const result = safeDiagnostic(new Error(requestFailure(text)));
    expect(result).not.toContain("汉😀");
    expect(result).not.toContain("SYNTHETIC_HIDDEN_TAIL");
    expect(result).toContain("safe tail");
    expect(result).toContain("approval-op");
    const huge = safeDiagnostic(
      new Error(requestFailure("safe reason " + "汉😀".repeat(1500))),
    );
    expect(new TextEncoder().encode(huge).length).toBeLessThanOrEqual(2400);
    expect(huge).toContain("REQUEST_TIMEOUT");
    expect(huge).toContain("approval-op");
    expect(huge).toContain("[diagnostic truncated]");
    expect(boundDiagnostic("safe")).toBe("safe");
  });
});
