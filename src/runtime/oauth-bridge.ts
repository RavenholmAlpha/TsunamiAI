import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { SecretStore } from "./secrets.js";

const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODEX_AUTH_BASE_URL = "https://auth.openai.com";
const CODEX_AUTHORIZE_URL = `${CODEX_AUTH_BASE_URL}/oauth/authorize`;
const CODEX_REDIRECT_URI = "http://localhost:1455/auth/callback";
const CODEX_SCOPE = "openid profile email offline_access";
export const CODEX_CREDENTIAL_REF = "oauth:openai-codex";
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api";
const DEFAULT_MIN_VALIDITY_MS = 5 * 60 * 1000;

export interface OAuthCredential {
  type: "oauth";
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
  [key: string]: unknown;
}

export type CodexAuthPrompt =
  | {
      type: "text";
      message: string;
      placeholder?: string;
      signal?: AbortSignal;
    }
  | {
      type: "secret";
      message: string;
      placeholder?: string;
      signal?: AbortSignal;
    }
  | {
      type: "select";
      message: string;
      options: readonly { id: string; label: string; description?: string }[];
      signal?: AbortSignal;
    }
  | {
      type: "manual_code";
      message: string;
      placeholder?: string;
      signal?: AbortSignal;
    };

export type CodexAuthEvent =
  | { type: "auth_url"; url: string; instructions?: string }
  | {
      type: "device_code";
      userCode: string;
      verificationUri: string;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }
  | { type: "progress"; message: string }
  | { type: "login_started" }
  | { type: "login_succeeded"; expiresAt: number; accountId?: string }
  | { type: "refresh_started" }
  | { type: "refreshed"; expiresAt: number; accountId?: string }
  | { type: "logout" }
  | { type: "unauthorized"; reason: string }
  | { type: "unavailable"; reason: string }
  | {
      type: "error";
      operation: "login" | "refresh" | "logout";
      reason: string;
    };

export type CodexAuthState =
  | "authorized"
  | "expired"
  | "unauthorized"
  | "unavailable";

export interface CodexAuthStatus {
  provider: "openai-codex";
  available: boolean;
  authorized: boolean;
  state: CodexAuthState;
  expiresAt?: number;
  accountId?: string;
  reason?: string;
}

export interface CodexAuthResult {
  ok: boolean;
  status: CodexAuthStatus;
  error?: string;
}

export interface CodexLoginOptions {
  /** Selects Engine's real browser or device-code flow without pretending login succeeded. */
  method?: "browser" | "device_code";
  signal?: AbortSignal;
  prompt?: (prompt: CodexAuthPrompt) => Promise<string>;
  openUrl?: (url: string) => Promise<void> | void;
}

export interface CodexOAuthBridgeOptions {
  secretStore: SecretStore;
  engineRoot?: string;
  /** Optional explicit compiled tsunami-ai OAuth loader path, primarily useful for packaged builds/tests. */
  loaderPath?: string;
  credentialRef?: string;
  onEvent?: (event: CodexAuthEvent) => void;
}

export interface EngineOAuthAuth {
  login(interaction: EngineOAuthInteraction): Promise<OAuthCredential>;
  refresh(
    credential: OAuthCredential,
    signal: AbortSignal,
  ): Promise<OAuthCredential>;
  toAuth?(credential: OAuthCredential): Promise<{ apiKey?: string }>;
}

interface EngineOAuthInteraction {
  signal: AbortSignal;
  prompt(prompt: CodexAuthPrompt): Promise<string>;
  notify(
    event:
      | { type: "auth_url"; url: string; instructions?: string }
      | {
          type: "device_code";
          userCode: string;
          verificationUri: string;
          intervalSeconds?: number;
          expiresInSeconds?: number;
        }
      | { type: "progress"; message: string },
  ): void;
}

export interface OAuthLoaderAvailability {
  available: boolean;
  loaderPath?: string;
  reason?: string;
}

export interface PkceState {
  state: string;
  verifier: string;
  challenge: string;
}

export interface CodexAuthorizationUrlOptions {
  state: string;
  challenge: string;
  originator?: string;
}

/**
 * Locate the compiled tsunami-ai OAuth loader. Source-only checkouts intentionally
 * report unavailable; this bridge never reports a fake successful login.
 */
