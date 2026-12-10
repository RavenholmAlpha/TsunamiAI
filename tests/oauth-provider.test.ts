import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { CodexOAuthBridge } from "../src/runtime/oauth-bridge.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("OpenAI OAuth model provider", () => {
  it("cancels a browser login through Host IPC without leaving the callback open", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(dataDir);
    clients.push(client);
    await client.connect();
    const authUrl = new Promise<string>((resolve) => {
      client.onEvent((event) => {
        if (
          event.type === "oauth.auth_url" &&
          typeof event.payload.url === "string"
        )
          resolve(event.payload.url);
      });
    });
    const login = client.request("oauthLogin", { method: "browser" });
    const url = await Promise.race([
      authUrl,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("No OAuth URL")), 3000),
      ),
    ]);
    expect(new URL(url).origin).toBe("https://auth.openai.com");
    await client.request("oauthCancel");
    await expect(login).resolves.toMatchObject({ ok: false });
  });

  it("binds Codex providers to OAuth and uses the selected provider for a run", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(dataDir);
    clients.push(client);
    const project = (await client.request("createProject", {
      rootPath: root,
    })) as { id: string };
    const session = (await client.request("createSession", {
      projectId: project.id,
    })) as { id: string };
    await client.request("saveProvider", {
      id: "api",
      name: "API",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "fixture",
    });
    await client.request("saveProvider", {
      id: "codex",
      name: "Codex",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5.6-luna",
    });
    const snapshot = (await client.request("snapshot")) as AppSnapshot;
    expect(
      snapshot.providers.find((provider) => provider.id === "codex")
        ?.credentialRef,
    ).toBe("oauth:openai-codex");
    await expect(
      client.request("saveProvider", {
        id: "unsafe",
        name: "Unsafe",
        protocol: "openai-codex",
        baseUrl: "https://example.com",
        modelId: "gpt-5.6-luna",
      }),
    ).rejects.toThrow(/official Codex endpoint/);

    const started = (await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "hello",
      providerId: "codex",
    })) as { runId: string };
    const running = (await client.request("snapshot")) as AppSnapshot;
    expect(running.runs.find((run) => run.id === started.runId)?.provider).toBe(
      "codex",
    );
    await client.request("setSetting", {
      key: "lastProviderId",
      value: "codex",
    });
    const selected = (await client.request("snapshot")) as AppSnapshot;
    expect(selected.settings.lastProviderId).toBe("codex");
    await client.request("saveProvider", { id: "codex", _delete: true });
    const removed = (await client.request("snapshot")) as AppSnapshot;
    expect(removed.providers.some((provider) => provider.id === "codex")).toBe(
      false,
    );
    expect(removed.settings.lastProviderId).toBeUndefined();
  });

  it("passes a refreshed OAuth credential to Engine for the selected provider", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(dataDir);
    clients.push(client);
    const project = (await client.request("createProject", {
      rootPath: root,
    })) as { id: string };
    const session = (await client.request("createSession", {
      projectId: project.id,
    })) as { id: string };
    await client.request("saveProvider", {
      id: "codex",
      name: "Codex",
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
      modelId: "gpt-5.6-luna",
    });
    await host.secrets.set(
      "oauth:openai-codex",
      JSON.stringify({
        type: "oauth",
        access: "old",
        refresh: "old",
        expires: Date.now() - 1000,
      }),
    );
    vi.spyOn(CodexOAuthBridge.prototype, "credential").mockResolvedValue({
      type: "oauth",
      access: "fresh",
      refresh: "fresh",
      expires: Date.now() + 3600000,
    });
    let usedCredential: unknown;
    vi.spyOn(EngineAdapter.prototype, "run").mockImplementation(async function (
      this: EngineAdapter,
    ) {
      usedCredential = (
        this as unknown as { options: { model: { oauthCredential?: unknown } } }
      ).options.model.oauthCredential;
      return {
        available: true,
        accepted: true,
        settled: true,
        events: [],
        assistantText: "OK",
      };
    });
    await client.request("sendMessage", {
      sessionId: session.id,
      prompt: "hello",
      providerId: "codex",
    });
    for (let attempt = 0; attempt < 40 && !usedCredential; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    expect(usedCredential).toMatchObject({ access: "fresh" });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("generic provider path used"),
    );
    await expect(
      client.request("testProvider", { id: "codex" }),
    ).resolves.toMatchObject({ ok: true, message: "OK" });
  });

  it("gives a second ChatGPT account its own credentialRef", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(path.join(root, "data"));
    clients.push(client);
    const save = (id: string) =>
      client.request("saveProvider", {
        id,
        name: id,
        protocol: "openai-codex",
        baseUrl: "https://chatgpt.com/backend-api",
        modelId: "gpt-5-codex",
      });
    const first = (await save("codex-a")) as { credentialRef?: string };
    const second = (await save("codex-b")) as { credentialRef?: string };
    // The first account keeps the shared default ref; the second must not
    // reuse it, or logging in would overwrite the first account's token.
    expect(first.credentialRef).toBe("oauth:openai-codex");
    expect(second.credentialRef).toBe("oauth:openai-codex:codex-b");

    // Re-saving an existing provider keeps its ref stable.
    const again = (await save("codex-b")) as { credentialRef?: string };
    expect(again.credentialRef).toBe("oauth:openai-codex:codex-b");
  });

  it("deletes one ChatGPT account without touching the other credential", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(path.join(root, "data"));
    clients.push(client);
    for (const id of ["codex-a", "codex-b"])
      await client.request("saveProvider", {
        id,
        name: id,
        protocol: "openai-codex",
        baseUrl: "https://chatgpt.com/backend-api",
        modelId: "gpt-5-codex",
      });
    const expires = Date.now() + 3_600_000;
    const credential = (suffix: string) =>
      JSON.stringify({
        type: "oauth",
        access: `access-${suffix}`,
        refresh: `refresh-${suffix}`,
        expires,
      });
    const credentialA = credential("a");
    const credentialB = credential("b");
    await host.secrets.set("oauth:openai-codex", credentialA);
    await host.secrets.set("oauth:openai-codex:codex-b", credentialB);

    await client.request("saveProvider", { id: "codex-a", _delete: true });
    const snapshot = (await client.request("snapshot")) as AppSnapshot;
    expect(snapshot.providers.map((item) => item.id)).toEqual(["codex-b"]);
    // Removing the stale account must not revoke the surviving one.
    expect(await host.secrets.get("oauth:openai-codex")).toBeUndefined();
    expect(await host.secrets.get("oauth:openai-codex:codex-b")).toBe(
      credentialB,
    );

    await client.request("saveProvider", { id: "codex-b", _delete: true });
    const empty = (await client.request("snapshot")) as AppSnapshot;
    expect(empty.providers).toEqual([]);
    expect(
      await host.secrets.get("oauth:openai-codex:codex-b"),
    ).toBeUndefined();
  });

  it("rejects a credentialRef outside the oauth namespace", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-oauth-provider-"),
    );
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(path.join(root, "data"));
    clients.push(client);
    await expect(
      client.request("oauthStatus", { credentialRef: "provider:secret" }),
    ).rejects.toThrow(/credentialRef/);
    await expect(
      client.request("oauthStatus", { credentialRef: "oauth:openai-codex" }),
    ).resolves.toMatchObject({ provider: "openai-codex" });
  });
});
