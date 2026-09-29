import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCodexAuthorizationUrl,
  CodexOAuthBridge,
  createCodexPkceState,
  detectEngineOAuthLoader,
  verifyCodexOAuthState,
} from "../src/runtime/oauth-bridge.js";
import { SecretStore } from "../src/runtime/secrets.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("Codex OAuth contract", () => {
  it("generates deterministic state, verifier and S256 challenge", () => {
    const state = createCodexPkceState((size) =>
      Uint8Array.from({ length: size }, (_, index) => index),
    );
    expect(state).toEqual({
      state: "AAECAwQFBgcICQoLDA0ODw",
      verifier: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      challenge: "6oZqdX5MOLq_qBJ8vppAnT4fk6AP8UiP9zX8-Rev_9A",
    });
    expect(verifyCodexOAuthState(state.state, state.state)).toBe(true);
    expect(verifyCodexOAuthState(state.state, `${state.state}x`)).toBe(false);
  });

  it("builds the browser authorization contract without secrets", () => {
    const url = new URL(
      buildCodexAuthorizationUrl({
        state: "state-fixture",
        challenge: "challenge-fixture",
      }),
    );
    expect(url.origin).toBe("https://auth.openai.com");
    expect(url.pathname).toBe("/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe(
      "app_EMoamEEZ73f0CkXaXp7hrann",
    );
    expect(url.searchParams.get("state")).toBe("state-fixture");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-fixture");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:1455/auth/callback",
    );
    expect(url.searchParams.has("access_token")).toBe(false);
    expect(url.searchParams.has("refresh_token")).toBe(false);
  });

  it("reports unavailable when the local tsunami-ai dist is absent", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const events: Array<{ type: string; reason?: string }> = [];
    const bridge = new CodexOAuthBridge({
      secretStore: new SecretStore(root),
      engineRoot: root,
      loaderPath: path.join(root, "missing", "load.js"),
      onEvent: (event) => events.push(event),
    });

    expect(
      detectEngineOAuthLoader(root, path.join(root, "missing", "load.js"))
        .available,
    ).toBe(false);
    await expect(bridge.status()).resolves.toMatchObject({
      available: false,
      authorized: false,
      state: "unavailable",
    });
    const result = await bridge.login({ method: "device_code" });
    expect(result.ok).toBe(false);
    expect(result.status.state).toBe("unavailable");
    expect(events.some((event) => event.type === "unavailable")).toBe(true);
  });

  it.skipIf(Boolean(process.versions.electron))(
    "uses the packaged Engine OAuth loader before a checkout copy",
    async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-oauth-test-"),
      );
      roots.push(root);
      const source = path.join(
        root,
        "engine",
        "packages",
        "ai",
        "dist",
        "auth",
        "oauth",
        "load.js",
      );
      const bundled = path.join(
        root,
        "resources",
        "upstream",
        "tsunami-ai",
        "auth",
        "oauth",
        "load.js",
      );
      await fs.mkdir(path.dirname(source), { recursive: true });
      await fs.mkdir(path.dirname(bundled), { recursive: true });
      await fs.writeFile(source, "");
      await fs.writeFile(bundled, "");
      const runtime = process as NodeJS.Process & { resourcesPath?: string };
      const previous = runtime.resourcesPath;
      runtime.resourcesPath = path.join(root, "resources");
      try {
        expect(detectEngineOAuthLoader(path.join(root, "engine")).loaderPath).toBe(
          bundled,
        );
      } finally {
        if (previous === undefined)
          Reflect.deleteProperty(runtime, "resourcesPath");
        else runtime.resourcesPath = previous;
      }
    },
  );

  it("refreshes an expired credential before handing it to a model run", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() {
      return {
        login: async () => { throw new Error("not used"); },
        refresh: async (credential) => ({ ...credential, access: "fresh-access", refresh: "fresh-refresh", expires: Date.now() + 3600000 })
      };
    }`,
    );
    const secretStore = new SecretStore(root);
    await secretStore.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old-access",
        refresh: "old-refresh",
        expires: Date.now() - 1000,
      }),
    );
    const bridge = new CodexOAuthBridge({ secretStore, loaderPath });

    await expect(bridge.credential()).resolves.toMatchObject({
      access: "fresh-access",
      refresh: "fresh-refresh",
    });
    await expect(secretStore.get("oauth:openai-codex")).resolves.toContain(
      "fresh-refresh",
    );
  });

  it("shares a single refresh for concurrent model runs", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `let busy = false;
       export async function loadOpenAICodexOAuth() {
         return {
           login: async () => { throw new Error("not used"); },
           refresh: async (credential) => {
             if (busy) throw new Error("refresh token reused concurrently");
             busy = true;
             await new Promise(resolve => setTimeout(resolve, 30));
             return { ...credential, access: "fresh", refresh: "rotated", expires: Date.now() + 3600000 };
           }
         };
       }`,
    );
    const secretStore = new SecretStore(root);
    await secretStore.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old",
        refresh: "old",
        expires: Date.now() - 1000,
      }),
    );
    const bridge = new CodexOAuthBridge({ secretStore, loaderPath });
    const credentials = await Promise.all([
      bridge.credential(),
      bridge.credential(),
    ]);
    expect(credentials.map((credential) => credential.refresh)).toEqual([
      "rotated",
      "rotated",
    ]);
  });

  it("keeps browser login pending until the loopback callback completes", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() {
      return {
        login: async (interaction) => {
          const method = await interaction.prompt({ type: "select", options: [{ id: "browser", label: "Browser" }] });
          if (method !== "browser") throw new Error("wrong method");
          const controller = new AbortController();
          const pending = interaction.prompt({ type: "manual_code", message: "code", signal: controller.signal });
          const outcome = await Promise.race([pending.then(() => "settled", () => "settled"), new Promise(resolve => setTimeout(() => resolve("pending"), 20))]);
          if (outcome !== "pending") throw new Error("browser callback wait ended early");
          controller.abort();
          return { type: "oauth", access: "access", refresh: "refresh", expires: Date.now() + 3600000 };
        },
        refresh: async (credential) => credential,
      };
    }`,
    );
    const bridge = new CodexOAuthBridge({
      secretStore: new SecretStore(root),
      loaderPath,
    });
    await expect(bridge.login({ method: "browser" })).resolves.toMatchObject({
      ok: true,
    });
  });

  it.skipIf(Boolean(process.versions.electron))(
    "starts the bundled Engine browser OAuth flow and closes it on cancellation",
    async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-oauth-test-"),
      );
      roots.push(root);
      const controller = new AbortController();
      const urls: string[] = [];
      const bridge = new CodexOAuthBridge({
        secretStore: new SecretStore(root),
        loaderPath: path.resolve("engine/packages/ai/dist/auth/oauth/load.js"),
        onEvent: (event) => {
          if (event.type === "auth_url") {
            urls.push(event.url);
            controller.abort();
          }
        },
      });
      const result = await bridge.login({
        method: "browser",
        signal: controller.signal,
      });
      expect(urls).toHaveLength(1);
      const url = urls[0];
      if (!url) throw new Error("Engine did not provide an authorization URL");
      expect(new URL(url).origin).toBe("https://auth.openai.com");
      expect(result.ok).toBe(false);
    },
  );

  it("does not restore a logged-out credential from a running Engine worker", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const secrets = new SecretStore(root);
    await secrets.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old",
        refresh: "old-refresh",
        expires: Date.now() + 3600000,
      }),
    );
    const bridge = new CodexOAuthBridge({ secretStore: secrets });
    await bridge.logout();
    await bridge.syncCredential(
      {
        type: "oauth",
        access: "new",
        refresh: "new-refresh",
        expires: Date.now() + 3600000,
      },
      "old-refresh",
    );
    await expect(secrets.get("oauth:openai-codex")).resolves.toBeUndefined();
  });
});