export function detectEngineOAuthLoader(
  engineRoot = resolve(process.cwd(), "engine"),
  explicitPath?: string,
): OAuthLoaderAvailability {
  const candidates: string[] = [];
  const add = (candidate: string): void => {
    const normalized = resolve(candidate);
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };
  if (explicitPath) {
    add(explicitPath);
    const loaderPath = candidates.find((candidate) => existsSync(candidate));
    return loaderPath
      ? { available: true, loaderPath }
      : {
          available: false,
          reason: `Engine OAuth loader not found at explicit path: ${candidates[0]}`,
        };
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath)
    add(
      join(resourcesPath, "upstream", "tsunami-ai", "auth", "oauth", "load.js"),
    );
  const roots = [
    resolve(engineRoot),
    resolve(process.cwd(), "engine"),
    resolve(process.cwd()),
  ];
  for (const root of roots) {
    add(join(root, "packages", "ai", "dist", "auth", "oauth", "load.js"));
    add(join(root, "dist", "auth", "oauth", "load.js"));
  }
  const loaderPath = candidates.find((candidate) => existsSync(candidate));
  return loaderPath
    ? { available: true, loaderPath }
    : {
        available: false,
        reason: `Engine OAuth loader not found. Checked: ${candidates.join(", ")}`,
      };
}

/** Create deterministic PKCE state/verifier material when a byte source is supplied. */
export function createCodexPkceState(
  source: (size: number) => Uint8Array = (size) => randomBytes(size),
): PkceState {
  const state = base64Url(source(16));
  const verifier = base64Url(source(32));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { state, verifier, challenge };
}

/** Constant-time state comparison for callback validation. */
export function verifyCodexOAuthState(
  expected: string,
  received: string,
): boolean {
  if (
    !expected ||
    expected.length !== received.length ||
    !/^[A-Za-z0-9_-]+$/.test(expected) ||
    !/^[A-Za-z0-9_-]+$/.test(received)
  )
    return false;
  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(received, "utf8");
  return (
    expectedBytes.length === receivedBytes.length &&
    timingSafeEqual(expectedBytes, receivedBytes)
  );
}

