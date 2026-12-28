import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { branchSourceText } from "./branch-responsiveness.fixture.js";

const output = path.resolve(
  "output/branch-operation-independent/t30-d3be1543-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid +
    "-" +
    crypto.randomUUID(),
);
async function record(name: string, value: unknown) {
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(
    path.join(output, name + ".json"),
    JSON.stringify(value, null, 2),
    { flag: "wx" },
  );
}
const sha = (text: string) =>
  crypto.createHash("sha256").update(text).digest("hex");
const lines = async (file: string) =>
  (await fs.readFile(file, "utf8")).split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });

it.each([false, true])(
  "real Electron drops committed fork ACK then recovers the same SQLite operation after reload (standalone=%s)",
  async (standalone) => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "t30-real-fork-"));
    const eventFile = path.join(
      output,
      "main-ipc-events-" + (standalone ? "fixed" : "ordinary") + ".jsonl",
    );
    let host: RuntimeHost | undefined;
    let store: RuntimeStore | undefined;
    let client: HostClient | undefined;
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    try {
      await fs.mkdir(output, { recursive: true });
      host = new RuntimeHost(dataDir);
      await host.start();
      const project = host.store.createProject({
        rootPath: dataDir,
        name: "T30 BR-01",
        permissionMode: "ask",
      });
      const source = host.store.createSession(project.id, "T30 source");
      const other = host.store.createSession(project.id, "T30 other");
      host.store.setSetting("lastProjectId", project.id);
      host.store.setSetting("lastSessionId", source.id);
      host.store.setSetting("permissionMode", "ask");
      host.store.setSetting("lastProviderId", "");
      const message = host.store.addMessage(
        source.id,
        "user",
        branchSourceText,
      );
      const bodySha = sha(branchSourceText);
      expect(Buffer.byteLength(branchSourceText)).toBe(595018);
      const sentinels = { source: "source sentinel", other: "other sentinel" };
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TSUNAMI_BRANCH_OPERATION_DATA: dataDir,
        TSUNAMI_BRANCH_OPERATION_EVENTS: eventFile,
        TSUNAMI_BRANCH_OPERATION_MODE: "drop-fork-and-pending-query",
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
      delete env.VITE_DEV_SERVER_URL;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [
          path.resolve("tests/independent-branch-operation.fixture.cjs"),
          "--user-data-dir=" + dataDir,
        ],
        env: Object.fromEntries(
          Object.entries(env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
        timeout: 30000,
      });
      client = new HostClient(dataDir);
      await client.connect();
      store = new RuntimeStore(dataDir);
      page = await app.firstWindow();
      page.setDefaultTimeout(5000);
      await page.waitForFunction(
        () => typeof window.tsunami?.request === "function",
        undefined,
        { timeout: 20_000 },
      );
      await page.addInitScript(
        ({ a, b, aText, bText }) => {
          for (const [id, text] of [
            [a, aText],
            [b, bText],
          ] as [string, string][])
            localStorage.setItem(
              "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
              JSON.stringify(text),
            );
        },
        {
          a: source.id,
          b: other.id,
          aText: sentinels.source,
          bText: sentinels.other,
        },
      );
      await page.addInitScript(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (
            sessionStorage.getItem("t30-draft-fault-used") !== "1" &&
            key.startsWith("tsunami.sessionDraft.v2:") &&
            key.endsWith(":text")
          ) {
            const opKey = Object.keys(localStorage).find((item) =>
              item.startsWith("tsunami.branchOperation.v1:"),
            );
            if (opKey) {
              try {
                const operation = JSON.parse(
                  localStorage.getItem(opKey) ?? "null",
                );
                const expected =
                  "tsunami.sessionDraft.v2:" +
                  encodeURIComponent(operation.target?.id ?? "") +
                  ":text";
                if (
                  operation.outcome === "succeeded" &&
                  operation.target &&
                  key === expected &&
                  JSON.parse(value) === operation.text
                ) {
                  sessionStorage.setItem("t30-draft-fault-used", "1");
                  sessionStorage.setItem(
                    "t30-draft-fault-evidence",
                    JSON.stringify({
                      operationId: operation.operationId,
                      targetId: operation.target.id,
                      sha256: operation.bodySha256,
                      textBytes: new TextEncoder().encode(JSON.parse(value))
                        .length,
                      serializedBytes: new TextEncoder().encode(value).length,
                    }),
                  );
                  throw new DOMException(
                    "Independent one-shot target draft write failure",
                    "QuotaExceededError",
                  );
                }
              } catch (error) {
                if (error instanceof DOMException) throw error;
              }
            }
          }
          return set.call(this, key, value);
        };
      });
      if (standalone)
        await page.evaluate((id) => {
          location.hash = "session=" + id + "&standalone=1";
        }, source.id);
      await page.reload();
      const row = page.locator('[data-message-id="' + message.id + '"]');
      await row.waitFor();
      const reader = row.locator(".message-content-reader");
      const read = reader.getByRole("button", {
        name: /读取完整消息|Read full message/,
      });
      if (await read.count()) {
        await read.click();
        for (
          let i = 0;
          i < 16 && (await reader.locator(":scope > pre").count()) === 0;
          i++
        ) {
          const next = reader.getByRole("button", {
            name: /继续读取下一段|Continue reading next segment/,
          });
          await expect
            .poll(
              async () =>
                (await next.count()) +
                (await reader.locator(":scope > pre").count()),
            )
            .toBeGreaterThan(0);
          if (await next.count()) await next.click();
        }
        expect(await reader.locator(":scope > pre").textContent()).toBe(
          branchSourceText,
        );
        expect((await reader.innerText()).toLowerCase()).toContain("sha-256");
      }
      const button = row.getByRole("button", {
        name: /编辑为新分支|Edit in new branch/,
        exact: true,
      });
      expect(await button.isEnabled()).toBe(true);
      await page.evaluate(() => {
        const state = ((window as any).__t30 = { requestLog: [] as any[] });
        const original = window.tsunami.request.bind(window.tsunami);
        window.tsunami.request = async (method, params = {}, options) => {
          state.requestLog.push({ method, params });
          return original(method, params, options);
        };
      });
      const ipcEvents = async () => await lines(eventFile);
      await button.click();
      await expect
        .poll(
          async () =>
            (await ipcEvents()).some(
              (e) => e.stage === "operation-query-commit-observed",
            ),
          { timeout: 5000 },
        )
        .toBe(true);
      let events = await ipcEvents();
      const committed = events.find(
        (e) => e.stage === "host-client-returned-fork",
      );
      expect(committed).toBeTruthy();
      expect(committed.result.projectId).toBe(project.id);
      expect(committed.result.parentSessionId).toBe(source.id);
      const operationId = committed.operationId as string;
      expect(operationId).toBeTruthy();
      const committedQuery = events.find(
        (e) => e.stage === "operation-query-commit-observed",
      );
      expect(committedQuery.operationId).toBe(operationId);
      expect(committedQuery.actual).toMatchObject({
        outcome: "succeeded",
        result: { id: committed.result.id },
      });
      const operation = (await client.request("getOperation", {
        operationId,
      })) as any;
      expect(operation).toMatchObject({
        outcome: "succeeded",
        result: {
          id: committed.result.id,
          projectId: project.id,
          parentSessionId: source.id,
        },
      });
      const children = store
        .listSessions()
        .filter((s) => s.parentSessionId === source.id);
      expect(children).toHaveLength(1);
      const target = children[0]!;
      expect(target.id).toBe(operation.result.id);
      const key =
        "tsunami.branchOperation.v1:" +
        encodeURIComponent(source.id) +
        ":" +
        encodeURIComponent(message.id);
      const pending = await page.evaluate(
        (k) => JSON.parse(localStorage.getItem(k) ?? "null"),
        key,
      );
      expect(pending).toMatchObject({
        operationId,
        outcome: "unknown",
        text: branchSourceText,
      });
      expect(pending.target).toBeUndefined();
      const firstForks = events.filter(
        (e) => e.stage === "ipc-request" && e.method === "forkSession",
      );
      expect(firstForks).toHaveLength(1);
      expect(firstForks[0].params.operationId).toBe(operationId);
      // The renderer is still waiting on a real succeeded getOperation response. A repeat click cannot admit another fork.
      await button.click();
      expect(
        (await ipcEvents()).filter(
          (e) => e.stage === "ipc-request" && e.method === "forkSession",
        ),
      ).toHaveLength(1);
      await page.reload();
      await expect
        .poll(
          async () =>
            (await lines(eventFile)).some(
              (event) =>
                event.stage === "ipc-request" && event.method === "forkSession",
            ),
          { timeout: 5000 },
        )
        .toBe(true);
      expect(store.getSession(target.id)).toBeTruthy();
      const draftFault = {
        operationId,
        targetId: target.id,
        sha256: bodySha,
        textBytes: Buffer.byteLength(branchSourceText),
        injectedOnlyAfterSucceededSQLiteFork: true,
      };
      expect(draftFault).toMatchObject({
        operationId,
        targetId: target.id,
        sha256: bodySha,
        textBytes: 595018,
      });
      expect(new URL(page.url()).hash).toContain(source.id);
      expect(new URL(page.url()).hash).not.toContain(target.id);
      expect(store.getSession(target.id)).toBeTruthy();
      expect(
        store
          .listSessions()
          .filter((item) => item.parentSessionId === source.id),
      ).toHaveLength(1);
      expect(
        await page.evaluate(
          (id) =>
            localStorage.getItem(
              "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
            ),
          target.id,
        ),
      ).toBeNull();
      await page.reload();
      await expect
        .poll(async () => new URL(page!.url()).hash.includes(target.id), {
          timeout: 10000,
        })
        .toBe(true);
      await expect
        .poll(
          async () => page!.locator(".composer textarea").first().inputValue(),
          { timeout: 10000 },
        )
        .toBe(branchSourceText);
      expect(
        await page.evaluate((k) => localStorage.getItem(k), key),
      ).toBeNull();
      await fs.writeFile(eventFile + ".release-query", "release", {
        flag: "wx",
      });
      await expect
        .poll(
          async () =>
            (await ipcEvents()).some(
              (e) =>
                e.stage === "operation-query-response-released" &&
                e.operationId === operationId,
            ),
          { timeout: 4000 },
        )
        .toBe(true);
      await page.waitForTimeout(100);
      expect(new URL(page.url()).hash).toContain(target.id);
      expect(
        await page.locator(".composer textarea").first().inputValue(),
      ).toBe(branchSourceText);
      events = await ipcEvents();
      const allForks = events.filter(
        (e) => e.stage === "ipc-request" && e.method === "forkSession",
      );
      expect(allForks).toHaveLength(1);
      expect(allForks[0].params.operationId).toBe(operationId);
      const queries = events.filter(
        (e) =>
          e.stage === "host-client-returned-operation" &&
          e.operationId === operationId,
      );
      expect(queries.length).toBeGreaterThanOrEqual(2);
      expect(
        queries.every(
          (e) =>
            e.actual.outcome === "succeeded" &&
            e.actual.result.id === target.id,
        ),
      ).toBe(true);
      expect(
        store.listSessions().filter((s) => s.parentSessionId === source.id),
      ).toHaveLength(1);
      const drafts = await page.evaluate(
        ({ a, b }) =>
          [a, b].map((id) =>
            localStorage.getItem(
              "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
            ),
          ),
        { a: source.id, b: other.id },
      );
      expect(JSON.parse(drafts[0]!)).toBe(sentinels.source);
      expect(JSON.parse(drafts[1]!)).toBe(sentinels.other);
      await record(standalone ? "commit-drop-fixed" : "commit-drop-ordinary", {
        pid: app.process()?.pid,
        standalone,
        dataDir,
        source: {
          projectId: project.id,
          sessionId: source.id,
          messageId: message.id,
          sha256: bodySha,
          utf8Bytes: Buffer.byteLength(branchSourceText),
        },
        operationId,
        firstCommit: committed,
        sqliteOperationAtCommit: operation,
        queryBarrierObserved: committedQuery,
        uiPendingRecord: pending,
        targetDraftUtf8Bytes: Buffer.byteLength(branchSourceText),
        targetDraftSha256: bodySha,
        allForkRequests: allForks,
        allOperationQueries: queries,
        lateRelease: events.find(
          (e) => e.stage === "operation-query-response-released",
        ),
        sourceAndOtherDrafts: drafts.map((v) => JSON.parse(v!)),
        target: store.getSession(target.id),
        sessionsInHost: store.listSessions(),
        operationAfterRecovery: await client.request("getOperation", {
          operationId,
        }),
        fault: await fs.readFile(eventFile, "utf8"),
      });
    } catch (error) {
      await record("failure-" + (standalone ? "fixed" : "ordinary"), {
        error: String(error),
        url: page?.url(),
        sessions: store?.listSessions(),
        events: await fs.readFile(eventFile, "utf8").catch(() => "missing"),
        renderer: await page
          ?.evaluate(() => ({
            hash: location.hash,
            body: document.body.innerText.slice(-1000),
            pendingKeys: Object.keys(localStorage).filter((k) =>
              k.startsWith("tsunami.branchOperation.v1:"),
            ),
          }))
          .catch((e) => String(e)),
      });
      throw error;
    } finally {
      await page?.close().catch(() => undefined);
      client?.close();
      store?.close();
      await app?.close();
      await host?.stop();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10 });
    }
  },
  45000,
);
