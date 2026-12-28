import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const qaEvidenceRun = path.resolve(
  "output/branch-responsiveness-independent",
  new Date().toISOString().replace(/[:.]/g, "-") +
    "-" +
    process.pid +
    "-" +
    crypto.randomUUID(),
);
async function prepareIndependentEvidence() {
  await fs.mkdir(path.dirname(qaEvidenceRun), { recursive: true });
  await fs.mkdir(qaEvidenceRun, { recursive: false });
}
function independentEvidencePath(name: string) {
  const target = path.resolve(qaEvidenceRun, name);
  const relative = path.relative(qaEvidenceRun, target);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Independent evidence path escape");
  return target;
}

let host: RuntimeHost;
let app: ElectronApplication;
let page: Page;
let root: string;
beforeAll(async () => {
  root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-independent-desktop-"),
  );
  host = new RuntimeHost(root);
  await host.start();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TSUNAMI_INDEPENDENT_DATA: root,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.TSUNAMI_ALLOW_INSECURE_SECRETS;
  delete env.VITE_DEV_SERVER_URL;
  app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as string,
    args: [
      path.resolve("tests/independent-maturity-desktop.fixture.cjs"),
      "--user-data-dir=" + root,
    ],
    env: Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
    timeout: 30000,
  });
  page = await app.firstWindow();
  await page.waitForFunction(
    () => typeof window.tsunami?.request === "function",
  );
  await page.evaluate(() => window.tsunami.request("hostStatus"));
  await prepareIndependentEvidence();
}, 45000);
afterAll(async () => {
  vi.restoreAllMocks();
  await app?.close();
  await host?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 10 });
});
it("recovers actual SQLite approvals through main preload HostClient after renderer reload and denies correct source", async () => {
  await fs.mkdir(path.join(root, "a"));
  await fs.mkdir(path.join(root, "b"));
  const a = host.store.createProject({
    rootPath: path.join(root, "a"),
    name: "Independent A",
    permissionMode: "ask",
  });
  const b = host.store.createProject({
    rootPath: path.join(root, "b"),
    name: "Independent B",
    permissionMode: "ask",
  });
  expect(a.rootPath).not.toBe(b.rootPath);
  const session = host.store.createSession(b.id, "source B");
  const run = host.store.createRun(session.id);
  const privateHost = host as unknown as {
    requestApproval(input: Record<string, unknown>): Promise<boolean>;
  };
  const waiting = privateHost.requestApproval({
    sessionId: session.id,
    runId: run.id,
    tool: "shell",
    args: { command: "synthetic approval only" },
    risk: "command",
  });
  await page.reload();
  await page.locator(".approval-center article").waitFor({ timeout: 15000 });
  const snapshot = (await page.evaluate(() =>
    window.tsunami.request("snapshot"),
  )) as AppSnapshot;
  const approval = snapshot.pendingApprovals![0]!;
  expect(approval.projectId).toBe(b.id);
  expect(await page.locator(".approval-center").innerText()).toContain(
    "Independent B",
  );
  await page.screenshot({
    path: independentEvidencePath("desktop-approval-recovered.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: /拒绝此操作|Deny operation/, exact: true })
    .click();
  expect(await waiting).toBe(false);
  await expect
    .poll(() => host.store.getApproval(approval.id)?.status)
    .toBe("denied");
}, 25000);
it("reconciles a committed mutation whose real main/preload response times out without repeating effect", async () => {
  const state = host as unknown as {
    dispatchMethod(
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const original = state.dispatchMethod.bind(host);
  let commits = 0;
  const spy = vi
    .spyOn(state, "dispatchMethod")
    .mockImplementation(async (method, params) => {
      const result = await original(method, params);
      if (
        method === "createSession" &&
        params.title === "lost acknowledgement"
      ) {
        commits++;
        await new Promise((r) => setTimeout(r, 250));
      }
      return result;
    });
  try {
    const project = host.store.listProjects()[0]!;
    const result = await page.evaluate(async (projectId) => {
      let error = "";
      try {
        await window.tsunami.request(
          "createSession",
          { projectId, title: "lost acknowledgement" },
          { timeoutMs: 40, operationId: "desktop-unknown" },
        );
      } catch (e) {
        error = String(e);
      }
      await new Promise((r) => setTimeout(r, 350));
      return {
        error,
        operation: await window.tsunami.request("getOperation", {
          operationId: "desktop-unknown",
        }),
      };
    }, project.id);
    expect(result.error).toContain("unknown");
    expect(result.operation).toMatchObject({ outcome: "succeeded" });
    expect(commits).toBe(1);
    await fs.writeFile(
      independentEvidencePath("desktop-unknown.json"),
      JSON.stringify(result, null, 2),
    );
  } finally {
    spy.mockRestore();
  }
}, 10000);
it("reads a real oversized UTF-8 message in main and Dock without copying the marker", async () => {
  const session = host.store
    .listSessions()
    .find((s) => s.title === "source B")!;
  for (const run of host.store.listActiveRuns())
    host.store.updateRun(run.id, "cancelled");
  const full = "T21-BEGIN-" + "汉😀".repeat(85000) + "-T21-END";
  const message = host.store.addMessage(session.id, "user", full);
  page.setDefaultTimeout(5000);
  await page.evaluate((id) => {
    window.location.hash = "session=" + id + "&standalone=1";
  }, session.id);
  await page.reload();
  const row = page.locator('[data-message-id="' + message.id + '"]');
  await row.waitFor();
  const reader = row.locator(".message-content-reader");
  await reader
    .getByRole("button", { name: /读取完整消息|Read full message/ })
    .waitFor();
  expect(
    await row
      .getByRole("button", { name: /复制消息|Copy message/, exact: true })
      .isDisabled(),
  ).toBe(true);
  expect(
    await row
      .getByRole("button", {
        name: /编辑为新分支|Edit in new branch/,
        exact: true,
      })
      .isDisabled(),
  ).toBe(true);
  const metadata = host.store
    .listSessionMessages(session.projectId, session.id)
    .items.find((item) => item.id === message.id)!.content!;
  const wire = await page.evaluate(
    async (params) => {
      const value = (await window.tsunami.request(
        "readMessageContent",
        params,
      )) as {
        text: string;
        byteOffset: number;
        nextByteOffset: number;
        utf8Bytes: number;
        complete: boolean;
        sha256: string;
      };
      return {
        ...value,
        text: undefined,
        textBytes: new TextEncoder().encode(value.text).length,
      };
    },
    {
      projectId: session.projectId,
      sessionId: session.id,
      messageId: message.id,
      byteOffset: 0,
      byteLimit: 65536,
      expectedSha256: metadata.sha256,
    },
  );
  const apiRecovery = await page.evaluate(
    async (input) => {
      let offset = 0;
      let assembled = "";
      const chunks = [];
      for (let index = 0; index < 20; index++) {
        const chunk = (await window.tsunami.request("readMessageContent", {
          projectId: input.projectId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          byteOffset: offset,
          byteLimit: 65536,
          expectedSha256: input.sha,
        })) as {
          text: string;
          byteOffset: number;
          nextByteOffset: number;
          utf8Bytes: number;
          complete: boolean;
          sha256: string;
        };
        chunks.push({
          byteOffset: chunk.byteOffset,
          nextByteOffset: chunk.nextByteOffset,
          utf8Bytes: chunk.utf8Bytes,
          textBytes: new TextEncoder().encode(chunk.text).length,
          complete: chunk.complete,
          sha256: chunk.sha256,
        });
        assembled += chunk.text;
        offset = chunk.nextByteOffset;
        if (chunk.complete) break;
      }
      const digest = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(assembled),
          ),
        ),
        (value) => value.toString(16).padStart(2, "0"),
      ).join("");
      return {
        chunks,
        assembledBytes: new TextEncoder().encode(assembled).length,
        sha256: digest,
        exactText: assembled === input.full,
      };
    },
    {
      projectId: session.projectId,
      sessionId: session.id,
      messageId: message.id,
      sha: metadata.sha256,
      full,
    },
  );
  expect(apiRecovery.exactText).toBe(true);
  expect(apiRecovery.sha256).toBe(metadata.sha256);
  expect(apiRecovery.chunks.length).toBeGreaterThan(1);
  expect(
    apiRecovery.chunks.every(
      (chunk) =>
        chunk.utf8Bytes === metadata.utf8Bytes &&
        chunk.textBytes === chunk.nextByteOffset - chunk.byteOffset,
    ),
  ).toBe(true);
  const drain = async (selector: string) => {
    const target = page.locator(selector);
    await target
      .getByRole("button", { name: /读取完整消息|Read full message/ })
      .click();
    for (let i = 0; i < 16; i++) {
      await expect
        .poll(
          async () =>
            (await target.locator(":scope > pre").count()) +
            (await target.locator("[role=alert]").count()) +
            (await target
              .getByRole("button", {
                name: /继续读取下一段|Continue reading next segment/,
              })
              .count()),
        )
        .toBeGreaterThan(0);
      if (await target.locator("[role=alert]").count())
        return {
          complete: false,
          text: (await target.innerText()).slice(0, 1500),
        };
      if (await target.locator(":scope > pre").count()) {
        const text = await target.locator(":scope > pre").textContent();
        return {
          complete: text === full,
          bytes: Buffer.byteLength(text ?? ""),
          markerAbsent: !text?.includes("long content omitted"),
          shaVisible: (await target.innerText()).includes("SHA-256"),
        };
      }
      await target
        .getByRole("button", {
          name: /继续读取下一段|Continue reading next segment/,
        })
        .click();
    }
    return {
      complete: false,
      text: "No complete content after 16 user-initiated segments",
    };
  };
  const main = await drain(
    '[data-message-id="' + message.id + '"] .message-content-reader',
  );
  if (main.complete) {
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            (window as any).independentCopied = text;
          },
        },
      });
    });
    await row
      .getByRole("button", { name: /复制消息|Copy message/, exact: true })
      .click();
    expect(await page.evaluate(() => (window as any).independentCopied)).toBe(
      full,
    );
    expect(
      await row
        .getByRole("button", {
          name: /编辑为新分支|Edit in new branch/,
          exact: true,
        })
        .isDisabled(),
    ).toBe(false);
  }
  await page.getByRole("button", { name: /^(聊天|Chat)$/ }).click();
  await page.locator(".dock-chat-messages").waitFor();
  const dock = await drain(".dock-chat-message .message-content-reader");
  await fs.writeFile(
    independentEvidencePath("desktop-long-before-branch.json"),
    JSON.stringify(
      {
        messageId: message.id,
        metadata,
        wire,
        apiRecovery,
        main,
        dock,
        mainCopyExact: true,
      },
      null,
      2,
    ),
  );
  await page.screenshot({
    path: independentEvidencePath("desktop-long-before-branch.png"),
    fullPage: true,
  });
  const sessionsBeforeBranch = host.store.listSessions().length;
  const branchStart = performance.now();
  const events: unknown[] = [];
  page.on("console", (message) => {
    if (message.text().startsWith("__T24_BRANCH_DISPATCH"))
      events.push({
        type: "dom-click",
        text: message.text(),
        nodeAt: performance.now(),
      });
  });
  page.on("pageerror", (error) =>
    events.push({
      type: "pageerror",
      message: error.message,
      nodeAt: performance.now(),
    }),
  );
  await page.evaluate(() =>
    document.addEventListener(
      "click",
      (event) => {
        const target = (event.target as Element)?.closest("button");
        if (/编辑为新分支|Edit in new branch/.test(target?.textContent ?? ""))
          console.log("__T24_BRANCH_DISPATCH", performance.now());
      },
      { capture: true },
    ),
  );
  const state = host as unknown as {
    dispatchMethod(
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const dispatchOriginal = state.dispatchMethod.bind(host);
  const backend: unknown[] = [];
  const dispatchSpy = vi
    .spyOn(state, "dispatchMethod")
    .mockImplementation(async (method, params) => {
      if (method !== "forkSession") return dispatchOriginal(method, params);
      backend.push({
        stage: "admitted",
        method,
        params,
        at: performance.now(),
      });
      const result = await dispatchOriginal(method, params);
      backend.push({ stage: "settled", method, result, at: performance.now() });
      return result;
    });
  let branchClickError = "";
  await row
    .getByRole("button", {
      name: /编辑为新分支|Edit in new branch/,
      exact: true,
    })
    .click({ timeout: 2500 })
    .catch((error) => {
      branchClickError = String(error);
    });
  const bounded = async <T>(promise: Promise<T>) =>
    Promise.race([
      promise.then(
        (value) => ({ responsive: true, value }),
        (error) => ({ responsive: false, error: String(error) }),
      ),
      new Promise<{ responsive: boolean; timeoutMs: number }>((resolve) =>
        setTimeout(() => resolve({ responsive: false, timeoutMs: 1500 }), 1500),
      ),
    ]);
  const rendererHeartbeat = await bounded(
    page.evaluate(() => ({
      now: Date.now(),
      url: location.href,
      body: document.body.innerText.slice(0, 800),
      textareas: Array.from(document.querySelectorAll("textarea")).map(
        (element) => ({
          className: element.className,
          chars: element.value.length,
        }),
      ),
    })),
  );
  const mainHeartbeat = await bounded(
    app.evaluate(({ app }) => ({
      pid: process.pid,
      metrics: app.getAppMetrics().map((metric) => ({
        type: metric.type,
        pid: metric.pid,
        cpu: metric.cpu,
      })),
    })),
  );
  const { HostClient } = await import("../src/desktop/host-client.js");
  const external = new HostClient(root);
  let externalHealth: unknown;
  try {
    externalHealth = await external.request(
      "hostStatus",
      {},
      { timeoutMs: 1000 },
    );
  } catch (error) {
    externalHealth = String(error);
  } finally {
    external.close();
  }
  let draft = await bounded(
    page
      .locator(".conversation-column .composer textarea")
      .first()
      .inputValue({ timeout: 1000 }),
  );
  const draftDeadline = performance.now() + 8_000;
  while (
    !("value" in draft && draft.value === full) &&
    performance.now() < draftDeadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    draft = await bounded(
      page
        .locator(".conversation-column .composer textarea")
        .first()
        .inputValue({ timeout: 1000 }),
    );
  }
  const branchComposerExact = "value" in draft && draft.value === full;
  await fs.writeFile(
    independentEvidencePath("desktop-branch-responsiveness.json"),
    JSON.stringify(
      {
        branchClickError,
        branchComposerExact,
        elapsedMs: performance.now() - branchStart,
        rendererHeartbeat,
        mainHeartbeat,
        externalHealth,
        events,
        backend,
        sessionsBeforeBranch,
        sessionsAfterBranch: host.store.listSessions().length,
        hostStoreOpen: host.store.db.open,
        messageBytes: Buffer.byteLength(full),
      },
      null,
      2,
    ),
  );
  dispatchSpy.mockRestore();
  expect(
    branchClickError,
    "actual full-content branch action must remain responsive",
  ).toBe("");
  expect(
    branchComposerExact,
    "forked composer must contain the verified complete source without marker",
  ).toBe(true);
  expect(host.store.listSessions().length).toBe(sessionsBeforeBranch + 1);
  await fs.writeFile(
    independentEvidencePath("desktop-long-message-round2.json"),
    JSON.stringify(
      {
        messageId: message.id,
        utf8Bytes: Buffer.byteLength(full),
        metadata,
        wire,
        apiRecovery,
        main,
        dock,
        markerBlockedBeforeComplete: true,
        branchComposerExact: true,
        branchCreatedOnce:
          host.store.listSessions().length === sessionsBeforeBranch + 1,
      },
      null,
      2,
    ),
  );
  await page.screenshot({
    path: independentEvidencePath("desktop-long-message-round2.png"),
    fullPage: true,
  });
  expect(
    main.complete,
    "real main full message must finish byte/SHA validation",
  ).toBe(true);
  expect(
    dock.complete,
    "real Dock full message must finish byte/SHA validation",
  ).toBe(true);
}, 25000);
it("cancels an actual preload request with AbortSignal while unrelated desktop queries remain usable", async () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  let entered = deferred();
  let release = deferred();
  let received = 0;
  let completed = 0;
  const state = host as unknown as {
    dispatchMethod(
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const original = state.dispatchMethod.bind(host);
  const spy = vi
    .spyOn(state, "dispatchMethod")
    .mockImplementation(async (method, params) => {
      if (
        method === "runtimeStats" &&
        params.projectId === "independent-held"
      ) {
        received++;
        entered.resolve();
        await release.promise;
        completed++;
        return { independentHeld: true };
      }
      const value = await original(method, params);
      if (
        method === "createSession" &&
        params.title === "cancelled admitted mutation"
      ) {
        received++;
        entered.resolve();
        await release.promise;
        completed++;
      }
      return value;
    });
  try {
    const pre = await page.evaluate(async () => {
      const controller = new AbortController();
      controller.abort();
      return window.tsunami
        .request(
          "runtimeStats",
          { projectId: "independent-held" },
          { signal: controller.signal },
        )
        .then(
          () => "unexpected success",
          (error) => String(error),
        );
    });
    expect(pre).toContain("REQUEST_CANCELLED");
    expect(pre).toContain("not_started");
    expect(received).toBe(0);
    await page.evaluate(() => {
      const controller = new AbortController();
      const probe = {
        controller,
        settlements: 0,
        result: "",
        promise: undefined as Promise<string> | undefined,
      };
      (window as any).independentCancel = probe;
      probe.promise = window.tsunami
        .request(
          "runtimeStats",
          { projectId: "independent-held" },
          { signal: controller.signal },
        )
        .then(
          () => {
            probe.settlements++;
            return (probe.result = "unexpected success");
          },
          (error) => {
            probe.settlements++;
            return (probe.result = String(error));
          },
        );
    });
    await entered.promise;
    const cancelled = await page.evaluate(async () => {
      const p = (window as any).independentCancel;
      p.controller.abort();
      return await p.promise;
    });
    expect(cancelled).toContain("REQUEST_CANCELLED");
    expect(completed).toBe(0);
    expect(received).toBe(1);
    const health = await page.evaluate(async () =>
      Promise.all(
        Array.from({ length: 10 }, () => window.tsunami.request("hostStatus")),
      ),
    );
    expect(health).toHaveLength(10);
    release.resolve();
    await expect.poll(() => completed).toBe(1);
    const later = await page.evaluate(async () => ({
      value: await window.tsunami.request("runtimeStats"),
      settlements: (window as any).independentCancel.settlements,
    }));
    expect(later.settlements).toBe(1);
    expect(later.value).not.toHaveProperty("independentHeld");
    entered = deferred();
    release = deferred();
    const project = host.store.listProjects()[0]!;
    await page.evaluate((projectId) => {
      const controller = new AbortController();
      const probe = {
        controller,
        promise: undefined as Promise<string> | undefined,
      };
      (window as any).independentMutation = probe;
      probe.promise = window.tsunami
        .request(
          "createSession",
          { projectId, title: "cancelled admitted mutation" },
          { signal: controller.signal, operationId: "t21-admitted-mutation" },
        )
        .then(
          () => "unexpected success",
          (error) => String(error),
        );
    }, project.id);
    await entered.promise;
    const mutation = await page.evaluate(async () => {
      const p = (window as any).independentMutation;
      p.controller.abort();
      return await p.promise;
    });
    expect(mutation).toContain("REQUEST_CANCELLED");
    expect(mutation).toContain("unknown");
    expect(mutation).toContain("t21-admitted-mutation");
    release.resolve();
    await expect.poll(() => completed).toBe(2);
    const operation = (await page.evaluate(() =>
      window.tsunami.request("getOperation", {
        operationId: "t21-admitted-mutation",
      }),
    )) as { outcome: string; result: { id: string } };
    expect(operation.outcome).toBe("succeeded");
    expect(
      host.store
        .listSessions()
        .filter((s) => s.title === "cancelled admitted mutation"),
    ).toHaveLength(1);
    await fs.writeFile(
      independentEvidencePath("desktop-cancel-round2.json"),
      JSON.stringify(
        {
          pre,
          cancelled,
          received,
          completed,
          healthCount: health.length,
          later,
          mutation,
          operation,
        },
        null,
        2,
      ),
    );
  } finally {
    release.resolve();
    spy.mockRestore();
  }
}, 15000);
it("captures actual desktop viewport/DPR without pretending system DPI has been changed", async () => {
  const dimensions = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    devicePixelRatio,
    platform: navigator.platform,
  }));
  const displays = await app.evaluate(({ screen }) =>
    screen.getAllDisplays().map((d) => ({
      size: d.size,
      workAreaSize: d.workAreaSize,
      scaleFactor: d.scaleFactor,
    })),
  );
  await page.screenshot({
    path: independentEvidencePath("desktop-current-dpi.png"),
    fullPage: true,
  });
  await fs.writeFile(
    independentEvidencePath("desktop-dpi.json"),
    JSON.stringify({ dimensions, displays, osScalingChanged: false }, null, 2),
  );
  expect(dimensions.width).toBeGreaterThan(0);
});