/** Build the same authorization contract used by engine's OpenAI Codex provider. */
export function buildCodexAuthorizationUrl(
  options: CodexAuthorizationUrlOptions,
): string {
  const url = new URL(CODEX_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CODEX_CLIENT_ID);
  url.searchParams.set("redirect_uri", CODEX_REDIRECT_URI);
  url.searchParams.set("scope", CODEX_SCOPE);
  url.searchParams.set("code_challenge", options.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", options.state);
  url.searchParams.set("id_token_add_organizations", "true");
  url.searchParams.set("codex_cli_simplified_flow", "true");
  url.searchParams.set("originator", options.originator ?? "tsunami");
  return url.toString();
}

/**
 * Host-side bridge for Engine's real OpenAI Codex OAuth provider.
 * Credentials remain in SecretStore and are never returned in UI events.
 */
export const MAX_PENDING_CREDENTIAL_SYNCS = 32;

export class CodexOAuthBridge {
  private readonly secretStore: SecretStore;
  private readonly credentialRef: string;
  private readonly options: CodexOAuthBridgeOptions;
  private readonly availability: OAuthLoaderAvailability;
  private loadedAuth: EngineOAuthAuth | undefined;
  private loadingAuth: Promise<EngineOAuthAuth> | undefined;
  private refreshInFlight: Promise<CodexAuthResult> | undefined;
  private activeLogin: AbortController | undefined;
  private loginPersistence: Promise<void> | undefined;
  private refreshPersistence: Promise<void> | undefined;
  private authorizationGeneration = 0;
  private readonly syncPersistence = new Set<Promise<void>>();
  private syncWork: Promise<void> = Promise.resolve();
  private pendingSyncs = 0;
  private activeLogouts = 0;
  private invalidatedReason?: string;

  constructor(options: CodexOAuthBridgeOptions) {
    this.options = options;
    this.secretStore = options.secretStore;
    this.credentialRef = options.credentialRef ?? CODEX_CREDENTIAL_REF;
    this.availability = detectEngineOAuthLoader(
      options.engineRoot,
      options.loaderPath,
    );
  }

  get loaderStatus(): OAuthLoaderAvailability {
    return this.availability;
  }

  markInvalidated(
    reason = "Encountered invalidated oauth token for user, failing request",
  ): void {
    this.invalidatedReason = reason;
    this.emit({ type: "unauthorized", reason });
  }

  clearInvalidated(): void {
    this.invalidatedReason = undefined;
  }

  async status(): Promise<CodexAuthStatus> {
    if (!this.availability.available) {
      return {
        provider: "openai-codex",
        available: false,
        authorized: false,
        state: "unavailable",
        reason: this.availability.reason,
      };
    }
    const credential = await this.readCredential();
    if (!credential) {
      return {
        provider: "openai-codex",
        available: true,
        authorized: false,
        state: "unauthorized",
        reason: "No ChatGPT/Codex OAuth credential is stored",
      };
    }
    if (this.invalidatedReason) {
      return {
        provider: "openai-codex",
        available: true,
        authorized: false,
        state: "expired",
        expiresAt: credential.expires,
        ...(credential.accountId ? { accountId: credential.accountId } : {}),
        reason: this.invalidatedReason,
      };
    }
    const state: CodexAuthState =
      credential.expires <= Date.now() ? "expired" : "authorized";
    return {
      provider: "openai-codex",
      available: true,
      authorized: state === "authorized",
      state,
      expiresAt: credential.expires,
      ...(credential.accountId ? { accountId: credential.accountId } : {}),
    };
  }

  async login(options: CodexLoginOptions = {}): Promise<CodexAuthResult> {
    const unavailable = await this.requireAvailable("login");
    if (unavailable) return unavailable;
    if (this.activeLogouts > 0)
      return {
        ok: false,
        status: await this.status(),
        error: "ChatGPT logout is in progress",
      };
    if (this.refreshInFlight)
      return {
        ok: false,
        status: await this.status(),
        error: "ChatGPT refresh is already in progress",
      };
    if (this.activeLogin)
      return {
        ok: false,
        status: await this.status(),
        error: "ChatGPT login is already in progress",
      };
    const controller = new AbortController();
    this.activeLogin = controller;
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) controller.abort();
    this.emit({ type: "login_started" });
    try {
      const auth = await this.loadAuth();
      controller.signal.throwIfAborted();
      const credential = await auth.login({
        signal: controller.signal,
        prompt: async (prompt) => {
          if (prompt.type === "select" && options.method) return options.method;
          if (prompt.type === "manual_code" && options.method === "browser") {
            // Engine races this prompt with the loopback callback. Keep the prompt
            // pending until Engine cancels it after the browser callback arrives.
            return new Promise<string>((_resolve, reject) => {
              const onAbort = () => {
                prompt.signal?.removeEventListener("abort", onAbort);
                controller.signal.removeEventListener("abort", onAbort);
                reject(new Error("Browser authorization cancelled"));
              };
              if (prompt.signal?.aborted || controller.signal.aborted)
                onAbort();
              else {
                prompt.signal?.addEventListener("abort", onAbort, {
                  once: true,
                });
                controller.signal.addEventListener("abort", onAbort, {
                  once: true,
                });
              }
            });
          }
          if (!options.prompt)
            throw new Error(
              "ChatGPT login requires an interactive prompt callback",
            );
          return options.prompt(prompt);
        },
        notify: (event) => {
          if (controller.signal.aborted) return;
          this.emit(event);
          if (event.type === "auth_url" && options.openUrl) {
            try {
              void Promise.resolve(options.openUrl(event.url)).catch(
                (error: unknown) => {
                  this.emit({
                    type: "error",
                    operation: "login",
                    reason:
                      error instanceof Error ? error.message : String(error),
                  });
                },
              );
            } catch (error) {
              this.emit({
                type: "error",
                operation: "login",
                reason: error instanceof Error ? error.message : String(error),
              });
            }
          }
        },
      });
      controller.signal.throwIfAborted();
      if (!isOAuthCredential(credential) || credential.expires <= Date.now())
        throw new Error("OAuth login returned an invalid credential");
      this.loginPersistence = this.secretStore.set(
        this.credentialRef,
        JSON.stringify(credential),
      );
      await this.loginPersistence;
      controller.signal.throwIfAborted();
      this.invalidatedReason = undefined;
      this.emit({
        type: "login_succeeded",
        expiresAt: credential.expires,
        ...(credential.accountId ? { accountId: credential.accountId } : {}),
      });
      return { ok: true, status: await this.status() };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.emit({ type: "error", operation: "login", reason });
      return {
        ok: false,
        status: await this.status(),
        error: reason,
      };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      if (this.activeLogin === controller) {
        this.activeLogin = undefined;
        this.loginPersistence = undefined;
      }
    }
  }

  cancelLogin(): { ok: true; cancelled: boolean } {
    const cancelled = Boolean(this.activeLogin);
    this.activeLogin?.abort();
    return { ok: true, cancelled };
  }

  async refresh(signal?: AbortSignal): Promise<CodexAuthResult> {
    if (this.activeLogouts > 0)
      return {
        ok: false,
        status: await this.status(),
        error: "ChatGPT logout is in progress",
      };
    if (this.activeLogin)
      return {
        ok: false,
        status: await this.status(),
        error: "ChatGPT login is already in progress",
      };
    if (this.refreshInFlight) return this.refreshInFlight;
    const work = this.performRefresh(signal);
    this.refreshInFlight = work;
    try {
      return await work;
    } finally {
      if (this.refreshInFlight === work) this.refreshInFlight = undefined;
    }
  }

  private async performRefresh(signal?: AbortSignal): Promise<CodexAuthResult> {
    const generation = this.authorizationGeneration;
    const unavailable = await this.requireAvailable("refresh");
    if (unavailable) return unavailable;
    const credential = await this.readCredential();
    if (!credential)
      return this.unauthorized("No ChatGPT/Codex OAuth credential is stored");
    this.emit({ type: "refresh_started" });
    try {
      signal?.throwIfAborted();
      const auth = await this.loadAuth();
      signal?.throwIfAborted();
      if (generation !== this.authorizationGeneration)
        throw new Error("ChatGPT authorization changed during refresh");
      const refreshed = await auth.refresh(
        credential,
        signal ?? new AbortController().signal,
      );
      const current = await this.readCredential();
      if (generation !== this.authorizationGeneration)
        throw new Error("ChatGPT authorization changed during refresh");
      if (!current || current.refresh !== credential.refresh)
        return this.unauthorized(
          "ChatGPT authorization changed during refresh",
        );
      signal?.throwIfAborted();
      if (!isOAuthCredential(refreshed) || refreshed.expires <= Date.now())
        throw new Error("OAuth refresh returned an invalid credential");
      this.refreshPersistence = this.secretStore.set(
        this.credentialRef,
        JSON.stringify(refreshed),
      );
      await this.refreshPersistence;
      if (generation !== this.authorizationGeneration)
        throw new Error("ChatGPT authorization changed during refresh");
      this.invalidatedReason = undefined;
      this.emit({
        type: "refreshed",
        expiresAt: refreshed.expires,
        ...(refreshed.accountId ? { accountId: refreshed.accountId } : {}),
      });
      return { ok: true, status: await this.status() };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (signal?.aborted || generation !== this.authorizationGeneration)
        return { ok: false, status: await this.status(), error: reason };
      this.invalidatedReason = reason;
      this.emit({ type: "unauthorized", reason });
      this.emit({ type: "error", operation: "refresh", reason });
      return {
        ok: false,
        status: {
          provider: "openai-codex",
          available: true,
          authorized: false,
          state: "expired",
          expiresAt: credential.expires,
          ...(credential.accountId ? { accountId: credential.accountId } : {}),
          reason,
        },
        error: reason,
      };
    } finally {
      this.refreshPersistence = undefined;
    }
  }

  async ensureFresh(
    minValidityMs = DEFAULT_MIN_VALIDITY_MS,
    signal?: AbortSignal,
  ): Promise<CodexAuthResult> {
    const status = await this.status();
    if (!status.available || status.state === "unauthorized")
      return { ok: false, status, error: status.reason };
    if (this.invalidatedReason)
      return { ok: false, status, error: this.invalidatedReason };
    if (
      status.state === "authorized" &&
      status.expiresAt !== undefined &&
      status.expiresAt - Date.now() > minValidityMs
    )
      return { ok: true, status };
    return this.refresh(signal);
  }

  async accessToken(
    minValidityMs = DEFAULT_MIN_VALIDITY_MS,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const result = await this.ensureFresh(minValidityMs, signal);
    if (!result.ok) return undefined;
    const credential = await this.readCredential();
    return credential?.access;
  }

  async credential(signal?: AbortSignal): Promise<OAuthCredential> {
    const result = await this.ensureFresh(DEFAULT_MIN_VALIDITY_MS, signal);
    if (!result.ok)
      throw new Error(result.error ?? "ChatGPT login is required");
    const credential = await this.readCredential();
    if (!credential) throw new Error("ChatGPT login is required");
    return credential;
  }

  async syncCredential(
    updated: unknown,
    previousRefresh: string,
  ): Promise<void> {
    if (this.activeLogouts > 0) return;
    if (this.pendingSyncs >= MAX_PENDING_CREDENTIAL_SYNCS)
      throw new Error("OAuth credential sync queue limit reached");
    this.pendingSyncs++;
    const generation = this.authorizationGeneration;
    const work = this.syncWork
      .then(() =>
        this.performSyncCredential(updated, previousRefresh, generation),
      )
      .finally(() => {
        this.pendingSyncs--;
      });
    this.syncWork = work.catch(() => undefined);
    return work;
  }

  private async performSyncCredential(
    updated: unknown,
    previousRefresh: string,
    generation: number,
  ): Promise<void> {
    if (generation !== this.authorizationGeneration) return;
    if (
      !isOAuthCredential(updated) ||
      updated.expires <= Date.now() ||
      this.activeLogouts > 0
    )
      return;
    const current = await this.readCredential();
    if (generation !== this.authorizationGeneration || this.activeLogouts > 0)
      return;
    if (!current || current.refresh !== previousRefresh) return;
    if (
      updated.refresh === current.refresh &&
      updated.access === current.access &&
      updated.expires === current.expires &&
      updated.accountId === current.accountId
    )
      return;
    const persistence = this.secretStore.set(
      this.credentialRef,
      JSON.stringify(updated),
    );
    this.syncPersistence.add(persistence);
    try {
      await persistence;
    } finally {
      this.syncPersistence.delete(persistence);
    }
    if (generation !== this.authorizationGeneration || this.activeLogouts > 0)
      return;
    this.invalidatedReason = undefined;
    this.emit({
      type: "refreshed",
      expiresAt: updated.expires,
      ...(updated.accountId ? { accountId: updated.accountId } : {}),
    });
  }

  async logout(): Promise<CodexAuthResult> {
    this.activeLogouts++;
    try {
      this.authorizationGeneration++;
      this.activeLogin?.abort();
      const writes = [
        this.loginPersistence,
        this.refreshPersistence,
        ...this.syncPersistence,
      ];
      await Promise.all(writes.map((write) => write?.catch(() => undefined)));
      const hadCredential = Boolean(await this.readCredential());
      this.invalidatedReason = undefined;
      try {
        await this.secretStore.delete(this.credentialRef);
        this.emit({ type: "logout" });
        return { ok: true, status: await this.status() };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.emit({ type: "error", operation: "logout", reason });
        return {
          ok: false,
          status: {
            provider: "openai-codex",
            available: this.availability.available,
            authorized: hadCredential,
            state: this.availability.available ? "authorized" : "unavailable",
            reason,
          },
          error: reason,
        };
      }
    } finally {
      this.activeLogouts--;
    }
  }

  private async requireAvailable(
    operation: "login" | "refresh",
  ): Promise<CodexAuthResult | undefined> {
    if (this.availability.available) return undefined;
    const reason =
      this.availability.reason ?? "Engine OAuth loader is unavailable";
    this.emit({ type: "unavailable", reason });
    return {
      ok: false,
      status: {
        provider: "openai-codex",
        available: false,
        authorized: false,
        state: "unavailable",
        reason,
      },
      error: `${operation}: ${reason}`,
    };
  }

  private async unauthorized(reason: string): Promise<CodexAuthResult> {
    this.emit({ type: "unauthorized", reason });
    return {
      ok: false,
      status: {
        provider: "openai-codex",
        available: true,
        authorized: false,
        state: "unauthorized",
        reason,
      },
      error: reason,
    };
  }

  private async loadAuth(): Promise<EngineOAuthAuth> {
    if (this.loadedAuth) return this.loadedAuth;
    if (!this.availability.loaderPath)
      throw new Error(
        this.availability.reason ?? "Engine OAuth loader is unavailable",
      );
    this.loadingAuth ??= import(
      pathToFileURL(this.availability.loaderPath).href
    ).then(async (module: unknown) => {
      if (
        !isRecord(module) ||
        typeof module.loadOpenAICodexOAuth !== "function"
      )
        throw new Error(
          "Engine OAuth loader does not export loadOpenAICodexOAuth",
        );
      const auth = await (
        module.loadOpenAICodexOAuth as () => Promise<unknown>
      )();
      if (!isOAuthAuth(auth))
        throw new Error(
          "Engine OAuth loader returned an invalid OpenAI Codex provider",
        );
      this.loadedAuth = auth;
      return auth;
    });
    return this.loadingAuth;
  }

  private async readCredential(): Promise<OAuthCredential | undefined> {
    const raw = await this.secretStore.get(this.credentialRef);
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      return isOAuthCredential(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  private emit(event: CodexAuthEvent): void {
    try {
      void Promise.resolve(this.options.onEvent?.(event)).catch(
        () => undefined,
      );
    } catch {
      // Observer failures must not change authentication or cleanup semantics.
    }
  }
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function isOAuthCredential(value: unknown): value is OAuthCredential {
  if (!isRecord(value)) return false;
  return (
    value.type === "oauth" &&
    typeof value.access === "string" &&
    value.access.length > 0 &&
    typeof value.refresh === "string" &&
    value.refresh.length > 0 &&
    typeof value.expires === "number" &&
    Number.isFinite(value.expires)
  );
}

function isOAuthAuth(value: unknown): value is EngineOAuthAuth {
  return (
    isRecord(value) &&
    typeof value.login === "function" &&
    typeof value.refresh === "function"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
