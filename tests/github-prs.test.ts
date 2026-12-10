import { describe, expect, it } from "vitest";
import {
  parseCheckDetails,
  parsePullRequests,
  summarizeChecks,
} from "../src/runtime/github.js";

describe("github PR summaries", () => {
  it("preserves check details and rejects malformed rows and unsafe links", () => {
    const details = parseCheckDetails([
      null,
      1,
      [],
      {
        name: "unit tests",
        status: "COMPLETED",
        conclusion: "FAILURE",
        detailsUrl: "https://github.com/o/r/actions/runs/1",
      },
      {
        context: "external CI",
        state: "PENDING",
        targetUrl: "https://ci.example.test/job/2",
      },
      { name: "unsafe", state: "SUCCESS", targetUrl: "javascript:alert(1)" },
      {
        name: "credentials",
        state: "SUCCESS",
        targetUrl: "https://user:secret@example.test",
      },
    ]);
    expect(details).toHaveLength(4);
    expect(details[0]).toMatchObject({
      name: "unit tests",
      state: "failed",
      conclusion: "FAILURE",
      url: "https://github.com/o/r/actions/runs/1",
    });
    expect(details[1]).toMatchObject({ name: "external CI", state: "pending" });
    expect(details[2]?.url).toBeUndefined();
    expect(details[3]?.url).toBeUndefined();
    expect(summarizeChecks([null, []])).toEqual({
      passed: 0,
      failed: 0,
      pending: 0,
    });
  });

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
