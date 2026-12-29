import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { type ElectronApplication, _electron as electron } from "playwright";
import { expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host.js";
import {
  branchSourceText,
  electronEntry,
} from "./branch-responsiveness.fixture";

const IS_MAC = process.platform === "darwin";
const DOC_END = IS_MAC ? "Meta+ArrowDown" : "Control+End";
const SELECT_ALL = IS_MAC ? "Meta+a" : "Control+a";
const COPY_KEY = IS_MAC ? "Meta+c" : "Control+c";
const UNDO_KEY = IS_MAC ? "Meta+z" : "Control+z";
const REDO_KEY = IS_MAC ? "Meta+Shift+z" : "Control+y";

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

it.each([
  { standalone: false, large: false },
  { standalone: true, large: false },
  { standalone: false, large: true },
  { standalone: true, large: true },
])(
  "branches once with full isolated draft and responsive renderer: %j",
  async ({ standalone, large }) => {
    const output = path.resolve(
      "output/branch-operation-repair",
      new Date().toISOString().replace(/[:.]/g, "-") +
        "-" +
        crypto.randomUUID(),
    );
    await fs.mkdir(output, { recursive: true });
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-branch-"));
    const host = new RuntimeHost(root);
    let app: ElectronApplication | undefined;
    const timeline: unknown[] = [];
    const started = performance.now();
    const record = (event: string, detail: unknown = {}) =>
      timeline.push({ at: performance.now() - started, event, detail });
    let failure: unknown;
    try {
      await host.start();
      const project = host.store.createProject({
        rootPath: root,
        name: "Branch source",
        permissionMode: "ask",
      });
      const source = host.store.createSession(
        project.id,
        "Branch source session",
      );
      const other = host.store.createSession(
        project.id,
        "Other isolated draft",
      );
      host.store.setSetting("lastProjectId", project.id);
      host.store.setSetting("lastSessionId", source.id);
      host.store.setSetting("permissionMode", "ask");
      const text = large ? branchSourceText : "Short branch 汉😀 content";
      expect(Buffer.byteLength(branchSourceText)).toBe(595018);
      const message = host.store.addMessage(source.id, "user", text);
      const state = host as unknown as {
        dispatchMethod(
          method: string,
          params: Record<string, unknown>,
        ): Promise<unknown>;
      };
      const original = state.dispatchMethod.bind(host);
      await original("saveProvider", {
        id: "branch-local",
        name: "Branch synthetic receiver",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:9/v1",
        modelId: "synthetic",
        contextWindow: 1000000,
      });
      host.store.setSetting("lastProviderId", "branch-local");
      const submitted: Record<string, unknown>[] = [];
      const queued: Record<string, unknown>[] = [];
      const forks: { params: Record<string, unknown>; result?: any }[] = [];
      vi.spyOn(state, "dispatchMethod").mockImplementation(
        async (method, params) => {
          if (method === "snapshot") {
            const snapshot = (await original(method, params)) as Record<
              string,
              unknown
            >;
            return { ...snapshot, queuedMessages: queued };
          }
          if (method === "enqueueMessage") {
            submitted.push(params);
            const item = {
              ...params,
              status: "queued",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            queued.push(item);
            record("synthetic-enqueue", {
              id: params.id,
              sessionId: params.sessionId,
              bytes: Buffer.byteLength(String(params.prompt)),
              sha256: crypto
                .createHash("sha256")
                .update(String(params.prompt))
                .digest("hex"),
            });
            return item;
          }
          if (method === "getQueuedMessage")
            return queued.find((item) => item.id === params.id);
          if (method === "cancelQueuedMessage") {
            const item = queued.find((item) => item.id === params.id)!;
            item.status = "cancelled";
            return item;
          }
          if (method !== "forkSession") return original(method, params);
          const call = { params, result: undefined as any };
          forks.push(call);
          record("fork-admitted", params);
          call.result = await original(method, params);
          record("fork-settled", call.result);
          return call.result;
        },
      );
      const entry = path.join(output, "electron-entry.cjs");
      await fs.writeFile(entry, electronEntry);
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
      const page = await app.firstWindow();
      page.setDefaultTimeout(5000);
      page.on("console", (message) => {
        if (message.text().startsWith("BRANCH_TRACE"))
          record("renderer", message.text());
      });
      page.on("pageerror", (error) => record("pageerror", error.message));
      await page.waitForFunction(
        () => typeof window.tsunami?.request === "function",
        undefined,
        { timeout: 20_000 },
      );
      await page.addInitScript(() => {
        const trace = (event: string, data: unknown) =>
          console.log(
            "BRANCH_TRACE",
            performance.now(),
            event,
            JSON.stringify(data),
          );
        const request = window.tsunami.request.bind(window.tsunami);
        window.tsunami.request = async (
          ...args: Parameters<typeof request>
        ) => {
          trace("request", { method: args[0], sessionId: args[1]?.sessionId });
          const result = await request(...args);
          trace("response", { method: args[0] });
          return result;
        };
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          const start = performance.now();
          setItem.call(this, key, value);
          if (key.includes("Draft"))
            trace("draft-write", {
              key,
              bytes: new TextEncoder().encode(value).length,
              elapsed: performance.now() - start,
            });
        };
        new PerformanceObserver((list) =>
          list.getEntries().forEach((entry) =>
            trace("long-task", {
              start: entry.startTime,
              duration: entry.duration,
            }),
          ),
        ).observe({ type: "longtask", buffered: true });
        document.addEventListener(
          "click",
          (event) => {
            const button = (event.target as Element).closest("button");
            if (button?.textContent?.includes("编辑为新分支"))
              trace("branch-click", {});
          },
          true,
        );
      });
      await page.evaluate(
        ({ sourceId, otherId, standalone }) => {
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(sourceId) + ":text",
            JSON.stringify("source draft sentinel"),
          );
          localStorage.setItem(
            "tsunami.sessionDraft.v2:" + encodeURIComponent(otherId) + ":text",
            JSON.stringify("other draft sentinel"),
          );
          window.location.hash = standalone
            ? "session=" + sourceId + "&standalone=1"
            : "";
        },
        { sourceId: source.id, otherId: other.id, standalone },
      );
      await page.reload();
      const row = page.locator('[data-message-id="' + message.id + '"]');
      await row.waitFor();
      if (large) {
        const reader = row.locator(".message-content-reader");
        const complete = reader.locator("pre.message-content-reader-text");
        for (let chunk = 0; chunk < 10 && !(await complete.count()); chunk++) {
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
                const progress = await reader
                  .locator('[role="status"]')
                  .first()
                  .textContent();
                return Number(
                  progress
                    ?.match(/已读取\s+([\d,]+)/)?.[1]
                    ?.replaceAll(",", "") ?? 0,
                );
              },
              { timeout: 15_000 },
            )
            .toBeGreaterThan(chunk * 65530);
        }
        await expect
          .poll(async () => complete.count(), { timeout: 15_000 })
          .toBe(1);
        expect(await complete.textContent()).toBe(text);
      }
      record("read-complete", {
        bytes: Buffer.byteLength(text),
        sha256: crypto.createHash("sha256").update(text).digest("hex"),
      });
      await row.getByRole("button", { name: "复制消息", exact: true }).click();
      await expect
        .poll(() => app!.evaluate(({ clipboard }) => clipboard.readText()), {
          timeout: 3_000,
        })
        .toBe(text);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Debugger.enable");
      let pausedFrames: unknown;
      cdp.on("Debugger.paused", (event) => {
        pausedFrames = event.callFrames.map((frame) => ({
          functionName: frame.functionName,
          url: frame.url,
          location: frame.location,
        }));
      });
      await cdp.send("Profiler.enable");
      await cdp.send("Profiler.start");
      try {
        await row
          .getByRole("button", { name: "编辑为新分支", exact: true })
          .click();
        record("click-returned");
      } catch (error) {
        record("click-error", String(error));
      }
      await expect
        .poll(() => Boolean(forks[0]?.result), { timeout: 10_000 })
        .toBe(true);
      const target = forks[0]!.result;
      expect(target).toBeTruthy();
      expect(target.parentSessionId).toBe(source.id);
      const heartbeatStart = performance.now();
      const heartbeat = await bounded(
        page.evaluate(() => ({
          at: performance.now(),
          url: location.href,
          bytes: new TextEncoder().encode(
            (
              document.querySelector(
                ".conversation-column .composer textarea",
              ) as HTMLTextAreaElement
            )?.value ?? "",
          ).length,
        })),
        1500,
      ).catch((error) => ({ error: String(error) }));
      record("heartbeat", {
        elapsed: performance.now() - heartbeatStart,
        value: heartbeat,
      });
      if ("error" in heartbeat) {
        await bounded(cdp.send("Debugger.pause"), 1500).catch((error) =>
          record("pause-error", String(error)),
        );
        await fs.writeFile(
          path.join(output, "paused-stack.json"),
          JSON.stringify(pausedFrames ?? null),
        );
        await bounded(cdp.send("Debugger.resume"), 1500).catch((error) =>
          record("resume-error", String(error)),
        );
      }
      const profile = await bounded(cdp.send("Profiler.stop"), 1500).catch(
        (error) => ({ error: String(error) }),
      );
      await fs.writeFile(
        path.join(output, "profile.json"),
        JSON.stringify(profile),
      );
      const observed = await bounded(
        page.evaluate(() => ({
          text: (
            document.querySelector(
              ".conversation-column .composer textarea",
            ) as HTMLTextAreaElement
          )?.value,
          drafts: Object.fromEntries(
            Object.keys(localStorage)
              .filter((key) => key.includes("Draft"))
              .map((key) => [key, localStorage.getItem(key)]),
          ),
          title: document.querySelector(".conversation-header h1")?.textContent,
        })),
        1500,
      ).catch((error) => ({ error: String(error) }));
      await fs.writeFile(
        path.join(output, "state.json"),
        JSON.stringify(observed),
      );
      record(
        "state",
        "text" in observed
          ? {
              bytes: Buffer.byteLength(observed.text ?? ""),
              title: observed.title,
            }
          : observed,
      );
      expect("error" in heartbeat).toBe(false);
      expect("text" in observed && observed.text === text).toBe(true);
      expect("title" in observed && observed.title).toBe(target.title);
      expect(typeof forks[0]!.params.operationId).toBe("string");
      expect(new URL(page.url()).hash).toContain("session=" + target.id);
      if ("drafts" in observed) {
        const key = (id: string) =>
          "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text";
        expect(JSON.parse(observed.drafts[key(source.id)]!)).toBe(
          "source draft sentinel",
        );
        expect(JSON.parse(observed.drafts[key(other.id)]!)).toBe(
          "other draft sentinel",
        );
        expect(JSON.parse(observed.drafts[key(target.id)]!)).toBe(text);
      }
      const composerValue = page.locator(
        ".conversation-column .composer > textarea",
      );
      if (large) {
        const editor = page.locator(".large-draft-editor .monaco-editor");
        await editor.waitFor();
        await page.locator(".mode-segment button").last().focus();
        let reachedEditor = false;
        for (let tab = 0; tab < 40; tab++) {
          await page.keyboard.press("Tab");
          if (
            await page.evaluate(() =>
              Boolean(document.activeElement?.closest(".large-draft-editor")),
            )
          ) {
            reachedEditor = true;
            break;
          }
        }
        expect(reachedEditor).toBe(true);
        record("editor-tab-reachable");
        await editor.click({ position: { x: 60, y: 40 } });
        await page.keyboard.press(DOC_END);
        await page.keyboard.type("!");
        await expect
          .poll(() => composerValue.inputValue(), { timeout: 5_000 })
          .toBe(text + "!");
        await page.keyboard.press("Backspace");
        await expect
          .poll(() => composerValue.inputValue(), { timeout: 5_000 })
          .toBe(text);
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.type("short replacement");
        await expect
          .poll(() => composerValue.inputValue(), { timeout: 5_000 })
          .toBe("short replacement");
        expect(await editor.count()).toBe(1);
        const traverseUndoGroups = async (
          shortcut: string,
          expected: string,
        ) => {
          for (let step = 0; step < 8; step++) {
            const before = await composerValue.inputValue();
            if (before === expected) break;
            await page.keyboard.press(shortcut);
            await expect
              .poll(async () => (await composerValue.inputValue()) !== before, {
                timeout: 5_000,
              })
              .toBe(true);
            const value = await composerValue.inputValue();
            record("model-history-group", {
              shortcut,
              step,
              bytes: Buffer.byteLength(value),
              sha256: crypto.createHash("sha256").update(value).digest("hex"),
            });
          }
          expect((await composerValue.inputValue()) === expected).toBe(true);
        };
        await traverseUndoGroups(UNDO_KEY, text);
        await traverseUndoGroups(REDO_KEY, "short replacement");
        await traverseUndoGroups(UNDO_KEY, text);
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.press(COPY_KEY);
        await expect
          .poll(
            async () =>
              (await app!.evaluate(({ clipboard }) => clipboard.readText())) ===
              text,
            { timeout: 5_000 },
          )
          .toBe(true);
      } else {
        await composerValue.press(DOC_END);
        await composerValue.press("!");
        await expect
          .poll(() => composerValue.inputValue(), { timeout: 5_000 })
          .toBe(text + "!");
        await composerValue.press("Backspace");
        await expect
          .poll(() => composerValue.inputValue(), { timeout: 5_000 })
          .toBe(text);
      }
      record("keyboard-edit-and-copy-verified");
      await page.getByRole("button", { name: "规划", exact: true }).click();
      expect(
        await page
          .getByRole("button", { name: "规划", exact: true })
          .getAttribute("class"),
      ).toContain("selected");
      await page.reload();
      await expect
        .poll(() =>
          page
            .locator(".conversation-column .composer > textarea")
            .inputValue(),
        )
        .toBe(text);
      for (const [id, expected] of [
        [source.id, "source draft sentinel"],
        [other.id, "other draft sentinel"],
        [target.id, text],
      ]) {
        if (standalone || id === target.id) {
          const url = new URL(page.url());
          url.hash = "session=" + id + (standalone ? "&standalone=1" : "");
          await page.goto(url.href);
        } else {
          const title = host.store
            .listSessions()
            .find((item) => item.id === id)!.title;
          await page
            .locator(".sidebar")
            .getByRole("button", { name: title, exact: true })
            .click();
          await expect
            .poll(() => new URL(page.url()).hash.includes("session=" + id))
            .toBe(true);
        }
        await page.reload();
        await expect
          .poll(() =>
            page
              .locator(".conversation-column .composer > textarea")
              .inputValue(),
          )
          .toBe(expected);
      }
      record("reload-and-isolation-verified");
      const actualInput = large
        ? page.locator(".large-draft-editor .monaco-editor .inputarea")
        : composerValue;
      if (large) {
        await page
          .locator(".large-draft-editor .monaco-editor")
          .click({ position: { x: 60, y: 40 } });
      } else {
        await actualInput.focus();
      }
      await page.keyboard.press(DOC_END);
      const composingTarget = large
        ? page.locator(".large-draft-editor")
        : actualInput;
      await composingTarget.dispatchEvent("compositionstart", { data: "中" });
      await composingTarget.dispatchEvent("keydown", {
        key: "Enter",
        code: "Enter",
        isComposing: true,
        bubbles: true,
      });
      expect(submitted).toHaveLength(0);
      await composingTarget.dispatchEvent("compositionend", { data: "中" });
      await page.keyboard.press("Shift+Enter");
      await expect
        .poll(() => composerValue.inputValue(), { timeout: 5_000 })
        .toBe(text + "\n");
      expect(submitted).toHaveLength(0);
      await page.keyboard.type("追加稿汉😀");
      const edited = text + "\n追加稿汉😀";
      await expect
        .poll(() => composerValue.inputValue(), { timeout: 5_000 })
        .toBe(edited);
      await page.screenshot({ path: path.join(output, "edited-composer.png") });
      await page.keyboard.press("Enter");
      await expect.poll(() => submitted.length, { timeout: 10_000 }).toBe(1);
      expect(
        submitted[0]!.prompt === edited,
        "submitted prompt exactly matches edited visible model",
      ).toBe(true);
      expect(submitted[0]!.sessionId).toBe(target.id);
      expect(submitted[0]!.permissionMode).toBe("ask");
      expect(submitted[0]!.executionMode).toBe("trusted_local");
      expect(typeof submitted[0]!.id).toBe("string");
      await fs.writeFile(
        path.join(output, "synthetic-submission.json"),
        JSON.stringify(submitted),
      );
      await expect.poll(() => composerValue.inputValue()).toBe("");
      const afterSubmitStart = performance.now();
      await bounded(
        page.evaluate(() => performance.now()),
        1500,
      );
      record("post-submit-heartbeat", {
        elapsed: performance.now() - afterSubmitStart,
      });
      const cancel = page
        .locator(".message-queue-panel")
        .getByRole("button", { name: /取消|Cancel/ });
      await cancel.click();
      await expect.poll(() => queued[0]!.status).toBe("cancelled");
      expect(submitted).toHaveLength(1);
      const finalDrafts = await page.evaluate(() =>
        Object.fromEntries(
          Object.keys(localStorage)
            .filter((key) => key.includes("Draft"))
            .map((key) => [key, localStorage.getItem(key)]),
        ),
      );
      const draftKey = (id: string) =>
        "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text";
      expect(JSON.parse(finalDrafts[draftKey(source.id)]!)).toBe(
        "source draft sentinel",
      );
      expect(JSON.parse(finalDrafts[draftKey(other.id)]!)).toBe(
        "other draft sentinel",
      );
      record("edited-enter-submit-cancel-verified", {
        submissions: submitted.length,
      });
      expect(forks).toHaveLength(1);
    } catch (error) {
      failure = error;
      record("failure", String(error));
    } finally {
      await fs.writeFile(
        path.join(output, "timeline.json"),
        JSON.stringify({ standalone, large, timeline }, null, 2),
      );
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

it.each([
  "soft",
  "off",
  "break-all",
  "no-spellcheck",
  "monospace",
  "bidi-override",
])(
  "measures isolated native textarea layout with full original body wrap=%s",
  async (wrap) => {
    const output = path.resolve(
      "output/branch-operation-repair",
      new Date().toISOString().replace(/[:.]/g, "-") +
        "-" +
        crypto.randomUUID(),
    );
    await fs.mkdir(output, { recursive: true });
    const entry = path.join(output, "layout.cjs");
    await fs.writeFile(
      entry,
      'const { app, BrowserWindow } = require("electron"); app.setPath("userData", process.env.TSUNAMI_NATIVE_DATA); app.setPath("sessionData", process.env.TSUNAMI_NATIVE_DATA); app.whenReady().then(()=>{ const win=new BrowserWindow({show:false}); win.loadURL("data:text/html,<textarea style=width:760px;height:100px;line-height:1.5></textarea>"); });',
    );
    const profileRoot = path.join(output, "profile-data");
    await fs.mkdir(profileRoot);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TSUNAMI_NATIVE_DATA: profileRoot,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await electron.launch({
      executablePath: createRequire(import.meta.url)("electron") as string,
      args: [entry],
      env: Object.fromEntries(
        Object.entries(env).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    });
    try {
      const page = await app.firstWindow();
      const start = performance.now();
      const result = await bounded(
        page.evaluate(
          ({ wrap, text }) => {
            const textarea = document.querySelector("textarea")!;
            textarea.wrap = wrap === "off" ? "off" : "soft";
            if (wrap === "break-all") textarea.style.wordBreak = "break-all";
            if (wrap === "no-spellcheck") textarea.spellcheck = false;
            if (wrap === "monospace") {
              textarea.style.fontFamily = "monospace";
              textarea.style.fontKerning = "none";
              textarea.style.fontVariantLigatures = "none";
            }
            if (wrap === "bidi-override") {
              textarea.style.unicodeBidi = "bidi-override";
              textarea.dir = "ltr";
            }
            const start = performance.now();
            textarea.value = text;
            const height = textarea.scrollHeight;
            return {
              elapsed: performance.now() - start,
              height,
              bytes: new TextEncoder().encode(textarea.value).length,
            };
          },
          { wrap, text: branchSourceText },
        ),
        1500,
      ).catch((error) => ({ error: String(error) }));
      await fs.writeFile(
        path.join(output, "native-layout.json"),
        JSON.stringify(
          { wrap, result, nodeElapsed: performance.now() - start },
          null,
          2,
        ),
      );
    } finally {
      try {
        await bounded(app.close(), 1500);
      } catch {
        app.process().kill();
      }
    }
  },
  15000,
);
