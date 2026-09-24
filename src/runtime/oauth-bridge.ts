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
const DEFAULT_CREDENTIAL_REF = "oauth:openai-codex";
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
  /** Selects Pi's real browser or device-code flow without pretending login succeeded. */
  method?: "browser" | "device_code";
  signal?: AbortSignal;
  prompt?: (prompt: CodexAuthPrompt) => Promise<string>;
  openUrl?: (url: string) => Promise<void> | void;
}

export interface CodexOAuthBridgeOptions {
  secretStore: SecretStore;
  piRoot?: string;
  /** Optional explicit compiled pi-ai OAuth loader path, primarily useful for packaged builds/tests. */
  loaderPath?: string;
  credentialRef?: string;
  onEvent?: (event: CodexAuthEvent) => void;
}

export interface PiOAuthAuth {
  login(interaction: PiOAuthInteraction): Promise<OAuthCredential>;
  refresh(
    credential: OAuthCredential,
    signal: AbortSignal,
  ): Promise<OAuthCredential>;
  toAuth?(credential: OAuthCredential): Promise<{ apiKey?: string }>;
}

interface PiOAuthInteraction {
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
 * Locate the compiled pi-ai OAuth loader. Source-only checkouts intentionally
 * report unavailable; this bridge never reports a fake successful login.
 */
export function detectPiOAuthLoader(
  piRoot = resolve(process.cwd(), "pi"),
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
          reason: `Pi OAuth loader not found at explicit path: ${candidates[0]}`,
        };
  }
  const roots = [
    resolve(piRoot),
    resolve(process.cwd(), "pi"),
    resolve(process.cwd()),
  ];
  for (const root of roots) {
    add(join(root, "packages", "ai", "dist", "auth", "oauth", "load.js"));
    add(join(root, "dist", "auth", "oauth", "load.js"));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath)
    add(join(resourcesPath, "upstream", "pi-ai", "auth", "oauth", "load.js"));
  const loaderPath = candidates.find((candidate) => existsSync(candidate));
  return loaderPath
    ? { available: true, loaderPath }
    : {
        available: false,
        reason: `Pi OAuth loader not found. Checked: ${candidates.join(", ")}`,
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
  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(received, "utf8");
  return (
    expectedBytes.length === receivedBytes.length &&
    timingSafeEqual(expectedBytes, receivedBytes)
  );
}

/** Build the same authorization contract used by pi's OpenAI Codex provider. */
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
 * Host-side bridge for Pi's real OpenAI Codex OAuth provider.
 * Credentials remain in SecretStore and are never returned in UI events.
 */
export class CodexOAuthBridge {
  private readonly secretStore: SecretStore;
  private readonly credentialRef: string;
  private readonly options: CodexOAuthBridgeOptions;
  private readonly availability: OAuthLoaderAvailability;
  private loadedAuth: PiOAuthAuth | undefined;
  private loadingAuth: Promise<PiOAuthAuth> | undefined;

  constructor(options: CodexOAuthBridgeOptions) {
    this.options = options;
    this.secretStore = options.secretStore;
    this.credentialRef = options.credentialRef ?? DEFAULT_CREDENTIAL_REF;
    this.availability = detectPiOAuthLoader(options.piRoot, options.loaderPath);
  }

  get loaderStatus(): OAuthLoaderAvailability {
    return this.availability;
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
    this.emit({ type: "login_started" });
    try {
      const auth = await this.loadAuth();
      const credential = await auth.login({
        signal: options.signal ?? new AbortController().signal,
        prompt: async (prompt) => {
          if (prompt.type === "select" && options.method) return options.method;
          if (!options.prompt)
            throw new Error(
              "ChatGPT login requires an interactive prompt callback",
            );
          return options.prompt(prompt);
        },
        notify: (event) => {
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
      await this.secretStore.set(
        this.credentialRef,
        JSON.stringify(credential),
      );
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
  }

  async refresh(signal?: AbortSignal): Promise<CodexAuthResult> {
    const unavailable = await this.requireAvailable("refresh");
    if (unavailable) return unavailable;
    const credential = await this.readCredential();
    if (!credential)
      return this.unauthorized("No ChatGPT/Codex OAuth credential is stored");
    this.emit({ type: "refresh_started" });
    try {
      const refreshed = await (await this.loadAuth()).refresh(
        credential,
        signal ?? new AbortController().signal,
      );
      await this.secretStore.set(this.credentialRef, JSON.stringify(refreshed));
      this.emit({
        type: "refreshed",
        expiresAt: refreshed.expires,
        ...(refreshed.accountId ? { accountId: refreshed.accountId } : {}),
      });
      return { ok: true, status: await this.status() };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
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
    }
  }

  async ensureFresh(
    minValidityMs = DEFAULT_MIN_VALIDITY_MS,
    signal?: AbortSignal,
  ): Promise<CodexAuthResult> {
    const status = await this.status();
    if (!status.available || status.state === "unauthorized")
      return { ok: false, status, error: status.reason };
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

  async logout(): Promise<CodexAuthResult> {
    const hadCredential = Boolean(await this.readCredential());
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
  }

  private async requireAvailable(
    operation: "login" | "refresh",
  ): Promise<CodexAuthResult | undefined> {
    if (this.availability.available) return undefined;
    const reason = this.availability.reason ?? "Pi OAuth loader is unavailable";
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

  private async loadAuth(): Promise<PiOAuthAuth> {
    if (this.loadedAuth) return this.loadedAuth;
    if (!this.availability.loaderPath)
      throw new Error(
        this.availability.reason ?? "Pi OAuth loader is unavailable",
      );
    this.loadingAuth ??= import(
      pathToFileURL(this.availability.loaderPath).href
    ).then(async (module: unknown) => {
      if (
        !isRecord(module) ||
        typeof module.loadOpenAICodexOAuth !== "function"
      )
        throw new Error("Pi OAuth loader does not export loadOpenAICodexOAuth");
      const auth = await (
        module.loadOpenAICodexOAuth as () => Promise<unknown>
      )();
      if (!isOAuthAuth(auth))
        throw new Error(
          "Pi OAuth loader returned an invalid OpenAI Codex provider",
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
    this.options.onEvent?.(event);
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

function isOAuthAuth(value: unknown): value is PiOAuthAuth {
  return (
    isRecord(value) &&
    typeof value.login === "function" &&
    typeof value.refresh === "function"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
