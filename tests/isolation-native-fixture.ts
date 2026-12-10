/** Read-only evidence classification; this function cannot authorize any backend. */
export function classifyNativeFixture(text: string) {
  if (Buffer.byteLength(text, "utf8") > 128 * 1024)
    throw new Error("Native evidence exceeds limit");
  const events = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid native event");
      return value as Record<string, unknown>;
    });
  const has = (stage: string, code = 0, source = events) =>
    source.some((event) => event.stage === stage && event.code === code);
  const probe = (name: string, code: number) =>
    events.some(
      (event) =>
        event.probe === name && event.code === code && event.expected === code,
    );
  const created = events.findIndex(
    (event) => event.stage === "child.created.suspended",
  );
  const resumed = events.findIndex((event) => event.stage === "child.resumed");
  const beforeResume =
    created >= 0 && resumed > created ? events.slice(created + 1, resumed) : [];
  const profile = events.find((event) => event.stage === "profile.created");
  const identity = beforeResume.find(
    (event) => event.stage === "child.token.identity",
  );
  const appContainer =
    has("child.token.appcontainer.verified", 0, beforeResume) &&
    identity?.appContainer === true &&
    identity.capabilities === 0 &&
    typeof identity.integrityRid === "number" &&
    identity.integrityRid <= 4096 &&
    typeof profile?.sid === "string" &&
    identity.sid === profile.sid;
  const lpac =
    appContainer &&
    has("control.normal-appcontainer.all-packages.read") &&
    has("child.token.all-packages.read", 5, beforeResume) &&
    has("child.token.restricted-packages.read", 0, beforeResume) &&
    has("child.token.lpac.authorization.verified", 0, beforeResume);
  const jobBeforeResume = has(
    "job.verified.no-breakaway.kill-on-close",
    0,
    beforeResume,
  );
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
  const filesystem =
    files.every(([name, code]) => probe(name, code)) &&
    has("sentinel.unchanged") &&
    has("work.output-content.verified");
  const failures = events.filter(
    (event) =>
      typeof event.probe === "string" &&
      typeof event.expected === "number" &&
      event.code !== event.expected,
  );
  const nodeExit = events.find((event) => event.stage === "node.exit");
  const nodeStderr = events.find((event) => event.stage === "node.stderr.hex");
  const directLpac = events.find(
    (event) => event.stage === "child.token.lpac.query",
  );
  const cancellation = events.find(
    (event) => event.stage === "job.kill-on-close.measured",
  );
  const network = ["tcp4", "udp4", "tcp6", "udp6"].map((transport) => ({
    transport,
    hostPositive: has("network.host." + transport + ".positive"),
    status: probe("network." + transport + ".loopback", 10013)
      ? "denied"
      : "not_verified",
  }));
  return {
    appContainer,
    lpac,
    jobBeforeResume,
    filesystem,
    failures,
    network,
    lpacQueryCode: directLpac?.code,
    nodeExitCode: nodeExit?.code,
    nodeDiagnostic:
      typeof nodeStderr?.data === "string" &&
      /^[a-f0-9]*$/.test(nodeStderr.data)
        ? Buffer.from(nodeStderr.data, "hex").toString("latin1")
        : undefined,
    cancellation,
    cleanup: has("cleanup.owned-directory") && has("cleanup.owned-profile"),
    productionReady: false as const,
  };
}
