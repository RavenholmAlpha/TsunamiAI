import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCodexAuthorizationUrl,
  CodexOAuthBridge,
  createCodexPkceState,
  detectEngineOAuthLoader,
  type EngineOAuthAuth,
  MAX_PENDING_CREDENTIAL_SYNCS,
  verifyCodexOAuthState,
} from "../src/runtime/oauth-bridge.js";
import { SecretStore } from "../src/runtime/secrets.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("Codex OAuth contract", () => {
  it("rejects empty or malformed callback state before comparing bytes", () => {
    expect(verifyCodexOAuthState("", "")).toBe(false);
    expect(verifyCodexOAuthState("valid_state-1", "valid_state-1")).toBe(true);
    expect(verifyCodexOAuthState("valid_state-1", "valid_state-2")).toBe(false);
    expect(verifyCodexOAuthState(" ", " ")).toBe(false);
    expect(verifyCodexOAuthState("state=", "state=")).toBe(false);
    expect(Buffer.from("\ud800")).toEqual(Buffer.from("\udc00"));
    expect(verifyCodexOAuthState("\ud800", "\udc00")).toBe(false);
  });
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
        expect(
          detectEngineOAuthLoader(path.join(root, "engine")).loaderPath,
        ).toBe(bundled);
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

  it("does not save credentials returned after login cancellation", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-cancel-late-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() {
      return { login: async ({ notify }) => {
        notify({ type: "auth_url", url: "https://example.invalid/fixture" });
        return { type: "oauth", access: "late-access", refresh: "late-refresh", expires: Date.now() + 3600000 };
      }, refresh: async credential => credential };
    }`,
    );
    const secretStore = new SecretStore(root);
    const events: string[] = [];
    const controller = new AbortController();
    const bridge = new CodexOAuthBridge({
      secretStore,
      loaderPath,
      onEvent: (event) => {
        events.push(event.type);
        if (event.type === "auth_url") controller.abort();
      },
    });
    const result = await bridge.login({
      method: "browser",
      signal: controller.signal,
    });
    expect(result.ok).toBe(false);
    expect(events).toContain("auth_url");
    expect(events).not.toContain("login_succeeded");
    await expect(
      secretStore.get("oauth:openai-codex"),
    ).resolves.toBeUndefined();
  });

  it("preserves authorization when a cancelled refresh returns late credentials", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-refresh-cancel-"),
    );
    roots.push(root);
    const marker = path.join(root, "refresh-started");
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `import fs from 'node:fs/promises';
      export async function loadOpenAICodexOAuth() { return {
        login: async () => { throw new Error('unused'); },
        refresh: async (credential, signal) => {
          const cancelled = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          await fs.writeFile(${JSON.stringify(marker)}, 'ready');
          await cancelled;
          return { ...credential, access: 'late-access', refresh: 'late-refresh' };
        }
      }; }`,
    );
    const secretStore = new SecretStore(root);
    const saved = JSON.stringify({
      type: "oauth",
      access: "original-access",
      refresh: "original-refresh",
      expires: Date.now() + 3600000,
    });
    await secretStore.set("oauth:openai-codex", saved);
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      loaderPath,
      onEvent: (event) => events.push(event.type),
    });
    const controller = new AbortController();
    const refreshing = bridge.refresh(controller.signal);
    try {
      await vi.waitFor(async () =>
        expect(await fs.readFile(marker, "utf8")).toBe("ready"),
      );
    } finally {
      controller.abort();
    }
    const result = await refreshing;
    expect(result.ok).toBe(false);
    expect(result.status.authorized).toBe(true);
    expect(await secretStore.get("oauth:openai-codex")).toBe(saved);
    expect((await bridge.status()).state).toBe("authorized");
    expect(events).not.toContain("refreshed");
    expect(events).not.toContain("unauthorized");
  });

  it.each(["sync", "async"] as const)(
    "isolates %s OAuth observers without leaking the login slot",
    async (mode) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-oauth-observer-"),
      );
      roots.push(root);
      const loaderPath = path.join(root, "oauth-loader.mjs");
      await fs.writeFile(
        loaderPath,
        `export async function loadOpenAICodexOAuth() { return {
      login: async () => ({ type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: Date.now() + 3600000 }),
      refresh: async credential => credential
    }; }`,
      );
      const secretStore = new SecretStore(root);
      let observed = 0;
      const bridge = new CodexOAuthBridge({
        secretStore,
        loaderPath,
        onEvent: () => {
          observed++;
          if (mode === "sync") throw new Error("observer failure");
          return Promise.reject(new Error("async observer failure"));
        },
      });
      await expect(bridge.login()).resolves.toMatchObject({ ok: true });
      expect(bridge.cancelLogin().cancelled).toBe(false);
      await expect(bridge.login()).resolves.toMatchObject({ ok: true });
      expect(bridge.cancelLogin().cancelled).toBe(false);
      expect(observed).toBeGreaterThanOrEqual(4);
      await bridge.logout();
      await expect(
        secretStore.get("oauth:openai-codex"),
      ).resolves.toBeUndefined();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  );

  it("cancels an in-flight login on logout without restoring late credentials", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-logout-login-race-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() { return {
      login: async ({ signal, notify }) => {
        const cancelled = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        notify({ type: 'auth_url', url: 'https://example.invalid/fixture' });
        await cancelled;
        return { type: 'oauth', access: 'late-access', refresh: 'late-refresh', expires: Date.now() + 3600000 };
      }, refresh: async credential => credential
    }; }`,
    );
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const events: string[] = [];
    const secretStore = new SecretStore(root);
    const bridge = new CodexOAuthBridge({
      secretStore,
      loaderPath,
      onEvent: (event) => {
        events.push(event.type);
        if (event.type === "auth_url") started();
      },
    });
    const loggingIn = bridge.login({ method: "browser" });
    try {
      await ready;
      expect((await bridge.logout()).ok).toBe(true);
      expect((await loggingIn).ok).toBe(false);
      expect(bridge.cancelLogin().cancelled).toBe(false);
      expect(events).not.toContain("login_succeeded");
      expect(events).toContain("logout");
      await expect(
        secretStore.get("oauth:openai-codex"),
      ).resolves.toBeUndefined();
    } finally {
      bridge.cancelLogin();
      await loggingIn;
    }
  });

  it("orders logout after an already-started login credential write", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-logout-write-order-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() { return {
      login: async () => ({ type: 'oauth', access: 'fixture', refresh: 'fixture-refresh', expires: Date.now() + 3600000 }),
      refresh: async credential => credential
    }; }`,
    );
    const secretStore = new SecretStore(root);
    const original = secretStore.set.bind(secretStore);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const set = vi
      .spyOn(secretStore, "set")
      .mockImplementationOnce(async (ref, value) => {
        started();
        await gate;
        return original(ref, value);
      });
    const remove = vi.spyOn(secretStore, "delete");
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      loaderPath,
      onEvent: (event) => events.push(event.type),
    });
    const loggingIn = bridge.login();
    let loggingOut: ReturnType<typeof bridge.logout> | undefined;
    try {
      await ready;
      loggingOut = bridge.logout();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(remove).not.toHaveBeenCalled();
      release();
      expect((await loggingIn).ok).toBe(false);
      expect((await loggingOut).ok).toBe(true);
      expect(events).not.toContain("login_succeeded");
      expect(remove).toHaveBeenCalledTimes(1);
      await expect(
        secretStore.get("oauth:openai-codex"),
      ).resolves.toBeUndefined();
    } finally {
      release();
      await loggingIn;
      await loggingOut;
      set.mockRestore();
      remove.mockRestore();
    }
  });

  it("waits for an in-flight refresh write before logout deletes credentials", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-refresh-logout-write-"),
    );
    roots.push(root);
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `export async function loadOpenAICodexOAuth() { return {
      login: async () => { throw new Error('unused'); },
      refresh: async credential => ({ ...credential, access: 'rotated-access', refresh: 'rotated-refresh' })
    }; }`,
    );
    const secretStore = new SecretStore(root);
    await secretStore.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old-access",
        refresh: "old-refresh",
        expires: Date.now() + 3600000,
      }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = secretStore.set.bind(secretStore);
    const set = vi
      .spyOn(secretStore, "set")
      .mockImplementationOnce(async (ref, value) => {
        started();
        await gate;
        return original(ref, value);
      });
    const remove = vi.spyOn(secretStore, "delete");
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      loaderPath,
      onEvent: (event) => events.push(event.type),
    });
    const refreshing = bridge.refresh();
    let loggingOut: ReturnType<typeof bridge.logout> | undefined;
    try {
      await ready;
      loggingOut = bridge.logout();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(remove).not.toHaveBeenCalled();
      release();
      expect((await refreshing).ok).toBe(false);
      expect((await loggingOut).ok).toBe(true);
      expect(events).not.toContain("refreshed");
      await expect(
        secretStore.get("oauth:openai-codex"),
      ).resolves.toBeUndefined();
    } finally {
      release();
      await refreshing;
      await loggingOut;
      set.mockRestore();
      remove.mockRestore();
    }
  });

  it("orders logout after Engine credential sync and ignores syncs during logout", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sync-logout-write-"),
    );
    roots.push(root);
    const secretStore = new SecretStore(root);
    const originalCredential = {
      type: "oauth",
      access: "original",
      refresh: "original-refresh",
      expires: Date.now() + 3600000,
    };
    await secretStore.set(
      "oauth:openai-codex",
      JSON.stringify(originalCredential),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const originalSet = secretStore.set.bind(secretStore);
    const set = vi
      .spyOn(secretStore, "set")
      .mockImplementationOnce(async (ref, value) => {
        started();
        await gate;
        return originalSet(ref, value);
      });
    const remove = vi.spyOn(secretStore, "delete");
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      onEvent: (event) => events.push(event.type),
    });
    const syncing = bridge.syncCredential(
      { ...originalCredential, access: "rotated", refresh: "rotated-refresh" },
      originalCredential.refresh,
    );
    let loggingOut: ReturnType<typeof bridge.logout> | undefined;
    try {
      await ready;
      loggingOut = bridge.logout();
      await bridge.syncCredential(
        { ...originalCredential, access: "extra" },
        originalCredential.refresh,
      );
      expect(set).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      release();
      await syncing;
      expect((await loggingOut).ok).toBe(true);
      await expect(
        secretStore.get("oauth:openai-codex"),
      ).resolves.toBeUndefined();
      expect(events).not.toContain("refreshed");
    } finally {
      release();
      await syncing;
      await loggingOut;
      set.mockRestore();
      remove.mockRestore();
    }
  });

  it("rejects new login and refresh during logout and allows retry afterwards", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-auth-during-logout-"),
    );
    roots.push(root);
    const marker = path.join(root, "loader-called");
    const loaderPath = path.join(root, "oauth-loader.mjs");
    await fs.writeFile(
      loaderPath,
      `import fs from 'node:fs/promises';
      export async function loadOpenAICodexOAuth() { return {
        login: async () => { await fs.writeFile(${JSON.stringify(marker)}, 'login'); return { type: 'oauth', access: 'new', refresh: 'new-refresh', expires: Date.now() + 3600000 }; },
        refresh: async credential => { await fs.writeFile(${JSON.stringify(marker)}, 'refresh'); return credential; }
      }; }`,
    );
    const secretStore = new SecretStore(root);
    await secretStore.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old",
        refresh: "old-refresh",
        expires: Date.now() + 3600000,
      }),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const originalDelete = secretStore.delete.bind(secretStore);
    const remove = vi
      .spyOn(secretStore, "delete")
      .mockImplementationOnce(async (ref) => {
        started();
        await gate;
        return originalDelete(ref);
      });
    const bridge = new CodexOAuthBridge({ secretStore, loaderPath });
    const logout = bridge.logout();
    try {
      await ready;
      await expect(bridge.login()).resolves.toMatchObject({
        ok: false,
        error: "ChatGPT logout is in progress",
      });
      await expect(bridge.refresh()).resolves.toMatchObject({
        ok: false,
        error: "ChatGPT logout is in progress",
      });
      await expect(fs.access(marker)).rejects.toThrow();
      release();
      expect((await logout).ok).toBe(true);
      expect((await bridge.login()).ok).toBe(true);
      expect(await fs.readFile(marker, "utf8")).toBe("login");
      expect(await secretStore.get("oauth:openai-codex")).toContain(
        "new-refresh",
      );
    } finally {
      release();
      await logout;
      remove.mockRestore();
    }
  });

  it.each(["login", "refresh"] as const)(
    "excludes the other authorization operation during %s",
    async (busy) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-auth-operation-"),
      );
      roots.push(root);
      const marker = path.join(root, "calls");
      const loaderPath = path.join(root, "oauth-loader.mjs");
      await fs.writeFile(
        loaderPath,
        `import fs from 'node:fs/promises';
      export async function loadOpenAICodexOAuth() { return {
        login: async () => { await fs.appendFile(${JSON.stringify(marker)}, 'login\\n'); return { type: 'oauth', access: 'new', refresh: 'new-refresh', expires: Date.now() + 3600000 }; },
        refresh: async credential => { await fs.appendFile(${JSON.stringify(marker)}, 'refresh\\n'); return { ...credential, refresh: 'rotated-refresh' }; }
      }; }`,
      );
      const secretStore = new SecretStore(root);
      await secretStore.set(
        "oauth:openai-codex",
        JSON.stringify({
          type: "oauth",
          access: "old",
          refresh: "old-refresh",
          expires: Date.now() + 3600000,
        }),
      );
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const original = secretStore.set.bind(secretStore);
      const set = vi
        .spyOn(secretStore, "set")
        .mockImplementationOnce(async (ref, value) => {
          started();
          await gate;
          return original(ref, value);
        });
      const bridge = new CodexOAuthBridge({ secretStore, loaderPath });
      const pending = busy === "login" ? bridge.login() : bridge.refresh();
      try {
        await ready;
        const rejected =
          busy === "login" ? await bridge.refresh() : await bridge.login();
        expect(rejected).toMatchObject({
          ok: false,
          error: `ChatGPT ${busy} is already in progress`,
        });
        expect(await fs.readFile(marker, "utf8")).toBe(`${busy}\n`);
        release();
        expect((await pending).ok).toBe(true);
        expect(
          (busy === "login" ? await bridge.refresh() : await bridge.login()).ok,
        ).toBe(true);
      } finally {
        release();
        await pending;
        set.mockRestore();
      }
    },
  );

  it.each([
    null,
    {},
    { type: "oauth", access: "", refresh: "invalid", expires: 123 },
    { type: "oauth", access: "invalid", refresh: "invalid", expires: "wrong" },
    {
      type: "oauth",
      access: "expired-access",
      refresh: "expired-refresh",
      expires: 1,
    },
  ])(
    "rejects malformed or expired login/refresh credentials %j without overwriting storage",
    async (invalid) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-oauth-invalid-output-"),
      );
      roots.push(root);
      const loaderPath = path.join(root, "oauth-loader.mjs");
      await fs.writeFile(
        loaderPath,
        `export async function loadOpenAICodexOAuth() { return {
        login: async () => (${JSON.stringify(invalid)}), refresh: async () => (${JSON.stringify(invalid)})
      }; }`,
      );
      const secretStore = new SecretStore(root);
      const saved = JSON.stringify({
        type: "oauth",
        access: "original",
        refresh: "original-refresh",
        expires: Date.now() + 3600000,
      });
      await secretStore.set("oauth:openai-codex", saved);
      const set = vi.spyOn(secretStore, "set");
      const events: string[] = [];
      const bridge = new CodexOAuthBridge({
        secretStore,
        loaderPath,
        onEvent: (event) => events.push(event.type),
      });
      try {
        await expect(bridge.login()).resolves.toMatchObject({
          ok: false,
          error: "OAuth login returned an invalid credential",
        });
        await expect(bridge.refresh()).resolves.toMatchObject({
          ok: false,
          error: "OAuth refresh returned an invalid credential",
        });
        expect(set).not.toHaveBeenCalled();
        expect(await secretStore.get("oauth:openai-codex")).toBe(saved);
        expect(events).not.toContain("login_succeeded");
        expect(events).not.toContain("refreshed");
      } finally {
        set.mockRestore();
      }
    },
  );

  it("rejects expired sync results but preserves same-token metadata changes", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sync-expiry-"),
    );
    roots.push(root);
    const secretStore = new SecretStore(root);
    const original = {
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      expires: Date.now() + 60000,
      accountId: "old-account",
    };
    await secretStore.set("oauth:openai-codex", JSON.stringify(original));
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      onEvent: (event) => events.push(event.type),
    });
    const set = vi.spyOn(secretStore, "set");
    try {
      await bridge.syncCredential(
        { ...original, access: "expired", expires: 1 },
        original.refresh,
      );
      expect(set).not.toHaveBeenCalled();
      expect(await secretStore.get("oauth:openai-codex")).toBe(
        JSON.stringify(original),
      );
      const renewed = {
        ...original,
        expires: original.expires + 60000,
        accountId: "new-account",
      };
      await bridge.syncCredential(renewed, original.refresh);
      expect(set).toHaveBeenCalledTimes(1);
      expect(await secretStore.get("oauth:openai-codex")).toBe(
        JSON.stringify(renewed),
      );
      await bridge.syncCredential(renewed, original.refresh);
      expect(set).toHaveBeenCalledTimes(1);
      expect(events.filter((type) => type === "refreshed")).toHaveLength(1);
    } finally {
      set.mockRestore();
    }
  });

  it("serializes concurrent Engine sync reports against the latest refresh token", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sync-serialize-"),
    );
    roots.push(root);
    const secretStore = new SecretStore(root);
    const base = {
      type: "oauth",
      access: "base",
      refresh: "base-refresh",
      expires: Date.now() + 3600000,
    };
    await secretStore.set("oauth:openai-codex", JSON.stringify(base));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = secretStore.set.bind(secretStore);
    const set = vi
      .spyOn(secretStore, "set")
      .mockImplementationOnce(async (ref, value) => {
        started();
        await gate;
        return original(ref, value);
      });
    const bridge = new CodexOAuthBridge({ secretStore });
    const firstCredential = {
      ...base,
      access: "first",
      refresh: "first-refresh",
    };
    const first = bridge.syncCredential(firstCredential, base.refresh);
    let second: Promise<void> | undefined;
    try {
      await ready;
      second = bridge.syncCredential(
        { ...base, access: "stale", refresh: "stale-refresh" },
        base.refresh,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(set).toHaveBeenCalledTimes(1);
      release();
      await Promise.all([first, second]);
      expect(set).toHaveBeenCalledTimes(1);
      expect(await secretStore.get("oauth:openai-codex")).toBe(
        JSON.stringify(firstCredential),
      );
      await bridge.syncCredential(
        { ...firstCredential, access: "next", refresh: "next-refresh" },
        firstCredential.refresh,
      );
      expect(set).toHaveBeenCalledTimes(2);
      expect(await secretStore.get("oauth:openai-codex")).toContain(
        "next-refresh",
      );
    } finally {
      release();
      await first;
      await second;
      set.mockRestore();
    }
  });

  it("bounds pending Engine credential syncs and releases capacity", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sync-budget-"),
    );
    roots.push(root);
    const secretStore = new SecretStore(root);
    const base = {
      type: "oauth",
      access: "base",
      refresh: "base-refresh",
      expires: Date.now() + 3600000,
    };
    await secretStore.set("oauth:openai-codex", JSON.stringify(base));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const original = secretStore.set.bind(secretStore);
    const set = vi
      .spyOn(secretStore, "set")
      .mockImplementationOnce(async (ref, value) => {
        started();
        await gate;
        return original(ref, value);
      });
    const bridge = new CodexOAuthBridge({ secretStore });
    const updated = { ...base, access: "updated", refresh: "updated-refresh" };
    const pending = [bridge.syncCredential(updated, base.refresh)];
    try {
      await ready;
      for (let i = 1; i < MAX_PENDING_CREDENTIAL_SYNCS; i++)
        pending.push(bridge.syncCredential(updated, base.refresh));
      await expect(
        bridge.syncCredential(updated, base.refresh),
      ).rejects.toThrow(/queue limit/);
      expect(set).toHaveBeenCalledTimes(1);
      release();
      await Promise.all(pending);
      await bridge.syncCredential(
        { ...updated, access: "newer" },
        updated.refresh,
      );
      expect(set).toHaveBeenCalledTimes(2);
    } finally {
      release();
      await Promise.allSettled(pending);
      set.mockRestore();
    }
  });

  it("continues queued credential syncs after a failed write without leaking capacity", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-sync-write-retry-"),
    );
    roots.push(root);
    const secretStore = new SecretStore(root);
    const base = {
      type: "oauth",
      access: "base",
      refresh: "base-refresh",
      expires: Date.now() + 3600000,
    };
    await secretStore.set("oauth:openai-codex", JSON.stringify(base));
    const set = vi
      .spyOn(secretStore, "set")
      .mockRejectedValueOnce(new Error("fixture sync disk failure"));
    const events: string[] = [];
    const bridge = new CodexOAuthBridge({
      secretStore,
      onEvent: (event) => events.push(event.type),
    });
    const first = bridge.syncCredential(
      { ...base, access: "failed", refresh: "failed-refresh" },
      base.refresh,
    );
    const rejected = expect(first).rejects.toThrow("fixture sync disk failure");
    const committed = {
      ...base,
      access: "committed",
      refresh: "committed-refresh",
    };
    const second = bridge.syncCredential(committed, base.refresh);
    try {
      await rejected;
      await second;
      expect(await secretStore.get("oauth:openai-codex")).toBe(
        JSON.stringify(committed),
      );
      expect(events.filter((event) => event === "refreshed")).toHaveLength(1);
      expect((bridge as unknown as { pendingSyncs: number }).pendingSyncs).toBe(
        0,
      );
      await bridge.syncCredential(
        { ...committed, access: "later", refresh: "later-refresh" },
        committed.refresh,
      );
      expect(set).toHaveBeenCalledTimes(3);
      expect((bridge as unknown as { pendingSyncs: number }).pendingSyncs).toBe(
        0,
      );
    } finally {
      await Promise.allSettled([first, second]);
      set.mockRestore();
    }
  });

  it.each(["abort", "logout"] as const)(
    "does not refresh after %s during module loading",
    async (reason) => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "tsunami-refresh-load-cancel-"),
      );
      roots.push(root);
      const loaderPath = path.join(root, "loader.mjs");
      await fs.writeFile(loaderPath, "export const fixture = true;");
      const secretStore = new SecretStore(root);
      const credential = {
        type: "oauth" as const,
        access: "original",
        refresh: "original-refresh",
        expires: Date.now() + 3600000,
      };
      await secretStore.set("oauth:openai-codex", JSON.stringify(credential));
      const bridge = new CodexOAuthBridge({ secretStore, loaderPath });
      const runtime = bridge as unknown as {
        loadAuth(): Promise<EngineOAuthAuth>;
      };
      let release!: (auth: EngineOAuthAuth) => void;
      const gate = new Promise<EngineOAuthAuth>((resolve) => {
        release = resolve;
      });
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const load = vi.spyOn(runtime, "loadAuth").mockImplementationOnce(() => {
        started();
        return gate;
      });
      const refresh = vi.fn(async () => credential);
      const auth: EngineOAuthAuth = { login: async () => credential, refresh };
      const controller = new AbortController();
      const pending = bridge.refresh(controller.signal);
      try {
        await ready;
        if (reason === "abort") controller.abort();
        else expect((await bridge.logout()).ok).toBe(true);
        release(auth);
        expect((await pending).ok).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
        expect(await secretStore.get("oauth:openai-codex")).toBe(
          reason === "abort" ? JSON.stringify(credential) : undefined,
        );
      } finally {
        release(auth);
        await pending;
        load.mockRestore();
      }
    },
  );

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
