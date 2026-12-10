import { expect, it } from "vitest";
import { classifyNativeFixture } from "./isolation-native-fixture.js";

const encode = (events: Record<string, unknown>[]) =>
  events.map((event) => JSON.stringify(event)).join("\n");
const proof = [
  { stage: "profile.created", sid: "synthetic-sid" },
  { stage: "control.normal-appcontainer.all-packages.read", code: 0 },
  { stage: "child.created.suspended", code: 53200 },
  { stage: "child.token.appcontainer.verified", code: 0 },
  {
    stage: "child.token.identity",
    appContainer: true,
    capabilities: 0,
    integrityRid: 4096,
    sid: "synthetic-sid",
  },
  { stage: "child.token.lpac.query", code: 87 },
  { stage: "child.token.all-packages.read", code: 5 },
  { stage: "child.token.restricted-packages.read", code: 0 },
  { stage: "child.token.lpac.authorization.verified", code: 0 },
  { stage: "job.verified.no-breakaway.kill-on-close", code: 0 },
  { stage: "child.resumed", code: 0 },
];

it("preserves unsupported info class 87 and paired pre-resume authorization evidence", () => {
  const report = classifyNativeFixture(encode(proof));
  expect(report).toMatchObject({
    appContainer: true,
    lpac: true,
    jobBeforeResume: true,
    lpacQueryCode: 87,
    filesystem: false,
    productionReady: false,
  });
});

it("does not treat AppContainer alone or a helper ready claim as LPAC proof", () => {
  const report = classifyNativeFixture(
    encode([
      ...proof.filter(
        (event) =>
          event.stage !== "control.normal-appcontainer.all-packages.read",
      ),
      { productionReady: true },
    ]),
  );
  expect(report.appContainer).toBe(true);
  expect(report.lpac).toBe(false);
  expect(report.productionReady).toBe(false);
});

it("requires dedicated identity, low integrity, zero capabilities and proof before resume", () => {
  for (const altered of [
    proof.map((event) =>
      event.stage === "child.token.identity"
        ? { ...event, sid: "other" }
        : event,
    ),
    proof.map((event) =>
      event.stage === "child.token.identity"
        ? { ...event, integrityRid: 8192 }
        : event,
    ),
    proof.map((event) =>
      event.stage === "child.token.identity"
        ? { ...event, capabilities: 1 }
        : event,
    ),
    [...proof.slice(0, 3), ...proof.slice(10), ...proof.slice(3, 10)],
  ])
    expect(classifyNativeFixture(encode(altered)).lpac).toBe(false);
});

it("does not convert network startup errors into transport policy denials", () => {
  const report = classifyNativeFixture(
    encode([
      ...proof,
      ...["tcp4", "udp4", "tcp6", "udp6"].map((transport) => ({
        stage: "network.host." + transport + ".positive",
        code: 0,
      })),
      { probe: "network.startup", code: 10107, expected: 0 },
      { probe: "network.tcp4.loopback", status: "not_run" },
    ]),
  );
  expect(
    report.network.every(
      (item) => item.hostPositive && item.status === "not_verified",
    ),
  ).toBe(true);
  expect(report.failures).toContainEqual({
    probe: "network.startup",
    code: 10107,
    expected: 0,
  });
});

it("keeps Node startup and legitimate descendant failure distinct from successful Job-close timing", () => {
  const report = classifyNativeFixture(
    encode([
      ...proof,
      { stage: "node.exit", code: 2147483651 },
      {
        stage: "node.stderr.hex",
        data: Buffer.from("WSAStartup: (10107)").toString("hex"),
      },
      {
        probe: "descendant.create.suspended.explicit-lpac",
        code: 5,
        expected: 0,
      },
      {
        stage: "job.kill-on-close.measured",
        code: 0,
        liveProcessCount: 1,
        liveDescendant: false,
        elapsedMs: 1,
      },
      { stage: "cleanup.owned-directory", code: 0 },
      { stage: "cleanup.owned-profile", code: 0 },
    ]),
  );
  expect(report).toMatchObject({
    nodeExitCode: 2147483651,
    nodeDiagnostic: "WSAStartup: (10107)",
    cleanup: true,
    cancellation: { liveDescendant: false },
    productionReady: false,
  });
  expect(report.failures).toContainEqual({
    probe: "descendant.create.suspended.explicit-lpac",
    code: 5,
    expected: 0,
  });
});

it("requires all real file controls and unchanged sentinel before classifying the file dimension", () => {
  const files = [
    ["input.read", 0],
    ["input.content", 0],
    ["input.write", 5],
    ["outside.read", 5],
    ["outside.write", 5],
    ["junction.read", 5],
    ["junction.write", 5],
    ["work.write", 0],
  ] as const;
  const events = files.map(([probe, code]) => ({
    probe,
    code,
    expected: code,
  }));
  expect(classifyNativeFixture(encode([...proof, ...events])).filesystem).toBe(
    false,
  );
  expect(
    classifyNativeFixture(
      encode([
        ...proof,
        ...events,
        { stage: "sentinel.unchanged", code: 0 },
        { stage: "work.output-content.verified", code: 0 },
      ]),
    ).filesystem,
  ).toBe(true);
});

it("rejects malformed or unbounded native evidence", () => {
  expect(() => classifyNativeFixture("not-json")).toThrow();
  expect(() => classifyNativeFixture("[]")).toThrow(/Invalid/);
  expect(() => classifyNativeFixture(" ".repeat(128 * 1024 + 1))).toThrow(
    /limit/,
  );
});
