import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

const IS_MAC = process.platform === "darwin";
const DOC_END = IS_MAC ? "Meta+ArrowDown" : "Control+End";
const SELECT_ALL = IS_MAC ? "Meta+a" : "Control+a";
const COPY_KEY = IS_MAC ? "Meta+c" : "Control+c";
const UNDO_KEY = IS_MAC ? "Meta+z" : "Control+z";
const REDO_KEY = IS_MAC ? "Meta+Shift+z" : "Control+y";

const evidenceBase = path.resolve("output/branch-responsiveness-independent");
const hash = (text: string) =>
  crypto.createHash("sha256").update(text).digest("hex");
async function bounded<T>(promise: Promise<T>, ms = 1500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Independent heartbeat exceeded " + ms + "ms")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
let activeOutput = "";
const clipboardObservations: unknown[] = [];
const pointerObservations: unknown[] = [];
async function copyVisible(
  page: Page,
  app: ElectronApplication,
  large: boolean,
) {
  const input = large
    ? page.locator(".large-draft-editor .monaco-editor")
    : page.locator(".conversation-column .composer > textarea");
  if (large) {
    const rect = await input.boundingBox();
    if (!rect) throw new Error("Visible editor has no rect");
    const hit = await input.evaluate((element) => {
      const r = element.getBoundingClientRect();
      const point = { x: r.x + 60, y: r.y + 40 };
      const target = document.elementFromPoint(point.x, point.y);
      return {
        point,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        inside: !!target && element.contains(target),
        tag: target?.tagName,
        className: target?.className,
        scrollX,
        scrollY,
      };
    });
    pointerObservations.push(hit);
    expect(
      hit.inside,
      "ordinary visible viewport pointer must hit Monaco, not a covering policy",
    ).toBe(true);
    await input.click({ position: { x: 60, y: 40 } });
  } else await input.click();
  await page.keyboard.press(SELECT_ALL);
  await app.evaluate(({ clipboard }) =>
    clipboard.writeText("independent-copy-pending"),
  );
  await page.keyboard.press(COPY_KEY);
  let value = "";
  await expect
    .poll(
      async () => {
        value = await app.evaluate(({ clipboard }) => clipboard.readText());
        return value !== "independent-copy-pending";
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  // Windows clipboard transports native textarea newlines as CRLF; queue payload remains checked byte-for-byte.
  const normalized = value
    .split(String.fromCharCode(13, 10))
    .join(String.fromCharCode(10));
  clipboardObservations.push({
    rawBytes: Buffer.byteLength(value),
    rawSha256: hash(value),
    normalizedBytes: Buffer.byteLength(normalized),
    normalizedSha256: hash(normalized),
    rule: "Windows clipboard CRLF to LF observation only; backend prompt no normalization",
    changed: value !== normalized,
  });
  if (value !== normalized && activeOutput)
    await fs.writeFile(
      path.join(
        activeOutput,
        "raw-clipboard-" + clipboardObservations.length + ".txt",
      ),
      value,
      { flag: "wx" },
    );
  return normalized;
}
async function modelSnapshot(
  page: Page,
): Promise<{ uri: string; length: number; language: string }[]> {
  const asset = (await fs.readdir("dist-renderer/assets")).find(
    (name) => name.startsWith("monacoSetup-") && name.endsWith(".js"),
  );
  if (!asset) throw new Error("Built Monaco module not found");
  const resource = new URL("assets/" + asset, page.url()).href;
  return page.evaluate(
    "(async () => { const exports = await import(" +
      JSON.stringify(resource) +
      "); const monaco = Object.values(exports).map(entry => entry && entry.monaco ? entry.monaco : entry).find(entry => entry && entry.editor && entry.editor.getModels); if (!monaco) throw new Error('Loaded Monaco API unavailable'); return monaco.editor.getModels().map(model => ({uri:model.uri.toString(),length:model.getValueLength(),language:model.getLanguageId()})); })()",
  );
}
it.each([
  { fixed: false, large: false },
  { fixed: true, large: false },
  { fixed: false, large: true },
  { fixed: true, large: true },
])(
  "independently verifies visible branch editor and real durable queue: %j",
  async ({ fixed, large }) => {
    const output = path.join(
      evidenceBase,
      new Date().toISOString().replace(/[:.]/g, "-") +
        "-" +
        crypto.randomUUID(),
    );
    await fs.mkdir(evidenceBase, { recursive: true });
    await fs.mkdir(output, { recursive: false });
    activeOutput = output;
    const clipboardStart = clipboardObservations.length;
    const pointerStart = pointerObservations.length;
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-independent-branch-"),
    );
    const host = new RuntimeHost(root);
    let app: ElectronApplication | undefined;
    let error: unknown;
    const timeline: unknown[] = [];
    const started = performance.now();
    const record = (stage: string, data: unknown = {}) =>
      timeline.push({ stage, elapsedMs: performance.now() - started, data });
    const forks: { params: Record<string, unknown>; result?: any }[] = [];
    const sends: Record<string, unknown>[] = [];
    let gateRun: string | undefined;
    try {
      await host.start();
      const project = host.store.createProject({
        rootPath: root,
        name: "Independent branch project",
        permissionMode: "ask",
      });
      const source = host.store.createSession(project.id, "Independent source");
      const other = host.store.createSession(project.id, "Independent other");
      host.store.setSetting("lastProjectId", project.id);
      host.store.setSetting("lastSessionId", source.id);
      host.store.setSetting("permissionMode", "ask");
      const text = large
        ? "T21-BEGIN-" + "汉😀".repeat(85000) + "-T21-END"
        : "独立短分支😀";
      if (large) expect(Buffer.byteLength(text)).toBe(595018);
      const message = host.store.addMessage(source.id, "user", text);
      const state = host as unknown as {
        dispatchMethod(
          method: string,
          params: Record<string, unknown>,
        ): Promise<unknown>;
      };
      const original = state.dispatchMethod.bind(host);
      await original("saveProvider", {
        id: "independent-local",
        name: "Independent no-model queue",
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:9/v1",
        modelId: "local-unused",
        contextWindow: 1000000,
        enabled: true,
      });
      host.store.setSetting("lastProviderId", "independent-local");
      vi.spyOn(state, "dispatchMethod").mockImplementation(
        async (method, params) => {
          if (method === "enqueueMessage") sends.push(structuredClone(params));
          if (method !== "forkSession") return original(method, params);
          const call = {
            params: structuredClone(params),
            result: undefined as any,
          };
          forks.push(call);
          call.result = await original(method, params);
          record("fork-settled", call);
          return call.result;
        },
      );
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(process.env))
        if (
          value !== undefined &&
          ![
            "ELECTRON_RUN_AS_NODE",
            "TSUNAMI_ALLOW_INSECURE_SECRETS",
            "VITE_DEV_SERVER_URL",
          ].includes(key)
        )
          env[key] = value;
      env.TSUNAMI_INDEPENDENT_DATA = root;
      app = await electron.launch({
        executablePath: createRequire(import.meta.url)("electron") as string,
        args: [
          path.resolve("tests/independent-maturity-desktop.fixture.cjs"),
          "--user-data-dir=" + root,
        ],
        env,
        timeout: 30000,
      });
      const page = await app.firstWindow();
      page.setDefaultTimeout(5000);
      page.on("pageerror", (err) => record("pageerror", err.message));
      await page.waitForFunction(
        () => typeof window.tsunami?.request === "function",
        undefined,
        { timeout: 20_000 },
      );
      await page.addInitScript(
        ({ a, b }) => {
          const key = (id: string) =>
            "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text";
          if (localStorage.getItem(key(a)) === null)
            localStorage.setItem(key(a), JSON.stringify("SOURCE-SENTINEL"));
          if (localStorage.getItem(key(b)) === null)
            localStorage.setItem(key(b), JSON.stringify("OTHER-SENTINEL"));
        },
        { a: source.id, b: other.id },
      );
      await page.evaluate(
        ({ id, fixed }) => {
          location.hash = "session=" + id + (fixed ? "&standalone=1" : "");
        },
        { id: source.id, fixed },
      );
      await page.reload();
      const row = page.locator('[data-message-id="' + message.id + '"]');
      await row.waitFor();
      if (large) {
        const reader = row.locator(".message-content-reader");
        await reader.getByRole("button", { name: /读取完整消息/ }).click();
        for (
          let i = 0;
          i < 16 && (await reader.locator(":scope > pre").count()) === 0;
          i++
        ) {
          const next = reader.getByRole("button", { name: /继续读取下一段/ });
          await expect
            .poll(
              async () =>
                (await next.count()) +
                (await reader.locator(":scope > pre").count()),
            )
            .toBeGreaterThan(0);
          if (await next.count()) await next.click();
        }
        expect(await reader.locator(":scope > pre").textContent()).toBe(text);
      }
      const branchStart = performance.now();
      await row
        .getByRole("button", { name: "编辑为新分支", exact: true })
        .click();
      await expect
        .poll(() => Boolean(forks[0]?.result), { timeout: 10_000 })
        .toBe(true);
      const target = forks[0]!.result as { id: string };
      expect(target.id).not.toBe(source.id);
      expect(typeof forks[0]!.params.operationId).toBe("string");
      const pulseStart = performance.now();
      await bounded(
        page.evaluate(() => ({
          now: Date.now(),
          session: new URLSearchParams(location.hash.slice(1)).get("session"),
        })),
      );
      record("branch-heartbeat", {
        ms: performance.now() - pulseStart,
        totalMs: performance.now() - branchStart,
      });
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 10_000 })
        .toContain(target.id);
      const editor = page.locator(".large-draft-editor .monaco-editor");
      if (large) {
        await editor.waitFor();
        expect(await editor.isVisible()).toBe(true);
        expect(
          await page
            .locator(".conversation-column .composer > textarea")
            .getAttribute("aria-hidden"),
        ).toBe("true");
      } else {
        await expect
          .poll(
            () =>
              page
                .locator(".conversation-column .composer > textarea")
                .inputValue(),
            { timeout: 10_000 },
          )
          .toBe(text);
      }
      expect(await copyVisible(page, app, large)).toBe(text);
      record("visible-body-original", {
        bytes: Buffer.byteLength(text),
        sha256: hash(text),
        large,
      });
      if (!large && !fixed) {
        const native = page.locator(
          ".conversation-column .composer > textarea",
        );
        await native.fill("x".repeat(65536));
        expect(await page.locator(".large-draft-editor").count()).toBe(0);
        await native.press(DOC_END);
        await native.press("z");
        await page.locator(".large-draft-editor .monaco-editor").waitFor();
        expect(await copyVisible(page, app, true)).toBe(
          "x".repeat(65536) + "z",
        );
        await page.keyboard.type(text);
        expect(await copyVisible(page, app, true)).toBe(text);
        expect(
          await page.locator(".large-draft-editor .monaco-editor").count(),
        ).toBe(1);
        record("utf16-threshold-65536-65537-and-same-session-short-retention");
        await page.reload();
        expect(await page.locator(".large-draft-editor").count()).toBe(0);
        expect(await copyVisible(page, app, false)).toBe(text);
      }
      if (large) {
        await page.locator(".mode-segment button").last().focus();
        let reached = false;
        for (let i = 0; i < 40; i++) {
          await page.keyboard.press("Tab");
          if (
            await page.evaluate(() =>
              Boolean(document.activeElement?.closest(".large-draft-editor")),
            )
          ) {
            reached = true;
            break;
          }
        }
        expect(reached).toBe(true);
        await editor.click({ position: { x: 60, y: 40 } });
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.type("small undo checkpoint");
        expect(await copyVisible(page, app, true)).toBe(
          "small undo checkpoint",
        );
        expect(await editor.isVisible()).toBe(true);
        const traverse = async (shortcut: string, expected: string) => {
          for (let i = 0; i < 8; i++) {
            if ((await copyVisible(page, app!, true)) === expected) return;
            await page.keyboard.press(shortcut);
          }
          expect(await copyVisible(page, app!, true)).toBe(expected);
        };
        await traverse(UNDO_KEY, text);
        await traverse(REDO_KEY, "small undo checkpoint");
        await traverse(UNDO_KEY, text);
        record("visible-undo-redo-and-short-retained");
      }
      await page.reload();
      expect(await copyVisible(page, app, large)).toBe(text);
      record("fork-reload-exact");
      const models = large ? await modelSnapshot(page) : [];
      record("actual-model-inventory", models);
      if (large) {
        expect(
          models.some(
            (m) => m.length === text.length && m.language === "plaintext",
          ),
        ).toBe(true);
      }
      if (!fixed) {
        await page
          .locator(".sidebar")
          .getByRole("button", { name: "Independent other", exact: true })
          .click();
        await expect
          .poll(() => new URL(page.url()).hash.includes(other.id), {
            timeout: 10_000,
          })
          .toBe(true);
        expect(await copyVisible(page, app, false)).toBe("OTHER-SENTINEL");
        if (large) {
          await expect
            .poll(async () => {
              const after = await modelSnapshot(page);
              return models.every(
                (old) => !after.some((item) => item.uri === old.uri),
              );
            })
            .toBe(true);
          record("model-disposed-on-switch", {
            before: models,
            after: await modelSnapshot(page),
          });
        }
        await page.reload();
        expect(await copyVisible(page, app, false)).toBe("OTHER-SENTINEL");
      } else {
        await page.evaluate((id) => {
          location.hash = "session=" + id + "&standalone=1";
        }, other.id);
        await page.reload();
        expect(await copyVisible(page, app, false)).toBe("OTHER-SENTINEL");
      }
      await page.evaluate(
        ({ id, fixed }) => {
          location.hash = "session=" + id + (fixed ? "&standalone=1" : "");
        },
        { id: target.id, fixed },
      );
      await page.reload();
      expect(await copyVisible(page, app, large)).toBe(text);
      const drafts = await page.evaluate(
        ({ a, b, c }) =>
          [a, b, c].map((id) =>
            localStorage.getItem(
              "tsunami.sessionDraft.v2:" + encodeURIComponent(id) + ":text",
            ),
          ),
        { a: source.id, b: other.id, c: target.id },
      );
      expect(JSON.parse(drafts[0]!)).toBe("SOURCE-SENTINEL");
      expect(JSON.parse(drafts[1]!)).toBe("OTHER-SENTINEL");
      expect(JSON.parse(drafts[2]!)).toBe(text);
      const gate = host.store.createRun(target.id);
      gateRun = gate.id;
      host.store.updateRun(gate.id, "running");
      await page.reload();
      const visible = large
        ? page.locator(".large-draft-editor .monaco-editor")
        : page.locator(".conversation-column .composer > textarea");
      await (large
        ? visible.click({ position: { x: 60, y: 40 } })
        : visible.click());
      await page.keyboard.press(DOC_END);
      const composing = large ? page.locator(".large-draft-editor") : visible;
      await composing.dispatchEvent("compositionstart", { data: "中" });
      await composing.dispatchEvent("keydown", {
        key: "Enter",
        code: "Enter",
        isComposing: true,
        bubbles: true,
      });
      expect(sends).toHaveLength(0);
      await composing.dispatchEvent("compositionend", { data: "中" });
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("独立编辑汉😀");
      const edited = text + String.fromCharCode(10) + "独立编辑汉😀";
      expect(await copyVisible(page, app, large)).toBe(edited);
      await page.screenshot({
        path: path.join(output, "edited-visible-before-send.png"),
        fullPage: true,
      });
      expect(sends).toHaveLength(0);
      await (large
        ? visible.click({ position: { x: 60, y: 40 } })
        : visible.click());
      await page.keyboard.press(DOC_END);
      await page.keyboard.press("Enter");
      await expect.poll(() => sends.length, { timeout: 10_000 }).toBe(1);
      expect(sends[0]!.prompt).toBe(edited);
      expect(sends[0]!.sessionId).toBe(target.id);
      expect(sends[0]!.permissionMode).toBe("ask");
      expect(sends[0]!.executionMode).toBe("trusted_local");
      const queuedId = String(sends[0]!.id);
      await expect
        .poll(() => host.store.getQueuedMessage(queuedId)?.status)
        .toBe("queued");
      expect(host.store.getQueuedMessage(queuedId)?.prompt).toBe(edited);
      const reopened = new RuntimeStore(root);
      try {
        expect(reopened.getQueuedMessage(queuedId)?.prompt).toBe(edited);
      } finally {
        reopened.close();
      }
      await page.screenshot({
        path: path.join(output, "visible-editor-and-durable-queue.png"),
        fullPage: true,
      });
      await page
        .locator(".message-queue-panel")
        .getByRole("button", { name: /取消/ })
        .click();
      await expect
        .poll(() => host.store.getQueuedMessage(queuedId)?.status)
        .toBe("cancelled");
      expect(sends).toHaveLength(1);
      expect(forks).toHaveLength(1);
      const pulse = performance.now();
      await bounded(page.evaluate(() => Date.now()));
      record("real-queue-submitted-and-cancelled", {
        bytes: Buffer.byteLength(edited),
        sha256: hash(edited),
        id: queuedId,
        postSubmitPulseMs: performance.now() - pulse,
        queuePersisted: true,
        providerExecuted: false,
      });
      const dpi = await page.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
      }));
      record("same-window-dpi", dpi);
      const external = new HostClient(root);
      try {
        expect(await external.request("hostStatus")).toHaveProperty(
          "status",
          "ready",
        );
      } finally {
        external.close();
      }
      await fs.writeFile(
        path.join(output, "submission.json"),
        JSON.stringify(
          {
            params: sends[0],
            bytes: Buffer.byteLength(edited),
            sha256: hash(edited),
          },
          null,
          2,
        ),
      );
      record("case-pass", {
        fixed,
        large,
        source: source.id,
        target: target.id,
        other: other.id,
      });
    } catch (e) {
      error = e;
      record("case-fail", String(e));
    } finally {
      vi.restoreAllMocks();
      if (gateRun && host.store.db.open)
        host.store.updateRun(gateRun, "cancelled");
      if (app) {
        try {
          await bounded(app.close(), 3_000);
        } catch {
          app.process().kill();
        }
      }
      await host.stop();
      await fs.writeFile(
        path.join(output, "timeline.json"),
        JSON.stringify(
          {
            fixed,
            large,
            error: error ? String(error) : null,
            timeline,
            clipboard: clipboardObservations.slice(clipboardStart),
            pointers: pointerObservations.slice(pointerStart),
          },
          null,
          2,
        ),
      );
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
    if (error) throw error;
  },
  120_000,
);
