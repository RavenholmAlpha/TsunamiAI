import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  independentEvidencePath,
  independentEvidenceRunDirectory,
} from "./independent-evidence-path.js";
import { installReadabilityFixture } from "./maturity-readability.fixture";
import { installMaturityFixture } from "./maturity-workspace.fixture";
import {
  redactionExamples,
  requestFailure,
  syntheticSecrets,
} from "./technical-error-redaction.fixture";

const redactionEvidence = path.resolve(
  "output/technical-error-redaction-repair",
  new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID(),
);

let server: ViteDevServer;
let browser: Browser;
let url = "";
beforeAll(async () => {
  server = await createServer({
    logLevel: "error",
    server: { host: "127.0.0.1", port: 5320, strictPort: false },
  });
  await server.listen();
  url =
    "http://127.0.0.1:" + (server.httpServer!.address() as AddressInfo).port;
  browser = await chromium.launch({ headless: true });
  await fs.mkdir(redactionEvidence, { recursive: true });
}, 30000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
});
const longPath = "C:/独立验证长路径/" + "nested-long-project-name/".repeat(8);
async function open(
  width: number,
  height: number,
  language: "zh-CN" | "en-US",
  theme: "light" | "dark",
  runUnknown = false,
) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(5000);
  const snapshot = installReadabilityFixture(longPath, language, theme);
  if (runUnknown) {
    delete snapshot.activeRuns![0]!.effectiveConfig;
    snapshot.activeRuns![0]!.effectiveConfigStatus = "unknown";
  }
  await page.addInitScript(installMaturityFixture, snapshot);
  await page.goto(url, { timeout: 25_000 });
  await page
    .getByRole("button", {
      name: language === "zh-CN" ? "允许一次" : "Allow once",
    })
    .waitFor();
  return page;
}
async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: path.join(redactionEvidence, name + ".png"),
    fullPage: true,
  });
}

