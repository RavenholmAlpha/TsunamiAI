import { expect, test } from "vitest";
import {
  isReadOnlyRequest,
  requestTimeoutMs,
} from "../src/shared/request-policy.js";

test("the scientific kernel has time to start before a request gives up", () => {
  for (const method of [
    "sciDoctor",
    "sciKbStats",
    "sciDocuments",
    "sciSections",
    "sciRadarList",
    "sciCards",
    "sciSearch",
    "sciRoute",
    "sciShow",
    "sciProfiles",
    "sciReadSourceFile",
    "sciReviewList",
    "sciJobStatus",
    "sciJobCancel",
    "sciBatchIngest",
    "sciRadarScan",
    "sciCardExtract",
    "sciCheck",
    "sciRebuild",
    "sciEmbed",
    "sciCardAdd",
  ])
    expect(requestTimeoutMs(method), method).toBe(60_000);
  for (const method of [
    "sciCompute",
    "sciPlot",
    "sciRunScript",
    "sciIngest",
    "sciPromoteDocToGlobal",
  ])
    expect(requestTimeoutMs(method), method).toBe(300_000);
  expect(requestTimeoutMs("listFiles")).toBe(15_000);
  expect(requestTimeoutMs("abortRun")).toBe(15_000);
  expect(requestTimeoutMs("createGoal")).toBe(30_000);
});

test("only requests that change something are recorded as operations", () => {
  // The UI repeats these every few seconds or with every update of a report.
  for (const method of [
    "oauthStatus",
    "workstationBoard",
    "vaultProjectGraph",
    "sciReportsList",
    "sciReportRead",
    "sciJobStatus",
  ])
    expect(isReadOnlyRequest(method), method).toBe(true);
  // A repeated request must not start the same task twice.
  for (const method of ["sciCheck", "sciRebuild", "sciBatchIngest"])
    expect(isReadOnlyRequest(method), method).toBe(false);
});
