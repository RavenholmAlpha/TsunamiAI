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
import { expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host.js";
import { recoveryElectronEntry } from "./branch-operation-recovery.fixture";
import { branchSourceText } from "./branch-responsiveness.fixture";

async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Bound exceeded " + ms + "ms")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const controls = [
  "drop-reload",
  "transport-timeout",
  "late-reply",
  "target-draft-write",
  "draft-write",
  "pending-write",
  "pending-outcome",
  "not-started",
  "stale-view",
  "stale-version",
] as const;
it.each(
  controls.flatMap((mode) =>
    [false, true].map((standalone) => ({ mode, standalone })),
  ),
)(
  "recovers the same durable branch operation under $mode standalone=$standalone",
  async ({ mode, standalone }) => {
    const output = path.resolve(
      "output/branch-operation-repair",
      new Date().toISOString().replace(/[:.]/g, "-") +
        "-" +
        crypto.randomUUID(),
    );
    await fs.mkdir(output, { recursive: true });
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-branch-recovery-"),
    );
    const host = new RuntimeHost(root);
    let app: ElectronApplication | undefined;
    let page: Page | undefined;
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    let failure: unknown;
    let releaseBackend: (() => void) | undefined;
    let backendReleased = false;
    let admissionExpired = false;
    let notStartedProof: Record<string, unknown> | undefined;
    const admissionAttempts: {
      operationId: unknown;
      requestDeadlineAt: unknown;
    }[] = [];
    try {
      await host.start();
      const project = host.store.createProject({
        rootPath: root,
        name: "Recovery source",
        permissionMode: "ask",
      });
      const source = host.store.createSession(
        project.id,
        "Recovery source session",
      );
      const other = host.store.createSession(
        project.id,
        "Other recovery draft",
      );
      host.store.setSetting("lastProjectId", project.id);
      host.store.setSetting("lastSessionId", source.id);
      host.store.setSetting("permissionMode", "ask");
      const message = host.store.addMessage(
        source.id,
        "user",
        branchSourceText,
      );
      const state = host as unknown as {
        dispatchMethod(
          method: string,
          params: Record<string, unknown>,
        ): Promise<unknown>;
      };
      const original = state.dispatchMethod.bind(host);
      if (mode === "not-started") {
        const admission = host as unknown as {
          dispatch(
            method: string,
            params: Record<string, unknown>,
          ): Promise<unknown>;
        };
        const originalAdmission = admission.dispatch.bind(host);
        vi.spyOn(admission, "dispatch").mockImplementation(
          async (method, params) => {
            if (method !== "forkSession")
              return originalAdmission(method, params);
            admissionAttempts.push({
              operationId: params.operationId,
              requestDeadlineAt: params.requestDeadlineAt,
            });
            if (!admissionExpired) {
              admissionExpired = true;
              const expired = {
                ...params,
                requestDeadlineAt: Date.now() - 1000,
              };
              try {
                return await originalAdmission(method, expired);
              } catch (error) {
                const operationId = String(params.operationId);
                notStartedProof = {
                  operationId,
                  error: String(error),
                  childCount: host.store
                    .listSessions()
                    .filter((item) => item.parentSessionId === source.id)
                    .length,
                  sessionCount: host.store.listSessions().length,
                  operation: host.store.getOperation(operationId) ?? null,
                  expiredDeadlineAt: expired.requestDeadlineAt,
                };
                throw error;
              }
            }
            return originalAdmission(method, params);
          },
        );
      }
      vi.spyOn(state, "dispatchMethod").mockImplementation(
        async (method, params) => {
          calls.push({ method, params });
          const result = await original(method, params);
          if (mode === "transport-timeout" && method === "forkSession") {
            await new Promise<void>((resolve) => {
              releaseBackend = () => {
                backendReleased = true;
                resolve();
              };
            });
          }
          return result;
        },
      );
      await original("saveProvider", {
        id: "branch-local",
        name: "Branch recovery receiver",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:9/v1",
        modelId: "synthetic",
        contextWindow: 1000000,
      });
      host.store.setSetting("lastProviderId", "branch-local");
      const entry = path.join(output, "electron-entry.cjs");
      await fs.writeFile(entry, recoveryElectronEntry);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        TSUNAMI_BRANCH_DATA: root,
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.VITE_DEV_SERVER_URL;
      delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [entry, "--user-data-dir=" + root],
        env: Object.fromEntries(
          Object.entries(env).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        ),
        timeout: 30000,
      });
      const activePage = await app.firstWindow();
      page = activePage;
      activePage.setDefaultTimeout(15000);
      await activePage.addInitScript(
        (fault) => {
          const originalRequest = window.tsunami.request.bind(window.tsunami);
          const originalSet = Storage.prototype.setItem;
          const recoveryMode = sessionStorage.getItem("branch-recovery-mode");
          (window as any).__branchRecovery = {
            mode: recoveryMode,
            forkCalls: [],
            queryCalls: Number(
              sessionStorage.getItem("branch-query-calls") ?? "0",
            ),
            queryFailures:
              sessionStorage.getItem("branch-query-failures") === null
                ? fault.queryFailures
                : Number(sessionStorage.getItem("branch-query-failures")),
            release: null,
            lateStarted: false,
            storageFailure:
              recoveryMode === "pending-write" ||
              recoveryMode === "target-draft-write" ||
              recoveryMode === "draft-write",
            storageWrites: [],
            requestLog: [],
          };
          window.tsunami.request = async (method, params, options) => {
            (window as any).__branchRecovery.requestLog.push({
              method,
              params,
            });
            if (method === "forkSession" && params) {
              let result: unknown;
              try {
                result = await originalRequest(
                  method,
                  params,
                  recoveryMode === "transport-timeout"
                    ? { ...options, timeoutMs: 150 }
                    : options,
                );
              } catch (error) {
                if (recoveryMode === "not-started") {
                  const message =
                    error instanceof Error ? error.message : String(error);
                  sessionStorage.setItem(
                    "branch-host-not-started-error",
                    message,
                  );
                }
                throw error;
              }
              (window as any).__branchRecovery.forkCalls.push(
                params.operationId,
              );
              if (
                recoveryMode === "drop-reload" ||
                recoveryMode === "pending-outcome"
              )
                throw new Error(
                  JSON.stringify({
                    code: "REQUEST_TIMEOUT",
                    outcome: "unknown",
                    operationId: params.operationId,
                  }),
                );
              if (
                ["late-reply", "stale-view", "stale-version"].includes(
                  recoveryMode ?? "",
                )
              ) {
                (window as any).__branchRecovery.lateStarted = true;
                await new Promise<void>((resolve) => {
                  (window as any).__branchRecovery.release = resolve;
                });
              }
              return result;
            }
            if (method === "getOperation" && params) {
              const count =
                Number(sessionStorage.getItem("branch-query-calls") ?? "0") + 1;
              sessionStorage.setItem("branch-query-calls", String(count));
              (window as any).__branchRecovery.queryCalls = count;
              if (
                recoveryMode === "pending-outcome" &&
                !sessionStorage.getItem("release-pending-outcome")
              )
                return { id: params.operationId, outcome: "pending" };
            }
            if (
              method === "getOperation" &&
              params &&
              (window as any).__branchRecovery.queryFailures > 0
            ) {
              const left = --(window as any).__branchRecovery.queryFailures;
              sessionStorage.setItem("branch-query-failures", String(left));
              throw new Error(
                JSON.stringify({
                  code: "REQUEST_TIMEOUT",
                  outcome: "unknown",
                  operationId: params.operationId,
                }),
              );
            }
            return originalRequest(method, params, options);
          };
          Storage.prototype.setItem = function (key, value) {
            if (
              recoveryMode === "draft-write" &&
              key.startsWith("tsunami.sessionDraft.v2:") &&
              key.endsWith(":text") &&
              value.length > 200000 &&
              (window as any).__branchRecovery.storageFailure
            ) {
              (window as any).__branchRecovery.storageFailure = false;
              (window as any).__branchRecovery.storageWrites.push({
                key,
                draft: true,
                willFail: true,
              });
              throw new DOMException(
                "Injected target draft quota failure",
                "QuotaExceededError",
              );
            }
            if (
              key.startsWith("tsunami.branchOperation.v1:") &&
              (window as any).__branchRecovery.storageFailure
            ) {
              let parsed: any;
              try {
                parsed = JSON.parse(value);
              } catch {}
              const fail =
                (recoveryMode === "pending-write" && !parsed?.target) ||
                (recoveryMode === "target-draft-write" &&
                  Boolean(parsed?.target));
              (window as any).__branchRecovery.storageWrites.push({
                key,
                hasTarget: Boolean(parsed?.target),
                willFail: fail,
              });
              if (fail) {
                (window as any).__branchRecovery.storageFailure = false;
                throw new DOMException(
                  "Injected branch storage quota failure",
                  "QuotaExceededError",
                );
              }
            }
            return originalSet.call(this, key, value);
          };
        },
        {
          mode,
          queryFailures: mode === "drop-reload" ? 100 : 0,
          storageFailure:
            mode === "target-draft-write" || mode === "pending-write",
        },
      );
      await activePage.evaluate(
        ({ sessionId, otherId, standalone, mode }) => {
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" +
              encodeURIComponent(sessionId) +
              ":text",
            JSON.stringify("source sentinel"),
          );
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(otherId) + ":text",
            JSON.stringify("other sentinel"),
          );
          sessionStorage.setItem("branch-recovery-mode", mode);
          window.location.hash =
            "session=" + sessionId + (standalone ? "&standalone=1" : "");
        },
        { sessionId: source.id, otherId: other.id, standalone, mode },
      );
      await activePage.reload();
      const row = activePage.locator('[data-message-id="' + message.id + '"]');
      await row.waitFor();
      const reader = row.locator(".message-content-reader");
      const complete = reader.locator("pre.message-content-reader-text");
      for (let index = 0; index < 10 && !(await complete.count()); index++) {
        const next = reader.getByRole("button", {
          name: /读取完整消息|继续读取下一段/,
        });
        await expect
          .poll(async () => (await complete.count()) + (await next.count()), {
            timeout: 10_000,
          })
          .toBeGreaterThan(0);
        if (await complete.count()) break;
        await next.click();
        await expect
          .poll(
            async () => {
              if (await complete.count()) return 595018;
              const value = await reader
                .locator('[role="status"]')
                .first()
                .textContent();
              return Number(
                value?.match(/已读取\s+([\d,]+)/)?.[1]?.replaceAll(",", "") ??
                  0,
              );
            },
            { timeout: 15_000 },
          )
          .toBeGreaterThan(index * 65530);
      }
      await expect
        .poll(async () => complete.count(), { timeout: 15_000 })
        .toBe(1);
      expect(await complete.textContent()).toBe(branchSourceText);
      const branch = row.getByRole("button", {
        name: "编辑为新分支",
        exact: true,
      });
      await branch.click();
      if (mode === "transport-timeout") {
        await expect
          .poll(() => Boolean(releaseBackend), { timeout: 10_000 })
          .toBe(true);
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Number(sessionStorage.getItem("branch-query-calls")),
              ),
            { timeout: 10_000 },
          )
          .toBeGreaterThanOrEqual(1);
        const operationId = String(
          calls.find((call) => call.method === "forkSession")!.params
            .operationId,
        );
        expect(host.store.getOperation(operationId)?.outcome).toBe("pending");
        expect(
          host.store
            .listSessions()
            .filter((item) => item.parentSessionId === source.id),
        ).toHaveLength(1);
        await branch.click();
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(1);
        releaseBackend!();
        await expect
          .poll(() => host.store.getOperation(operationId)?.outcome, {
            timeout: 10_000,
          })
          .toBe("succeeded");
        await activePage.reload();
      } else if (mode === "drop-reload") {
        await expect
          .poll(
            () => calls.filter((call) => call.method === "forkSession").length,
            { timeout: 10_000 },
          )
          .toBe(1);
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Number(sessionStorage.getItem("branch-query-calls")),
              ),
            { timeout: 10_000 },
          )
          .toBeGreaterThanOrEqual(1);
        const queriesBeforeRepeat = await activePage.evaluate(() =>
          Number(sessionStorage.getItem("branch-query-calls")),
        );
        await branch.click();
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Number(sessionStorage.getItem("branch-query-calls")),
              ),
            { timeout: 10_000 },
          )
          .toBeGreaterThan(queriesBeforeRepeat);
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(1);
        await activePage.evaluate(() =>
          sessionStorage.setItem("branch-query-failures", "0"),
        );
        await activePage.reload();
        await expect
          .poll(
            () =>
              activePage.locator(".large-draft-editor .monaco-editor").count(),
            { timeout: 15_000 },
          )
          .toBe(1);
        await expect
          .poll(
            () =>
              activePage
                .locator(".conversation-column .composer > textarea")
                .inputValue(),
            { timeout: 10_000 },
          )
          .toBe(branchSourceText);
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Number(sessionStorage.getItem("branch-query-calls")),
              ),
            { timeout: 10_000 },
          )
          .toBeGreaterThan(queriesBeforeRepeat);
      } else if (mode === "pending-outcome") {
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Number(sessionStorage.getItem("branch-query-calls")),
              ),
            { timeout: 10_000 },
          )
          .toBeGreaterThanOrEqual(1);
        await branch.click();
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(1);
        await activePage.evaluate(() =>
          sessionStorage.setItem("release-pending-outcome", "1"),
        );
        await activePage.reload();
      } else if (mode === "not-started") {
        await expect
          .poll(() => activePage.locator('[role="alert"]').count(), {
            timeout: 10_000,
          })
          .toBeGreaterThan(0);
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(0);
        expect(admissionExpired).toBe(true);
        expect(notStartedProof?.childCount).toBe(0);
        expect(notStartedProof?.sessionCount).toBe(2);
        expect(notStartedProof?.operation).toBe(null);
        expect(String(notStartedProof?.error)).toContain("REQUEST_EXPIRED");
        const authoritativeError = await activePage.evaluate(() =>
          sessionStorage.getItem("branch-host-not-started-error"),
        );
        expect(authoritativeError).toContain('"outcome":"not_started"');
        expect(authoritativeError).toContain("REQUEST_EXPIRED");
        const savedId = await activePage.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem(
                Object.keys(localStorage).find((key) =>
                  key.startsWith("tsunami.branchOperation.v1:"),
                )!,
              )!,
            ).operationId,
        );
        await branch.click();
        await expect
          .poll(
            () => calls.filter((call) => call.method === "forkSession").length,
            { timeout: 10_000 },
          )
          .toBe(1);
        expect(
          calls.find((call) => call.method === "forkSession")!.params
            .operationId,
        ).toBe(savedId);
        expect(admissionAttempts).toHaveLength(2);
        expect(
          admissionAttempts.every((attempt) => attempt.operationId === savedId),
        ).toBe(true);
        await fs.writeFile(
          path.join(output, "authoritative-not-started.json"),
          JSON.stringify(
            {
              standalone,
              notStartedProof,
              authoritativeError,
              savedId,
              admissionAttempts,
            },
            null,
            2,
          ),
        );
      } else if (mode === "stale-view" || mode === "stale-version") {
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Boolean((window as any).__branchRecovery.lateStarted),
              ),
            { timeout: 10_000 },
          )
          .toBe(true);
        if (mode === "stale-version") {
          host.store.db
            .prepare("UPDATE messages SET text=? WHERE id=?")
            .run("Changed message version 汉😀", message.id);
          await activePage.reload();
          await expect
            .poll(
              () =>
                activePage
                  .locator('[data-message-id="' + message.id + '"]')
                  .textContent(),
              { timeout: 10_000 },
            )
            .toContain("Changed message version");
          await expect
            .poll(
              () =>
                activePage
                  .locator(".conversation-column .composer > textarea")
                  .inputValue(),
              { timeout: 10_000 },
            )
            .toBe("source sentinel");
          expect(
            host.store
              .listSessions()
              .filter((item) => item.parentSessionId === source.id),
          ).toHaveLength(1);
          expect(
            await activePage.evaluate(
              () =>
                Object.keys(localStorage).filter((key) =>
                  key.startsWith("tsunami.branchOperation.v1:"),
                ).length,
            ),
          ).toBe(1);
          await fs.writeFile(
            path.join(output, "stale-result.json"),
            JSON.stringify({
              mode,
              standalone,
              sourceId: source.id,
              calls,
              pendingRetained: true,
            }),
          );
          return;
        } else {
          if (standalone)
            await activePage.locator(".sidebar-toggle-btn").click();
          await activePage
            .locator(".sidebar")
            .getByRole("button", { name: "Other recovery draft", exact: true })
            .click();
          await expect
            .poll(
              () =>
                activePage
                  .locator(".conversation-column .composer > textarea")
                  .inputValue(),
              { timeout: 10_000 },
            )
            .toBe("other sentinel");
        }
        await activePage.evaluate(() =>
          ((window as any).__branchRecovery.release as () => void)(),
        );
        await bounded(
          activePage.evaluate(() => performance.now()),
          1500,
        );
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(1);
        await fs.writeFile(
          path.join(output, "stale-result.json"),
          JSON.stringify({
            mode,
            standalone,
            calls,
            sessionHash: new URL(activePage.url()).hash,
          }),
        );
        if (mode === "stale-view") {
          await expect
            .poll(
              () =>
                activePage
                  .locator(".conversation-column .composer > textarea")
                  .inputValue(),
              { timeout: 10_000 },
            )
            .toBe("other sentinel");
          expect(new URL(activePage.url()).hash).not.toContain(
            String(
              (
                host.store.getOperation(
                  String(
                    calls.find((call) => call.method === "forkSession")!.params
                      .operationId,
                  ),
                )!.result as any
              ).id,
            ),
          );
        }
        return;
      } else if (mode === "late-reply") {
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                Boolean((window as any).__branchRecovery.lateStarted),
              ),
            { timeout: 10_000 },
          )
          .toBe(true);
        await branch.click();
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(1);
        await activePage.evaluate(() =>
          ((window as any).__branchRecovery.release as () => void)(),
        );
      } else if (mode === "draft-write") {
        await expect
          .poll(
            () =>
              activePage.evaluate(() =>
                ((window as any).__branchRecovery.storageWrites as any[]).some(
                  (write) => write.draft && write.willFail,
                ),
              ),
            { timeout: 10_000 },
          )
          .toBe(true);
        await expect
          .poll(
            () =>
              activePage
                .locator(".conversation-column .composer > textarea")
                .inputValue(),
            { timeout: 10_000 },
          )
          .toBe(branchSourceText);
      } else if (mode === "pending-write") {
        await expect
          .poll(() => activePage.locator('[role="alert"]').count(), {
            timeout: 10_000,
          })
          .toBeGreaterThan(0);
        expect(
          calls.filter((call) => call.method === "forkSession"),
        ).toHaveLength(0);
        await branch.click();
      }
      await expect
        .poll(
          () => calls.filter((call) => call.method === "forkSession").length,
          { timeout: 10_000 },
        )
        .toBe(1);
      await expect
        .poll(
          () =>
            activePage.locator(".large-draft-editor .monaco-editor").count(),
          { timeout: 15_000 },
        )
        .toBe(1);
      const result = host.store.getOperation(
        String(
          calls.find((call) => call.method === "forkSession")!.params
            .operationId,
        ),
      );
      expect(result?.outcome).toBe("succeeded");
      const target = result?.result as {
        id: string;
        projectId: string;
        parentSessionId: string;
      };
      expect(target.parentSessionId).toBe(source.id);
      expect(
        host.store
          .listSessions()
          .filter((item) => item.parentSessionId === source.id),
      ).toHaveLength(1);
      await expect
        .poll(
          () =>
            activePage
              .locator(".conversation-column .composer > textarea")
              .inputValue(),
          { timeout: 10_000 },
        )
        .toBe(branchSourceText);
      expect(new URL(activePage.url()).hash).toContain(target.id);
      const forkCalls = calls.filter((call) => call.method === "forkSession");
      expect(
        new Set(forkCalls.map((call) => call.params.operationId)).size,
      ).toBe(1);
      if (mode === "drop-reload")
        expect(
          await activePage.evaluate(() =>
            Number(sessionStorage.getItem("branch-query-calls")),
          ),
        ).toBeGreaterThanOrEqual(3);
      await activePage.locator(".large-draft-editor .view-lines").click();
      // Monaco follows each system's own "end of document" key.
      await activePage.keyboard.press(
        process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End",
      );
      await activePage.keyboard.type("追加");
      await expect
        .poll(
          () =>
            activePage
              .locator(".conversation-column .composer > textarea")
              .inputValue(),
          { timeout: 10_000 },
        )
        .toBe(branchSourceText + "追加");
      const drafts = await activePage.evaluate(
        ({ sourceId, otherId }) => ({
          source: localStorage.getItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(sourceId) + ":text",
          ),
          other: localStorage.getItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(otherId) + ":text",
          ),
        }),
        { sourceId: source.id, otherId: other.id },
      );
      expect(JSON.parse(drafts.source!)).toBe("source sentinel");
      expect(JSON.parse(drafts.other!)).toBe("other sentinel");
      const pulse = await bounded(
        activePage.evaluate(() => performance.now()),
        1500,
      );
      expect(pulse).toBeGreaterThan(0);
      const final = {
        mode,
        standalone,
        operationId: forkCalls[0]!.params.operationId,
        target,
        sourceId: source.id,
        bodySha256: crypto
          .createHash("sha256")
          .update(branchSourceText)
          .digest("hex"),
        editedBytes: Buffer.byteLength(branchSourceText + "追加"),
        pulse,
        calls: calls.map((call) => ({
          method: call.method,
          operationId: call.params.operationId,
        })),
      };
      await fs.writeFile(
        path.join(output, "recovery.json"),
        JSON.stringify(final, null, 2),
      );
    } catch (error) {
      failure = error;
      await fs.writeFile(
        path.join(output, "failure.json"),
        JSON.stringify(
          {
            mode,
            standalone,
            error: String(error),
            calls: calls.map((call) => ({
              method: call.method,
              operationId: call.params.operationId,
            })),
            browserState: page
              ? await page
                  .evaluate(() => ({
                    fault: (window as any).__branchRecovery,
                    stored: Object.keys(localStorage)
                      .filter((key) => key.includes("branchOperation"))
                      .map((key) => localStorage.getItem(key)?.slice(0, 260)),
                  }))
                  .catch((error) => String(error))
              : null,
          },
          null,
          2,
        ),
      );
    } finally {
      if (releaseBackend && !backendReleased) releaseBackend();
      if (app) {
        try {
          await bounded(app.close(), 1500);
        } catch {
          app.process().kill();
        }
      }
      vi.restoreAllMocks();
      await host.stop();
    }
    if (failure) throw failure;
  },
  60000,
);
