import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { redactDiagnosticText } from "../src/runtime/diagnostic-redaction.js";
import { DiagnosticsService } from "../src/runtime/diagnostics.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

const examples = [
  [
    'curl -H "Authorization: Bearer private-value" https://example.test',
    "private-value",
  ],
  ["Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
  ["output sk-proj-fixture1234567890", "sk-proj-fixture1234567890"],
  ["output ghp_12345678901234567890", "ghp_12345678901234567890"],
  ["output eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl", "eyJhbGci"],
  ['API_KEY="opaque fixture with spaces"', "opaque fixture with spaces"],
  ["$env:CLIENT_SECRET='opaque-secret'", "opaque-secret"],
  ['{"access_token":"opaque-token"}', "opaque-token"],
  [
    "https://user:p%40ssword@example.test/api?access_token=opaque123&view=summary",
    "opaque123",
  ],
  [
    "-----BEGIN PRIVATE KEY-----\nprivate-material\n-----END PRIVATE KEY-----",
    "private-material",
  ],
];

describe("diagnostic content redaction", () => {
  it.each([
    {
      text: "Cookie: sid=first-cookie; csrf=second-cookie\nContent-Type: text/plain",
      secrets: ["first-cookie", "second-cookie"],
    },
    {
      text: 'curl -H "Cookie: sid=first-cookie; csrf=second-cookie" https://example.test',
      secrets: ["first-cookie", "second-cookie"],
    },
    {
      text: "Set-Cookie: sid=cookie-secret; Path=/; Secure\n",
      secrets: ["cookie-secret"],
    },
    {
      text: "https://example.test/callback#%74oken=encoded-fragment&state=ok",
      secrets: ["encoded-fragment"],
    },
    {
      text: "https://example.test?token=sk-proj-fixture1234567890&%70assword=encoded-query",
      secrets: ["sk-proj-fixture1234567890", "encoded-query"],
    },
    {
      text: "https://example.test/callback#access_token=opaque-fragment&state=ok",
      secrets: ["opaque-fragment"],
    },
    {
      text: "https://example.test?token=sk-proj-fixture1234567890&password=second-secret",
      secrets: ["sk-proj-fixture1234567890", "second-secret"],
    },
    {
      text: "https://user:sk-proj-fixture1234567890@example.test?api_key=another-secret",
      secrets: ["sk-proj-fixture1234567890", "another-secret"],
    },
  ])("redacts every secret in $text", ({ text, secrets }) => {
    const redacted = redactDiagnosticText(text);
    for (const secret of secrets) expect(redacted).not.toContain(secret);
  });

  it.each(examples)("redacts secrets in %s", (text, secret) => {
    const redacted = redactDiagnosticText(text!);
    expect(redacted).not.toContain(secret!);
    expect(redacted).toContain("REDACTED");
  });
  it("preserves ordinary output and public URL parameters", () => {
    const ordinary =
      "build succeeded: 12 tests; duration=123ms; https://example.test/api?view=summary";
    expect(
      redactDiagnosticText("Cookie: first=one; second=two\nBuild passed"),
    ).toContain("\nBuild passed");
    expect(
      redactDiagnosticText(
        "https://example.test/callback#token=hidden&state=ok",
      ),
    ).toContain("state=ok");
    expect(redactDiagnosticText(ordinary)).toBe(ordinary);
    const result = redactDiagnosticText(
      "https://user:password@example.test/api?token=value&view=summary",
    );
    expect(result).not.toContain("user:");
    expect(result).not.toContain("password");
    expect(result).toContain("view=summary");
  });
  it("sanitizes nested output without mutating source and sanitizes disk logs", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-redaction-"));
    roots.push(dir);
    const service = new DiagnosticsService(dir);
    const input = {
      tools: [
        { output: "Bearer private-output", lines: ["API_KEY=private-env"] },
      ],
    };
    const exported = JSON.stringify(await service.export(input));
    expect(exported).not.toContain("private-output");
    expect(exported).not.toContain("private-env");
    expect(input.tools[0]?.output).toBe("Bearer private-output");
    await service.appendLog("Bearer private-log\n");
    expect(
      await fs.readFile(path.join(dir, "runtime.log"), "utf8"),
    ).not.toContain("private-log");
  });
});
