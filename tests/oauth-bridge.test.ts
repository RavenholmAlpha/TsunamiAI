import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCodexAuthorizationUrl,
  CodexOAuthBridge,
  createCodexPkceState,
  detectPiOAuthLoader,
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

  it("reports unavailable when the local pi-ai dist is absent", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-test-"),
    );
    roots.push(root);
    const events: Array<{ type: string; reason?: string }> = [];
    const bridge = new CodexOAuthBridge({
      secretStore: new SecretStore(root),
      piRoot: root,
      loaderPath: path.join(root, "missing", "load.js"),
      onEvent: (event) => events.push(event),
    });

    expect(
      detectPiOAuthLoader(root, path.join(root, "missing", "load.js"))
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
});
