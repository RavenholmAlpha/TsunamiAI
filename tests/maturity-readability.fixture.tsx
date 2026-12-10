import { maturitySnapshot } from "./maturity-workspace.fixture";
export function installReadabilityFixture(
  longPath: string,
  language: "zh-CN" | "en-US",
  theme: "light" | "dark",
) {
  const snapshot = structuredClone(maturitySnapshot);
  snapshot.settings.language = language;
  snapshot.settings.theme = theme;
  snapshot.activeRuns![0]!.effectiveConfig = {
    revision: 1,
    projectRoot: longPath,
    permissionMode: "ask",
    executionMode: "trusted_local",
    providerId: "provider1",
    model: "pinned large-context model",
    source: "parent",
    limits: { steps: 8, tokens: 500000, timeMs: 900000, concurrency: 2 },
  };
  snapshot.activeRuns![0]!.effectiveConfigStatus = "known";
  snapshot.settings.permissionMode = "full";
  snapshot.providers[0]!.modelId = "next request model";
  return snapshot;
}
