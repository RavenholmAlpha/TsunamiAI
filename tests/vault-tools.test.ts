import { describe, expect, it } from "vitest";
import {
  DEFAULT_VAULT_TOOLS_CONFIG,
  enabledVaultTools,
  mutatingVaultTools,
  parseVaultToolsConfig,
  serializeVaultToolsConfig,
  VAULT_TOOL_NAMES,
  VAULT_TOOL_SPECS,
  vaultToolsPrompt,
} from "../src/runtime/vault-tools.js";

describe("vault agent tool registry", () => {
  it("declares every named tool exactly once with a usable schema", () => {
    expect(VAULT_TOOL_SPECS).toHaveLength(VAULT_TOOL_NAMES.length);
    expect(new Set(VAULT_TOOL_SPECS.map((s) => s.name)).size).toBe(
      VAULT_TOOL_SPECS.length,
    );
    for (const spec of VAULT_TOOL_SPECS) {
      expect(VAULT_TOOL_NAMES).toContain(spec.name);
      expect(spec.description.length).toBeGreaterThan(20);
      expect(spec.parameters.type).toBe("object");
      expect(spec.parameters.properties).toBeDefined();
    }
  });

  it("marks exactly the state-writing tools as mutating", () => {
    const mutating = VAULT_TOOL_SPECS.filter((s) => s.mutating).map(
      (s) => s.name,
    );
    expect(mutating.sort()).toEqual([
      "vault_claim_scope",
      "vault_commit",
      "vault_release_scope",
    ]);
  });

  it("enables all tools by default", () => {
    expect(enabledVaultTools(DEFAULT_VAULT_TOOLS_CONFIG)).toHaveLength(
      VAULT_TOOL_SPECS.length,
    );
  });

  it("registers nothing when the master switch is off", () => {
    const config = { ...DEFAULT_VAULT_TOOLS_CONFIG, enabled: false };
    expect(enabledVaultTools(config)).toEqual([]);
    expect(mutatingVaultTools(config)).toEqual([]);
    expect(vaultToolsPrompt(config)).toBe("");
  });

  it("honours a per-tool switch", () => {
    const config = parseVaultToolsConfig({
      tools: { vault_commit: false, vault_claim_scope: false },
    });
    const names = enabledVaultTools(config).map((s) => s.name);
    expect(names).not.toContain("vault_commit");
    expect(names).not.toContain("vault_claim_scope");
    expect(names).toContain("vault_snapshot");
    expect(mutatingVaultTools(config)).toEqual(["vault_release_scope"]);
  });
});

describe("vault tools configuration", () => {
  it("falls back to defaults for malformed or empty input", () => {
    for (const raw of ["", "   ", "{not json", "null", 42, undefined, []]) {
      expect(parseVaultToolsConfig(raw)).toEqual(DEFAULT_VAULT_TOOLS_CONFIG);
    }
  });

  it("round-trips through the settings store format", () => {
    const config = parseVaultToolsConfig({
      enabled: true,
      promptGuidance: false,
      defaultTtlSeconds: 1200,
      maxSearchResults: 25,
      approveMutations: false,
      tools: { vault_search: false },
    });
    const restored = parseVaultToolsConfig(serializeVaultToolsConfig(config));
    expect(restored).toEqual(config);
  });

  it("clamps out-of-range numbers instead of trusting them", () => {
    expect(
      parseVaultToolsConfig({ defaultTtlSeconds: 1 }).defaultTtlSeconds,
    ).toBe(30);
    expect(
      parseVaultToolsConfig({ defaultTtlSeconds: 999_999 }).defaultTtlSeconds,
    ).toBe(86_400);
    expect(
      parseVaultToolsConfig({ maxSearchResults: 0 }).maxSearchResults,
    ).toBe(1);
    expect(
      parseVaultToolsConfig({ maxSearchResults: 5_000 }).maxSearchResults,
    ).toBe(50);
    expect(
      parseVaultToolsConfig({ defaultTtlSeconds: "900" }).defaultTtlSeconds,
    ).toBe(DEFAULT_VAULT_TOOLS_CONFIG.defaultTtlSeconds);
  });

  it("keeps approveMutations independent from enablement", () => {
    const config = parseVaultToolsConfig({ approveMutations: false });
    expect(enabledVaultTools(config)).toHaveLength(VAULT_TOOL_SPECS.length);
    expect(mutatingVaultTools(config)).toEqual([]);
  });
});

describe("vault tools prompt guidance", () => {
  it("tells the agent when to call each enabled tool", () => {
    const prompt = vaultToolsPrompt(DEFAULT_VAULT_TOOLS_CONFIG);
    for (const name of VAULT_TOOL_NAMES) expect(prompt).toContain(name);
    expect(prompt).toMatch(/before you plan/i);
  });

  it("omits guidance for disabled tools", () => {
    const prompt = vaultToolsPrompt(
      parseVaultToolsConfig({ tools: { vault_commit: false } }),
    );
    expect(prompt).not.toContain("vault_commit");
    expect(prompt).toContain("vault_snapshot");
  });

  it("can be silenced without disabling the tools", () => {
    const config = parseVaultToolsConfig({ promptGuidance: false });
    expect(vaultToolsPrompt(config)).toBe("");
    expect(enabledVaultTools(config)).toHaveLength(VAULT_TOOL_SPECS.length);
  });
});