describe("UI readability repair", { timeout: 35_000 }, () => {
  it("routes new audit evidence to a unique safe directory", () => {
    const root = path.resolve(
      "output/quality-repair-round2/independent-evidence",
    );
    const run = independentEvidenceRunDirectory();
    const relative = path.relative(root, run);
    expect(
      relative && !relative.startsWith("..") && !path.isAbsolute(relative),
    ).toBe(true);
    expect(independentEvidencePath("layout.json")).toBe(
      path.join(run, "layout.json"),
    );
    expect(() =>
      independentEvidencePath(
        "..",
        "..",
        "..",
        "maturity-independent",
        "old.json",
      ),
    ).toThrow("escapes its run directory");
    expect(() =>
      independentEvidencePath(
        path.resolve("output/maturity-independent/desktop-cancel.json"),
      ),
    ).toThrow("escapes its run directory");
  });
  it("routes evidence to a unique safe directory and refuses the frozen t4 path", () => {
    const root = path.resolve(
      "output/quality-repair-round2/independent-evidence",
    );
    const run = independentEvidenceRunDirectory();
    const relative = path.relative(root, run);
    expect(
      relative && !relative.startsWith("..") && !path.isAbsolute(relative),
    ).toBe(true);
    expect(independentEvidencePath("ui", "layout.json")).toBe(
      path.join(run, "ui", "layout.json"),
    );
    expect(() =>
      independentEvidencePath(
        "..",
        "..",
        "..",
        "maturity-independent",
        "old.json",
      ),
    ).toThrow("escapes its run directory");
    expect(() =>
      independentEvidencePath(
        path.resolve("output/maturity-independent/desktop-cancel.json"),
      ),
    ).toThrow("escapes its run directory");
  });
  it.each([
    [1440, 900, "zh-CN", "light"],
    [1440, 900, "en-US", "dark"],
    [1440, 900, "zh-CN", "dark"],
    [1440, 900, "en-US", "light"],
    [1024, 768, "zh-CN", "light"],
    [1024, 768, "en-US", "dark"],
    [1024, 768, "zh-CN", "dark"],
    [1024, 768, "en-US", "light"],
    [800, 600, "zh-CN", "light"],
    [800, 600, "en-US", "dark"],
    [800, 600, "zh-CN", "dark"],
    [800, 600, "en-US", "light"],
  ] as const)(
    "maps policy and wraps paths at %s x %s",
    async (width, height, language, theme) => {
      const page = await open(width, height, language, theme);
      try {
        const current = page.locator(".effective-policy");
        const next = page.locator(".next-request-policy");
        expect(await current.innerText()).toContain(
          language === "zh-CN" ? "父任务继承" : "Parent inherited",
        );
        expect(await current.innerText()).toContain(
          language === "zh-CN"
            ? "可信本机，无系统隔离"
            : "Trusted local, no OS isolation",
        );
        // Both rows stay on one line, so the words must also fit in it.
        for (const row of [current, next])
          expect(
            await row.evaluate((element) => {
              const line = element
                .querySelector(".policy-summary")!
                .getBoundingClientRect();
              const walker = document.createTreeWalker(
                element.querySelector(".policy-summary")!,
                NodeFilter.SHOW_TEXT,
                (node) =>
                  /无系统隔离|no OS isolation/.test(node.textContent ?? "")
                    ? NodeFilter.FILTER_ACCEPT
                    : NodeFilter.FILTER_SKIP,
              );
              const text = walker.nextNode()!;
              const range = document.createRange();
              range.selectNodeContents(text);
              const words = range.getBoundingClientRect();
              const box = text.parentElement!;
              return (
                box.scrollWidth <= box.clientWidth &&
                words.left >= line.left &&
                words.right <= line.right
              );
            }),
          ).toBe(true);
        expect(await current.innerText()).toContain(
          language === "zh-CN" ? "Token上限" : "Token limit",
        );
        expect(await current.innerText()).not.toMatch(
          /trusted_local|\{\"tokens\"/,
        );
        expect(await next.innerText()).toContain(
          language === "zh-CN" ? "下次请求设置" : "Next request settings",
        );
        expect(await next.innerText()).toContain("next request model");
        const metrics = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
          policy: document
            .querySelector(".effective-policy")!
            .getBoundingClientRect()
            .toJSON(),
          buttons: [
            ...document.querySelectorAll(
              ".approval-actions button,.run-status-bar button",
            ),
          ].map((button) => button.getBoundingClientRect().toJSON()),
        }));
        expect(metrics.scroll).toBeLessThanOrEqual(width + 1);
        expect(metrics.policy.width).toBeLessThanOrEqual(width);
        expect(
          metrics.buttons
            .filter((button) => button.width > 0)
            .every((button) => button.x >= 0 && button.right <= width + 1),
        ).toBe(true);
        await screenshot(
          page,
          "policy-" + width + "-" + language + "-" + theme,
        );
      } finally {
        await page.close();
      }
    },
  );
  it("keeps a missing persisted configuration unknown instead of inheriting current settings", async () => {
    const page = await open(1024, 768, "en-US", "dark", true);
    try {
      const current = page.locator(".effective-policy");
      expect(await current.innerText()).toMatch(/unknown/i);
      expect(await current.innerText()).not.toContain("next request model");
      await screenshot(page, "policy-unknown-legacy");
    } finally {
      await page.close();
    }
  });
  it("keeps denying one approval separate from stopping its source run", async () => {
    const page = await open(1024, 768, "en-US", "dark");
    try {
      await page
        .getByRole("button", { name: "Deny operation", exact: true })
        .click();
      await expect
        .poll(
          async () =>
            (
              await page.evaluate(() =>
                (window as any).maturityProbe.requests.filter(
                  (request: any) => request.method === "resolveApproval",
                ),
              )
            ).length,
        )
        .toBe(1);
      const decision = await page.evaluate(
        () =>
          (window as any).maturityProbe.requests.find(
            (request: any) => request.method === "resolveApproval",
          ).params,
      );
      expect(decision).toMatchObject({
        approvalId: "approval-other",
        expectedRevision: 1,
        decision: "denied",
      });
      expect(
        await page.evaluate(
          () =>
            (window as any).maturityProbe.requests.filter(
              (request: any) => request.method === "abortRun",
            ).length,
        ),
      ).toBe(0);
    } finally {
      await page.close();
    }
  });
  it("reads a partial UTF-8 message from the user action in main chat and Dock", async () => {
    const page = await open(1440, 900, "zh-CN", "light");
    const full =
      "第一段中文😀，第二段更长的文本用于跨UTF-8字节边界读取，最后校验完整内容。";
    const digest = createHash("sha256").update(full, "utf8").digest("hex");
    try {
      await page.evaluate(
        ({ fullText, hash }: { fullText: string; hash: string }) => {
          const api = window.tsunami as any;
          const original = api.request.bind(api);
          const probe = (window as any).maturityProbe;
          probe.readerRequests = [];
          probe.staleContentMetadata = false;
          probe.holdReader = false;
          const bytes = new TextEncoder().encode(fullText);
          api.request = async (
            method: string,
            params: Record<string, unknown> = {},
            options?: { signal?: AbortSignal },
          ) => {
            if (method === "listSessionMessages") {
              const result = await original(method, params);
              if (params.sessionId !== "s1" || params.beforeCursor)
                return result;
              return {
                ...result,
                items: result.items.map((message: any) =>
                  message.id === "m69"
                    ? {
                        ...message,
                        text: "[long content omitted; use Read full message]",
                        content: {
                          state: "partial",
                          utf8Bytes: bytes.length,
                          sha256: probe.staleContentMetadata
                            ? "stale-version-hash"
                            : hash,
                          readMethod: "readMessageContent",
                          chunkByteLimit: 8,
                        },
                      }
                    : message,
                ),
              };
            }
            if (method === "readMessageContent") {
              (window as any).maturityProbe.readerRequests.push(params);
              const offset = Number(params.byteOffset ?? 0);
              const limit = Number(params.byteLimit);
              if (
                params.projectId !== "p1" ||
                params.sessionId !== "s1" ||
                params.messageId !== "m69" ||
                params.expectedSha256 !== hash
              )
                throw new Error("MESSAGE_SCOPE_MISMATCH");
              let absolute = 0;
              let text = "";
              let size = 0;
              for (const character of Array.from(fullText)) {
                const width = new TextEncoder().encode(character).length;
                if (absolute < offset) {
                  absolute += width;
                  continue;
                }
                if (size + width > limit && text) break;
                text += character;
                size += width;
                absolute += width;
                if (size >= limit) break;
              }
              const complete = offset + size === bytes.length;
              const response = {
                messageId: "m69",
                sessionId: "s1",
                text,
                byteOffset: offset,
                nextByteOffset: offset + size,
                utf8Bytes: bytes.length,
                sha256:
                  probe.driftDigest && offset === 0 ? "f".repeat(64) : hash,
                complete,
              };
              if (probe.holdReader)
                return await new Promise((resolve, reject) => {
                  probe.releaseReader = () => resolve(response);
                  options?.signal?.addEventListener(
                    "abort",
                    () => {
                      probe.cancelReaderCalls =
                        (probe.cancelReaderCalls ?? 0) + 1;
                      reject(new Error("REQUEST_CANCELLED: unknown"));
                    },
                    { once: true },
                  );
                });
              return response;
            }
            return original(method, params);
          };
        },
        { fullText: full, hash: digest },
      );
      await page.getByRole("button", { name: "转到来源", exact: true }).click();
      const projectOne = page
        .locator(".project-tree-project")
        .filter({ hasText: "当前任务项目" });
      await projectOne.click();
      const sessionOne = page
        .locator(".session-item")
        .filter({ hasText: "当前任务" });
      if (!(await sessionOne.count())) {
        await projectOne.click();
        await sessionOne.waitFor();
      }
      await sessionOne.click();
      await page.evaluate(() => {
        (window as any).maturityProbe.holdReader = true;
      });
      const cancelledRow = page.locator('[data-message-id="m69"]');
      await cancelledRow.getByRole("button", { name: /读取完整消息/ }).focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() =>
          page.evaluate(() =>
            Boolean((window as any).maturityProbe.releaseReader),
          ),
        )
        .toBe(true);
      const cancelReader = cancelledRow
        .locator(".message-content-reader")
        .getByRole("button", { name: "取消读取" });
      await cancelReader.focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as any).maturityProbe.cancelReaderCalls ?? 0,
          ),
        )
        .toBe(1);
      await page.evaluate(() => {
        const probe = (window as any).maturityProbe;
        probe.holdReader = false;
        probe.releaseReader?.();
      });
      await page.waitForTimeout(0);
      expect(
        await cancelledRow.locator(".message-content-reader pre").count(),
      ).toBe(0);
      const projectTwo = page
        .locator(".project-tree-project")
        .filter({ hasText: "来源项目中文长名称" });
      await projectTwo.click();
      await page.evaluate(() => {
        (window as any).maturityProbe.driftDigest = true;
      });
      await projectOne.click();
      if (!(await sessionOne.count())) {
        await projectOne.click();
        await sessionOne.waitFor();
      }
      await sessionOne.click();
      const row = page.locator('[data-message-id="m69"]');
      const mainReader = row.locator(".message-content-reader");
      const rowButton = row.getByRole("button", { name: /读取完整消息/ });
      await rowButton.focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() => mainReader.locator("[role=alert]").count())
        .toBe(1);
      expect(await mainReader.locator("[role=alert]").textContent()).toContain(
        "消息在读取期间已更改",
      );
      expect(await mainReader.locator(":scope > pre").count()).toBe(0);
      await page.evaluate(() => {
        const probe = (window as any).maturityProbe;
        probe.staleContentMetadata = false;
        probe.driftDigest = false;
      });
      const reloadMetadata = mainReader.getByRole("button", {
        name: "重新读取消息信息",
      });
      await reloadMetadata.focus();
      await page.keyboard.press("Enter");
      await mainReader.getByRole("button", { name: /读取完整消息/ }).waitFor();
      await mainReader.getByRole("button", { name: /读取完整消息/ }).focus();
      await page.keyboard.press("Enter");
      for (
        let index = 0;
        index < 64 && (await mainReader.locator("pre").count()) === 0;
        index++
      ) {
        const next = mainReader.getByRole("button", { name: /继续读取下一段/ });
        await expect
          .poll(
            async () =>
              (await next.count()) + (await mainReader.locator("pre").count()),
            { timeout: 5_000 },
          )
          .toBeGreaterThan(0);
        if ((await next.count()) === 0) break;
        await next.focus();
        await page.keyboard.press("Enter");
      }
      expect(await mainReader.locator("pre").textContent()).toContain(full);
      const reads = await page.evaluate(
        () => (window as any).maturityProbe.readerRequests,
      );
      expect(reads.length).toBeGreaterThan(1);
      expect(reads[0]).toMatchObject({
        projectId: "p1",
        sessionId: "s1",
        messageId: "m69",
        byteOffset: 0,
        expectedSha256: digest,
      });
      await page.getByRole("button", { name: "聊天", exact: true }).click();
      await page.locator(".right-dock").waitFor();
      await page.locator(".dock-chat-messages").waitFor();
      const dockRow = page
        .locator(".dock-chat-message")
        .filter({ hasText: "long content omitted" });
      const dockButton = dockRow.getByRole("button", { name: /读取完整消息/ });
      await dockButton.focus();
      await page.keyboard.press("Enter");
      const dockReader = dockRow.locator(".message-content-reader");
      for (
        let index = 0;
        index < 64 && (await dockReader.locator("pre").count()) === 0;
        index++
      ) {
        const next = dockReader.getByRole("button", { name: /继续读取下一段/ });
        await expect
          .poll(
            async () =>
              (await next.count()) + (await dockReader.locator("pre").count()),
            { timeout: 5_000 },
          )
          .toBeGreaterThan(0);
        if ((await next.count()) === 0) break;
        await next.focus();
        await page.keyboard.press("Enter");
      }
      expect(await dockReader.locator("pre").textContent()).toContain(full);
      await screenshot(page, "partial-content-main-and-dock");
    } finally {
      await page.close();
    }
  });
  it.each([32768, 60000])(
    "keeps the actual error component responsive with %i unmatched openers",
    async (size) => {
      const page = await open(1024, 768, "en-US", "dark");
      try {
        const payload = requestFailure(
          "safe reason " +
            "{".repeat(size) +
            '"apiKey":"SYNTHETIC_UNPROCESSED_TAIL"',
        );
        const inputBytes = new TextEncoder().encode(payload).length;
        expect(inputBytes).toBeLessThanOrEqual(65536);
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"], {
            origin: url,
          });
        await page.evaluate((failure) => {
          const api = window.tsunami as any;
          const original = api.request.bind(api);
          api.request = async (
            method: string,
            params: Record<string, unknown>,
          ) => {
            const result = await original(method, params);
            if (method === "resolveApproval") throw new Error(failure);
            return result;
          };
        }, payload);
        const start = performance.now();
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            (async () => {
              await page
                .getByRole("button", { name: "Allow once", exact: true })
                .click();
              await page.locator(".approval-feedback[role=alert]").waitFor();
              await page.evaluate(
                () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
              );
            })(),
            new Promise<never>((_, reject) => {
              deadline = setTimeout(
                () =>
                  reject(
                    new Error("Diagnostic component heartbeat exceeded 1500ms"),
                  ),
                1500,
              );
            }),
          ]);
        } finally {
          clearTimeout(deadline);
        }
        const heartbeatMs = performance.now() - start;
        const details = page.locator(
          ".approval-feedback details.technical-error-details",
        );
        await details.locator("summary").focus();
        await page.keyboard.press("Enter");
        const displayed = await details.locator("pre").textContent();
        expect(displayed).toContain("diagnostic omitted");
        expect(displayed).not.toContain("SYNTHETIC_UNPROCESSED_TAIL");
        for (const identity of ["REQUEST_TIMEOUT", "unknown", "approval-op"])
          expect(displayed).toContain(identity);
        await details
          .getByRole("button", { name: "Copy details", exact: true })
          .click();
        await expect
          .poll(async () =>
            (
              await page.evaluate(() => navigator.clipboard.readText())
            ).replaceAll("\r\n", "\n"),
          )
          .toBe(displayed!.replaceAll("\r\n", "\n"));
        const copied = await page.evaluate(() =>
          navigator.clipboard.readText(),
        );
        expect(copied).not.toContain("SYNTHETIC_UNPROCESSED_TAIL");
        await page
          .getByRole("button", { name: "Query status", exact: true })
          .first()
          .click();
        expect(
          await page.evaluate(
            () =>
              (window as any).maturityProbe.requests.filter(
                (request: any) => request.method === "resolveApproval",
              ).length,
          ),
        ).toBe(1);
        await fs.writeFile(
          path.join(redactionEvidence, "bounded-malformed-" + size + ".json"),
          JSON.stringify(
            { inputBytes, size, heartbeatMs, displayed, copied },
            null,
            2,
          ),
        );
      } finally {
        await page.close();
      }
    },
  );
  it.each(redactionExamples)(
    "redacts $name in visible details and actual clipboard without replaying approval",
    async ({ name, text }) => {
      const page = await open(1024, 768, "en-US", "dark");
      try {
        await page
          .context()
          .grantPermissions(["clipboard-read", "clipboard-write"], {
            origin: url,
          });
        await page.evaluate((failure) => {
          const api = window.tsunami as any;
          const original = api.request.bind(api);
          api.request = async (
            method: string,
            params: Record<string, unknown>,
          ) => {
            const result = await original(method, params);
            if (method === "resolveApproval") throw new Error(failure);
            return result;
          };
        }, requestFailure(text));
        await page
          .getByRole("button", { name: "Allow once", exact: true })
          .click();
        const alert = page.locator(".approval-feedback[role=alert]");
        expect(await alert.innerText()).toContain("Outcome unknown");
        for (const secret of syntheticSecrets)
          expect(await alert.innerText()).not.toContain(secret);
        const details = alert.locator("details.technical-error-details");
        await details.locator("summary").focus();
        await page.keyboard.press("Enter");
        const displayed = await details.locator("pre").textContent();
        expect(displayed).toContain("[redacted");
        for (const secret of syntheticSecrets)
          expect(displayed).not.toContain(secret);
        for (const identity of [
          "REQUEST_TIMEOUT",
          "unknown",
          "approval-op",
          "safe",
        ])
          expect(displayed).toContain(identity);
        expect(new TextEncoder().encode(displayed!).length).toBeLessThanOrEqual(
          2400,
        );
        await details
          .getByRole("button", { name: "Copy details", exact: true })
          .focus();
        await page.keyboard.press("Enter");
        await expect
          .poll(async () =>
            (
              await page.evaluate(() => navigator.clipboard.readText())
            ).replaceAll("\r\n", "\n"),
          )
          .toBe(displayed!.replaceAll("\r\n", "\n"));
        const copied = await page.evaluate(() =>
          navigator.clipboard.readText(),
        );
        for (const secret of syntheticSecrets)
          expect(copied).not.toContain(secret);
        await fs.writeFile(
          path.join(
            redactionEvidence,
            "sanitized-" + name.replaceAll(" ", "-") + ".json",
          ),
          JSON.stringify(
            {
              name,
              displayed,
              copied,
              bytes: new TextEncoder().encode(copied).length,
            },
            null,
            2,
          ),
        );
        if (name === "quoted nested case variants")
          await screenshot(page, "redacted-actual-clipboard");
        await page
          .getByRole("button", { name: "Query status", exact: true })
          .first()
          .click();
        expect(await page.locator(".approval-center article").count()).toBe(0);
        expect(
          await page.evaluate(
            () =>
              (window as any).maturityProbe.requests.filter(
                (request: any) => request.method === "resolveApproval",
              ).length,
          ),
        ).toBe(1);
      } finally {
        await page.close();
      }
    },
  );
  it("hides protocol text in alert and allows keyboard expansion and copying", async () => {
    const page = await open(1440, 900, "zh-CN", "light");
    try {
      await page.evaluate(() => {
        (window as any).maturityProbe.loseAck = true;
      });
      await page.getByRole("button", { name: "允许一次" }).click();
      const alert = page.locator(".approval-feedback[role=alert]");
      expect(await alert.innerText()).toContain(
        "结果未知，必须先查询，操作不会自动重放。",
      );
      expect(await alert.innerText()).toContain("不会自动重放");
      const visible = await alert.innerText();
      expect(visible).not.toContain("TSUNAMI_REQUEST");
      expect(visible).not.toContain("REQUEST_TIMEOUT");
      expect(visible).not.toContain("operationId");
      const summary = alert.locator("details summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      const technical = alert.locator("details.technical-error-details");
      expect(await technical.locator("pre").innerText()).toContain(
        "REQUEST_TIMEOUT",
      );
      expect(await technical.locator("pre").innerText()).toContain(
        "approval-op",
      );
      expect(await technical.locator("pre").innerText()).not.toContain(
        "fixture-secret",
      );
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: async (value: string) =>
              localStorage.setItem("readability.copied", value),
          },
        });
      });
      await technical.getByRole("button", { name: "复制详情" }).click();
      await expect
        .poll(() =>
          page.evaluate(() => localStorage.getItem("readability.copied")),
        )
        .toContain("REQUEST_TIMEOUT");
      expect(
        await page.getByRole("button", { name: "允许一次" }).isDisabled(),
      ).toBe(true);
      expect(
        await page.getByRole("button", { name: "终止来源任务" }).isEnabled(),
      ).toBe(true);
      await screenshot(page, "approval-unknown-details");
      await page.getByRole("button", { name: "查询状态" }).first().click();
      expect(await page.locator(".approval-center article").count()).toBe(0);
      expect(
        await page.evaluate(
          () =>
            (window as any).maturityProbe.requests.filter(
              (request: any) => request.method === "resolveApproval",
            ).length,
        ),
      ).toBe(1);
    } finally {
      await page.close();
    }
  });
});
