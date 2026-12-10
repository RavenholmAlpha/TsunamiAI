import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { HISTORY_PAGE_BYTES } from "../src/runtime/store.js";
import type {
  AppSnapshot,
  MessageContentChunk,
  SessionMessagePage,
} from "../src/shared/contracts.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-byte-history-"),
  );
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  const project = host.store.createProject({ rootPath: root });
  const session = host.store.createSession(project.id, "history");
  return { root, host, client, project, session };
}
it("handshakes over 50x100k messages and pages without JSON byte overflow or cursor loss", async () => {
  const { host, client, project, session } = await fixture();
  const ids: string[] = [];
  for (let i = 0; i < 50; i++)
    ids.push(
      host.store.addMessage(session.id, "assistant", "x".repeat(100000)).id,
    );
  host.store.db
    .prepare("UPDATE messages SET created_at=?")
    .run("2026-10-26T00:00:00.000Z");
  const run = host.store.createRun(session.id);
  const approval = host.store.createApproval({
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    tool: "shell",
    args: { command: "fixture" },
    risk: "fixture",
    cwd: project.rootPath,
    agentId: "main",
  });
  host.store.emit({
    type: "assistant.final",
    sessionId: session.id,
    runId: run.id,
    payload: { text: "z".repeat(3 * 1024 * 1024) },
  });
  await client.connect();
  const snapshot = (await client.request("snapshot", {
    includeHistory: false,
  })) as AppSnapshot;
  expect(snapshot.messages).toEqual([]);
  expect(snapshot.pendingApprovals?.[0]?.id).toBe(approval.id);
  expect(snapshot.activeRuns?.some((r) => r.id === run.id)).toBe(true);
  expect(snapshot.snapshotSequence).toBeGreaterThan(0);
  expect(snapshot.replayGap).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(
    4 * 1024 * 1024,
  );
  const one = (await client.request("listSessionMessages", {
    projectId: project.id,
    sessionId: session.id,
    limit: 1,
  })) as SessionMessagePage;
  expect(one.items[0]?.text.length).toBe(100000);
  const recovered: string[] = [];
  let beforeCursor: string | undefined;
  do {
    const page = (await client.request("listSessionMessages", {
      projectId: project.id,
      sessionId: session.id,
      beforeCursor,
    })) as SessionMessagePage;
    expect(page.items.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
      HISTORY_PAGE_BYTES,
    );
    expect(page.serializedBytes).toBe(Buffer.byteLength(JSON.stringify(page)));
    recovered.unshift(...page.items.map((message) => message.id));
    beforeCursor = page.nextCursor;
    expect(page.hasMore).toBe(Boolean(page.nextCursor));
  } while (beforeCursor);
  expect(recovered).toEqual(ids);
  expect(new Set(recovered).size).toBe(50);
  client.close();
  await client.connect();
  await expect(client.request("hostStatus")).resolves.toMatchObject({
    status: "ready",
  });
});
it("always advances even at a single-message serialized page boundary", async () => {
  const { host, client, project, session } = await fixture();
  const message = host.store.addMessage(session.id, "assistant", "");
  const overhead = Buffer.byteLength(JSON.stringify(message));
  host.store.db
    .prepare("UPDATE messages SET text=? WHERE id=?")
    .run("x".repeat(HISTORY_PAGE_BYTES - 8192 - overhead), message.id);
  const page = (await client.request("listSessionMessages", {
    projectId: project.id,
    sessionId: session.id,
  })) as SessionMessagePage;
  expect(page.items).toHaveLength(1);
  expect(page.items[0]?.id).toBe(message.id);
  expect(page.items[0]?.content?.state).toBe("partial");
  expect(page.hasMore).toBe(false);
  expect(page.nextCursor).toBeUndefined();
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
    HISTORY_PAGE_BYTES,
  );
});
it("budgets escaped/multibyte content and reconstructs oversized content through safe UTF8 chunks", async () => {
  const { host, client, project, session } = await fixture();
  const content = '中文😀\n"\\'.repeat(60000);
  const message = host.store.addMessage(session.id, "assistant", content);
  const page = (await client.request("listSessionMessages", {
    projectId: project.id,
    sessionId: session.id,
  })) as SessionMessagePage;
  const partial = page.items[0]!;
  expect(partial.id).toBe(message.id);
  expect(partial.content?.state).toBe("partial");
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
    HISTORY_PAGE_BYTES,
  );
  let offset = 0;
  let reconstructed = "";
  while (true) {
    const chunk = (await client.request("readMessageContent", {
      projectId: project.id,
      sessionId: session.id,
      messageId: message.id,
      byteOffset: offset,
      byteLimit: 65533,
      expectedSha256: partial.content!.sha256,
    })) as MessageContentChunk;
    expect(chunk.byteOffset).toBe(offset);
    expect(chunk.nextByteOffset).toBeGreaterThan(offset);
    expect(Buffer.byteLength(chunk.text)).toBe(chunk.nextByteOffset - offset);
    expect(chunk.text).not.toContain("�");
    expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThan(512 * 1024);
    reconstructed += chunk.text;
    offset = chunk.nextByteOffset;
    if (chunk.complete) {
      expect(offset).toBe(chunk.utf8Bytes);
      break;
    }
  }
  expect(reconstructed).toBe(content);
  expect(crypto.createHash("sha256").update(reconstructed).digest("hex")).toBe(
    partial.content!.sha256,
  );
  const request = {
    projectId: project.id,
    sessionId: session.id,
    messageId: message.id,
    expectedSha256: partial.content!.sha256,
  };
  await expect(
    client.request("readMessageContent", { ...request, byteOffset: 1 }),
  ).rejects.toThrow(/MESSAGE_RANGE_INVALID/);
  await expect(
    client.request("readMessageContent", { ...request, projectId: "foreign" }),
  ).rejects.toThrow(/MESSAGE_SCOPE_MISMATCH/);
  await expect(
    client.request("readMessageContent", {
      ...request,
      expectedSha256: "0".repeat(64),
    }),
  ).rejects.toThrow(/MESSAGE_CONTENT_CHANGED/);
  await expect(
    client.request("readMessageContent", { ...request, byteLimit: 65537 }),
  ).rejects.toThrow(/MESSAGE_RANGE_INVALID/);
  host.store.db
    .prepare("UPDATE messages SET text=? WHERE id=?")
    .run("changed", message.id);
  await expect(client.request("readMessageContent", request)).rejects.toThrow(
    /MESSAGE_CONTENT_CHANGED/,
  );
});
