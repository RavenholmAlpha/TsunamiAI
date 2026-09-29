import { describe, expect, it } from "vitest";
import { parsePullRequests, summarizeChecks } from "../src/runtime/github.js";

describe("github PR summaries", () => {
  it("counts check runs and status contexts", () => {
    expect(
      summarizeChecks([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { status: "COMPLETED", conclusion: "FAILURE" },
        { status: "IN_PROGRESS", conclusion: "" },
        { state: "SUCCESS" },
        { state: "PENDING" },
      ]),
    ).toEqual({ passed: 2, failed: 1, pending: 2 });
    expect(summarizeChecks(null)).toEqual({ passed: 0, failed: 0, pending: 0 });
  });

  it("parses gh pr list json", () => {
    const [pr] = parsePullRequests(
      JSON.stringify([
        {
          number: 7,
          title: "Fix",
          url: "https://github.com/o/r/pull/7",
          headRefName: "fix",
          isDraft: false,
          reviewDecision: "APPROVED",
          statusCheckRollup: [],
        },
      ]),
    );
    expect(pr).toMatchObject({ number: 7, reviewDecision: "APPROVED" });
    expect(parsePullRequests("{}")).toEqual([]);
  });
});
