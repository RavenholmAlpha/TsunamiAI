import fs from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import {
  type ElectronApplication,
  _electron as electron,
  type Page,
} from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { RuntimeHost } from "../src/runtime/host.js";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
let root: string;
let host: RuntimeHost;
let app: ElectronApplication;
let page: Page;
let server: http.Server;
let entered = deferred();
let release = deferred();
let calls = 0;
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-real-cancel-"));
  host = new RuntimeHost(path.join(root, "data"));
  await host.start();
  const state = host as unknown as {
    dispatchMethod(
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown>;
  };
  const original = state.dispatchMethod.bind(host);
  vi.spyOn(state, "dispatchMethod").mockImplementation(
    async (method, params) => {
      if (method === "runtimeStats" && params.projectId === "hold") {
        calls++;
        entered.resolve();
        await release.promise;
        return { fixture: true };
      }
      const result = await original(method, params);
      if (method === "createSession" && params.title === "held mutation") {
        calls++;
        entered.resolve();
        await release.promise;
      }
      return result;
    },
  );
  server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(
      "<!doctype html><html><body>Real Electron transport fixture</body></html>",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const out = path.resolve("output/runtime-reliability-repair/desktop-fixture");
  await fs.mkdir(out, { recursive: true });
  await build({
    entryPoints: ["src/desktop/main.ts"],
    outfile: path.join(out, "main.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    banner: {
      js: 'import {createRequire as __fixtureRequire} from "node:module"; const require=__fixtureRequire(import.meta.url);',
    },
  });
  await build({
    entryPoints: ["src/desktop/preload.ts"],
    outfile: path.join(out, "preload.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  await build({
    entryPoints: ["tests/desktop-request-cancellation.fixture.ts"],
    outfile: path.join(out, "bootstrap.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  });
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (value !== undefined && key !== "ELECTRON_RUN_AS_NODE") env[key] = value;
  Object.assign(env, {
    TSUNAMI_CANCELLATION_DATA: host.dataDir,
    TSUNAMI_CANCELLATION_MAIN: path.join(out, "main.mjs"),
    VITE_DEV_SERVER_URL: "http://127.0.0.1:" + address.port,
  });
  app = await electron.launch({
    executablePath: createRequire(import.meta.url)("electron") as string,
    args: [path.join(out, "bootstrap.cjs")],
    env,
    timeout: 30000,
  });
  page = await app.firstWindow();
  await page.waitForFunction(
    () => typeof window.tsunami?.request === "function",
  );
}, 45000);
afterAll(async () => {
  release.resolve();
  await app?.close();
  await host?.stop();
  vi.restoreAllMocks();
  server?.closeAllConnections();
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
  if (root) await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});
it("keeps AbortSignal in the page and rejects pre-send and in-flight cancellation across actual bridge", async () => {
  const before = calls;
  const early = await page.evaluate(async () => {
    const c = new AbortController();
    c.abort();
    try {
      await window.tsunami.request(
        "runtimeStats",
        { projectId: "hold" },
        { signal: c.signal },
      );
      return "bad";
    } catch (error) {
      return String(error);
    }
  });
  expect(early).toContain("REQUEST_CANCELLED");
  expect(calls).toBe(before);
  entered = deferred();
  release = deferred();
  await page.evaluate(() => {
    const w = window as unknown as {
      controller: AbortController;
      pending: Promise<string>;
    };
    w.controller = new AbortController();
    w.pending = window.tsunami
      .request(
        "runtimeStats",
        { projectId: "hold" },
        { signal: w.controller.signal, requestId: "during" },
      )
      .then(() => "resolved", String);
  });
  await entered.promise;
  const result = await page.evaluate(async () => {
    const w = window as unknown as {
      controller: AbortController;
      pending: Promise<string>;
      tsunamiTransport: { cancelRequest(id: string): void };
    };
    w.controller.abort();
    window.tsunami.cancelRequest!("during");
    return {
      outcome: await w.pending,
      healthy: await window.tsunami.request("hostStatus"),
      signalPrototype: typeof w.controller.signal.addEventListener,
    };
  });
  expect(result.outcome).toContain("REQUEST_CANCELLED");
  expect(result.signalPrototype).toBe("function");
  expect(result.healthy).toMatchObject({ status: "ready" });
  release.resolve();
});
it("records an early cancel tombstone, ignores late/duplicate cancels and does not replay unknown mutation", async () => {
  const result = await page.evaluate(async () => {
    const transport = (
      window as unknown as { tsunamiTransport: typeof window.tsunami }
    ).tsunamiTransport;
    transport.cancelRequest!("early-wire");
    const outcome = await transport
      .request(
        "runtimeStats",
        { projectId: "hold" },
        { requestId: "early-wire" },
      )
      .then(() => "bad", String);
    return outcome;
  });
  expect(result).toContain("REQUEST_CANCELLED");
  const project = host.store.createProject({ rootPath: root });
  entered = deferred();
  release = deferred();
  const previous = calls;
  await page.evaluate((projectId) => {
    const w = window as unknown as {
      controller: AbortController;
      pending: Promise<string>;
    };
    w.controller = new AbortController();
    w.pending = window.tsunami
      .request(
        "createSession",
        { projectId, title: "held mutation" },
        {
          signal: w.controller.signal,
          operationId: "one-mutation",
          requestId: "mutation-wire",
        },
      )
      .then(() => "resolved", String);
  }, project.id);
  await entered.promise;
  const unknown = await page.evaluate(async () => {
    const w = window as unknown as {
      controller: AbortController;
      pending: Promise<string>;
    };
    w.controller.abort();
    return w.pending;
  });
  expect(unknown).toContain("REQUEST_CANCELLED");
  expect(unknown).toContain("unknown");
  release.resolve();
  await expect
    .poll(() => host.store.getOperation("one-mutation")?.outcome)
    .toBe("succeeded");
  expect(calls).toBe(previous + 1);
  await page.evaluate(() => {
    window.tsunami.cancelRequest!("mutation-wire");
    window.tsunami.cancelRequest!("mutation-wire");
  });
  await expect(
    page.evaluate(() => window.tsunami.request("hostStatus")),
  ).resolves.toMatchObject({ status: "ready" });
});
it("releases cancelled client slots while retaining backend operation ownership and health capacity", async () => {
  entered = deferred();
  release = deferred();
  const before = calls;
  await page.evaluate(() => {
    const w = window as unknown as {
      controllers: AbortController[];
      pendingAll: Promise<string[]>;
    };
    w.controllers = Array.from({ length: 32 }, () => new AbortController());
    w.pendingAll = Promise.all(
      w.controllers.map((controller) =>
        window.tsunami
          .request(
            "runtimeStats",
            { projectId: "hold" },
            { signal: controller.signal },
          )
          .then(() => "resolved", String),
      ),
    );
  });
  await expect.poll(() => calls).toBe(before + 32);
  const outcomes = await page.evaluate(async () => {
    const w = window as unknown as {
      controllers: AbortController[];
      pendingAll: Promise<string[]>;
    };
    w.controllers.forEach((controller) => controller.abort());
    return w.pendingAll;
  });
  expect(outcomes).toHaveLength(32);
  expect(
    outcomes.every((outcome) => outcome.includes("REQUEST_CANCELLED")),
  ).toBe(true);
  await expect(
    page.evaluate(() => window.tsunami.request("hostStatus")),
  ).resolves.toMatchObject({ status: "ready" });
  release.resolve();
  await expect
    .poll(
      () => (host as unknown as { ownedTasks: Set<unknown> }).ownedTasks.size,
    )
    .toBe(0);
  await expect(
    page.evaluate(() =>
      window.tsunami.request("getOperation", { operationId: "no-replay" }),
    ),
  ).resolves.toMatchObject({ outcome: "not_started" });
});
it("aborts outstanding waits on reload and keeps health capacity after cancellation", async () => {
  entered = deferred();
  release = deferred();
  await page.evaluate(() => {
    void window.tsunami
      .request(
        "runtimeStats",
        { projectId: "hold" },
        { requestId: "reload-wire" },
      )
      .catch(() => undefined);
  });
  await entered.promise;
  await page.reload();
  await page.waitForFunction(
    () => typeof window.tsunami?.request === "function",
  );
  await expect(
    page.evaluate(() => window.tsunami.request("hostStatus")),
  ).resolves.toMatchObject({ status: "ready" });
  release.resolve();
  for (let i = 0; i < 40; i++) {
    release = deferred();
    const outcome = await page.evaluate(async (id) => {
      const c = new AbortController();
      const p = window.tsunami
        .request(
          "runtimeStats",
          { projectId: "hold" },
          { signal: c.signal, requestId: "bounded-" + id },
        )
        .then(() => "resolved", String);
      c.abort();
      return p;
    }, i);
    release.resolve();
    expect(outcome).toContain("REQUEST_CANCELLED");
  }
  await expect(
    page.evaluate(() => window.tsunami.request("hostStatus")),
  ).resolves.toMatchObject({ status: "ready" });
});
