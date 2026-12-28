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
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { branchSourceText } from "./branch-responsiveness.fixture.js";

const root = path.resolve(
  "output/branch-operation-independent/t32-" +
    new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid +
    "-" +
    crypto.randomUUID(),
);
const sha = (text: string) =>
  crypto.createHash("sha256").update(text).digest("hex");
async function readEvents(file: string) {
  return (await fs.readFile(file, "utf8").catch(() => ""))
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

it.each([false, true])(
  "independently retries only Host-authoritative not_started with same persisted ID, standalone=%s",
  async (standalone) => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "t32-admission-"));
    const eventFile = path.join(
      root,
      standalone ? "main-fixed.jsonl" : "main-ordinary.jsonl",
    );
    let host: RuntimeHost | undefined;
    let store: RuntimeStore | undefined;
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    const forkAdmissions: any[] = [];
    const forkDispatches: any[] = [];
    const hostResponses: any[] = [];
    const queryResults: any[] = [];
    const claimIds: string[] = [];
    try {
      await fs.mkdir(root, { recursive: true });
      host = new RuntimeHost(dataDir);
      await host.start();
      store = new RuntimeStore(dataDir);
      const project = host.store.createProject({
        rootPath: dataDir,
        name: "T32 admission",
        permissionMode: "ask",
      });
      const source = host.store.createSession(project.id, "T32 source");
      const other = host.store.createSession(project.id, "T32 other");
      host.store.setSetting("lastProjectId", project.id);
      host.store.setSetting("lastSessionId", source.id);
      host.store.setSetting("lastProviderId", "");
      host.store.setSetting("permissionMode", "ask");
      const message = host.store.addMessage(
        source.id,
        "user",
        branchSourceText,
      );
      const bodySha = sha(branchSourceText);
      expect(Buffer.byteLength(branchSourceText)).toBe(595018);
      const internals = host as any;
      const originalDispatch = internals.dispatch.bind(host);
      const originalDispatchMethod = internals.dispatchMethod.bind(host);
      const originalWrite = internals.write.bind(host);
      internals.dispatch = async (
        method: string,
        params: Record<string, unknown>,
      ) => {
        if (method === "forkSession") {
          const attempt: any = {
            operationId: params.operationId,
            requestDeadlineAt: params.requestDeadlineAt,
          };
          forkAdmissions.push(attempt);
          if (forkAdmissions.length === 1) {
            const expired = { ...params, requestDeadlineAt: Date.now() - 1000 };
            attempt.injectedDeadline = expired.requestDeadlineAt;
            try {
              return await originalDispatch(method, expired);
            } catch (error) {
              attempt.error = String(error);
              attempt.afterRejection = {
                childCount: host!.store
                  .listSessions()
                  .filter((s) => s.parentSessionId === source.id).length,
                sessionCount: host!.store.listSessions().length,
                operation:
                  host!.store.getOperation(String(params.operationId)) ?? null,
              };
              throw error;
            }
          }
        }
        if (method === "getOperation" && params.operationId) {
          const result = await originalDispatch(method, params);
          queryResults.push({ operationId: params.operationId, result });
          return result;
        }
        return originalDispatch(method, params);
      };
      internals.dispatchMethod = async (
        method: string,
        params: Record<string, unknown>,
      ) => {
        if (method === "forkSession")
          forkDispatches.push({
            operationId: params.operationId,
            sessionId: params.sessionId,
            keepUserTurns: params.keepUserTurns,
          });
        return originalDispatchMethod(method, params);
      };
      const originalClaim = host.store.claimOperation.bind(host.store);
      host.store.claimOperation = (id: string, fingerprint: string) => {
        claimIds.push(id);
        return originalClaim(id, fingerprint);
      };
      internals.write = (socket: unknown, response: Record<string, any>) => {
        if (
          response.operationId ||
          response.result?.parentSessionId === source.id
        )
          hostResponses.push({ ...response });
        return originalWrite(socket, response);
      };
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TSUNAMI_T32_DATA: dataDir,
        TSUNAMI_T32_EVENTS: eventFile,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
      delete env.VITE_DEV_SERVER_URL;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [
          path.resolve("tests/independent-not-started-electron.fixture.cjs"),
          "--user-data-dir=" + dataDir,
        ],
        env: Object.fromEntries(
          Object.entries(env).filter(
            (e): e is [string, string] => typeof e[1] === "string",
          ),
        ),
        timeout: 30000,
      });
      page = await app.firstWindow();
      page.setDefaultTimeout(5000);
      await page.waitForFunction(
        () => typeof window.tsunami?.request === "function",
        undefined,
        { timeout: 20_000 },
      );
      await page.addInitScript(
        ({ a, b, sourceDraft, otherDraft }) => {
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(a) + ":text",
            JSON.stringify(sourceDraft),
          );
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(b) + ":text",
            JSON.stringify(otherDraft),
          );
        },
        {
          a: source.id,
          b: other.id,
          sourceDraft: "source sentinel",
          otherDraft: "other sentinel",
        },
      );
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
      }
      const button = row.getByRole("button", {
        name: /编辑为新分支|Edit in new branch/,
        exact: true,
      });
      expect(await button.isEnabled()).toBe(true);
      await button.click();
      const storageKey =
        "tsunami.branchOperation.v1:" +
        encodeURIComponent(source.id) +
        ":" +
        encodeURIComponent(message.id);
      await expect
        .poll(
          async () =>
            page!.evaluate((k) => {
              try {
                return JSON.parse(localStorage.getItem(k) ?? "null")?.outcome;
              } catch {
                return null;
              }
            }, storageKey),
          { timeout: 10000 },
        )
        .toBe("not_started");
      const saved = await page.evaluate(
        (k) => JSON.parse(localStorage.getItem(k)!),
        storageKey,
      );
      const operationId = saved.operationId as string;
      expect(saved).toMatchObject({
        sourceProjectId: project.id,
        sourceSessionId: source.id,
        sourceMessageId: message.id,
        bodySha256: bodySha,
        text: branchSourceText,
        operationId,
        outcome: "not_started",
      });
      expect(forkAdmissions).toHaveLength(1);
      expect(forkAdmissions[0].operationId).toBe(operationId);
      expect(forkAdmissions[0].error).toContain("REQUEST_EXPIRED");
      expect(forkAdmissions[0].afterRejection).toMatchObject({
        childCount: 0,
        sessionCount: 2,
        operation: null,
      });
      expect(claimIds.filter((id) => id === operationId)).toHaveLength(0);
      expect(forkDispatches).toHaveLength(0);
      const errorResponse = hostResponses.find(
        (r) => r.ok === false && r.operationId === operationId,
      );
      expect(errorResponse).toMatchObject({
        errorCode: "REQUEST_FAILED",
        operationId,
        outcome: "not_started",
      });
      expect(errorResponse.error).toContain("REQUEST_EXPIRED");
      const firstUiFork = (await readEvents(eventFile)).filter(
        (e) =>
          e.stage === "electron-main-request" && e.method === "forkSession",
      );
      expect(firstUiFork).toHaveLength(1);
      expect(firstUiFork[0].params.operationId).toBe(operationId);
      const beforeRetry = {
        childCount: store
          .listSessions()
          .filter((s) => s.parentSessionId === source.id).length,
        sessionCount: store.listSessions().length,
        operation: store.getOperation(operationId) ?? null,
        claimIds: claimIds.filter((id) => id === operationId),
        forkDispatches: [...forkDispatches],
      };
      expect(beforeRetry).toMatchObject({
        childCount: 0,
        sessionCount: 2,
        operation: null,
        claimIds: [],
        forkDispatches: [],
      });
      await button.click();
      await expect
        .poll(
          async () =>
            queryResults.some(
              (q) =>
                q.operationId === operationId &&
                q.result.outcome === "not_started",
            ),
          { timeout: 8000 },
        )
        .toBe(true);
      await expect
        .poll(
          () =>
            forkDispatches.filter((d) => d.operationId === operationId).length,
          { timeout: 8000 },
        )
        .toBe(1);
      await expect
        .poll(
          async () =>
            new URL(page!.url()).hash.includes(
              store!.listSessions().find((s) => s.parentSessionId === source.id)
                ?.id ?? "invalid",
            ),
          { timeout: 8000 },
        )
        .toBe(true);
      const target = store
        .listSessions()
        .find((s) => s.parentSessionId === source.id)!;
      await expect
        .poll(() => page!.locator(".composer textarea").first().inputValue(), {
          timeout: 8000,
        })
        .toBe(branchSourceText);
      expect(forkAdmissions).toHaveLength(2);
      expect(forkAdmissions.map((a) => a.operationId)).toEqual([
        operationId,
        operationId,
      ]);
      expect(forkAdmissions[1].requestDeadlineAt).toBeGreaterThan(Date.now());
      expect(claimIds.filter((id) => id === operationId)).toEqual([
        operationId,
      ]);
      expect(forkDispatches).toHaveLength(1);
      expect(forkDispatches[0]).toMatchObject({
        operationId,
        sessionId: source.id,
        keepUserTurns: 0,
      });
      expect(queryResults).toContainEqual({
        operationId,
        result: { outcome: "not_started" },
      });
      const finalOp = store.getOperation(operationId);
      expect(finalOp).toMatchObject({
        id: operationId,
        outcome: "succeeded",
        result: {
          id: target.id,
          projectId: project.id,
          parentSessionId: source.id,
        },
      });
      expect(
        store.listSessions().filter((s) => s.parentSessionId === source.id),
      ).toHaveLength(1);
      expect(store.listSessions()).toHaveLength(3);
      const savedSource = await page.evaluate(
        (id) =>
          localStorage.getItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
          ),
        source.id,
      );
      const savedOther = await page.evaluate(
        (id) =>
          localStorage.getItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
          ),
        other.id,
      );
      expect(JSON.parse(savedSource!)).toBe("source sentinel");
      expect(JSON.parse(savedOther!)).toBe("other sentinel");
      const mainEvents = await readEvents(eventFile);
      const requests = mainEvents.filter(
        (e) =>
          e.stage === "electron-main-request" && e.method === "forkSession",
      );
      expect(requests).toHaveLength(2);
      expect(requests.map((e) => e.params.operationId)).toEqual([
        operationId,
        operationId,
      ]);
      const evidence = {
        standalone,
        pid: app.process()?.pid,
        projectId: project.id,
        sourceId: source.id,
        otherId: other.id,
        messageId: message.id,
        sourceBytes: Buffer.byteLength(branchSourceText),
        sourceSha256: bodySha,
        operationId,
        actualHostErrorResponse: errorResponse,
        firstAdmission: forkAdmissions[0],
        beforeExplicitRetry: beforeRetry,
        hostGetOperationNotStarted: queryResults[0],
        retryAdmission: forkAdmissions[1],
        operationClaims: claimIds.filter((id) => id === operationId),
        dispatchForkCalls: forkDispatches,
        target,
        finalOperation: finalOp,
        finalSessionCount: store.listSessions().length,
        sourceDraft: JSON.parse(savedSource!),
        otherDraft: JSON.parse(savedOther!),
        ipcForkRequests: requests,
        rawHostResponses: hostResponses,
      };
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(
          root,
          standalone ? "not-started-fixed.json" : "not-started-ordinary.json",
        ),
        JSON.stringify(evidence, null, 2),
        { flag: "wx" },
      );
    } catch (error) {
      await fs.mkdir(root, { recursive: true });
      await fs
        .writeFile(
          path.join(
            root,
            standalone ? "failure-fixed.json" : "failure-ordinary.json",
          ),
          JSON.stringify(
            {
              error: String(error),
              attempts: forkAdmissions,
              claims: claimIds,
              dispatches: forkDispatches,
              responses: hostResponses,
              queries: queryResults,
              sessions: store?.listSessions(),
            },
            null,
            2,
          ),
          { flag: "wx" },
        )
        .catch(() => {});
      throw error;
    } finally {
      await page?.close().catch(() => undefined);
      await app?.close().catch(() => undefined);
      await host?.stop();
      store?.close();
      await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10 });
    }
  },
  45000,
);
