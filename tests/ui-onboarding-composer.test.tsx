import { describe, expect, it } from "vitest";
import {
  getComposerControlGroups,
  getOnboardingStepStates,
  isComposerSendDisabled,
} from "../src/renderer/App.js";

describe("first-run onboarding", () => {
  it("keeps provider, project, and first-task steps in order", () => {
    expect(getOnboardingStepStates(false).map((step) => step.id)).toEqual([
      "provider",
      "project",
      "first-task",
    ]);
    expect(getOnboardingStepStates(false).map((step) => step.status)).toEqual([
      "current",
      "next",
      "next",
    ]);
  });

  it("marks the provider step complete once a provider exists", () => {
    expect(getOnboardingStepStates(true).map((step) => step.status)).toEqual([
      "complete",
      "current",
      "next",
    ]);
  });
});

describe("composer control hierarchy", () => {
  it("keeps the prompt and send controls primary", () => {
    expect(getComposerControlGroups(false)).toEqual({
      primary: ["prompt", "send"],
      advanced: [],
    });
  });

  it("reveals advanced controls without removing capabilities", () => {
    expect(getComposerControlGroups(true)).toEqual({
      primary: ["prompt", "send"],
      advanced: ["attach", "files", "mode", "permission", "model"],
    });
  });

  it("keeps Send disabled until the prompt and session are ready", () => {
    expect(isComposerSendDisabled("", false, false)).toBe(true);
    expect(isComposerSendDisabled("Review this code", true, false)).toBe(true);
    expect(isComposerSendDisabled("Review this code", false, true)).toBe(true);
    expect(isComposerSendDisabled("Review this code", false, false)).toBe(
      false,
    );
  });
});
