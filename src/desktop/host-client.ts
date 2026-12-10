import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import {
  endpointFor,
  isHostMethod,
  MAX_HOST_RESPONSE_BYTES,
  probeHost,
  readHostInfo,
} from "../runtime/host.js";
import { stringifyBounded } from "../runtime/mcp-response.js";
import { RequestBudget } from "../runtime/request-budget.js";
import { MAX_HOST_REQUEST_BYTES } from "../runtime/request-frames.js";
import type { HostMethod, RunEvent } from "../shared/contracts.js";

import {
  HostRequestError,
  type HostRequestOptions,
  isReadOnlyRequest,
  requestTimeoutMs,
} from "../shared/request-policy.js";

export const HOST_CLIENT_CONNECT_TIMEOUT_MS = 10_000;
export const HOST_CLIENT_HANDSHAKE_TIMEOUT_MS = 10_000;

interface Pending {
  method: HostMethod;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface HostResponse {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  errorCode?: string;
  outcome?: string;
  operationId?: string;
  event?: RunEvent;
}

/**
 * Small, line-delimited client for the Runtime Host. The Host is the source
 * of truth for events; this client only keeps a durable cursor and a bounded
 * de-duplication set so a UI reconnect cannot render an event twice.
 */
export class HostClient {
  private socket?: net.Socket;
  private connectingSocket?: net.Socket;
  private info?: {
    endpoint: string;
    token: string;
    pid: number;
    version: string;
  };
  private buffer = "";
  private bufferBytes = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly requestBudget = new RequestBudget();
  private readonly listeners = new Set<(event: RunEvent) => void>();
  private readonly seenEventIds = new Set<string>();
  private connecting?: Promise<void>;
  private cursorLoaded = false;
  private lastSequence = 0;
  private hostEpoch?: string;
  private cursorWrite: Promise<void> = Promise.resolve();
  private queuedCursor?: number;
  private cursorWriting = false;
  private cursorGeneration = 0;
  private explicitlyClosed = false;

  constructor(private readonly dataDir: string) {}

  async connect(): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.socket && !this.socket.destroyed) return;
    this.explicitlyClosed = false;
    this.connecting = this.establishConnection();
    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  async request(
    method: HostMethod,
    params?: Record<string, unknown>,
    options: HostRequestOptions = {},
  ): Promise<unknown> {
    if (options.signal?.aborted)
      throw new HostRequestError("REQUEST_CANCELLED", "not_started");
    if (!isHostMethod(method)) throw new Error("Unsupported host method");
    if (params !== undefined && !isRecord(params))
      throw new Error("Invalid host params");
    if (!this.connecting && this.socket && !this.socket.destroyed)
      return this.sendRequest(method, params, options);
    const connection = this.connect();
    await new Promise<void>((resolve, reject) => {
      const aborted = () => {
        cleanup();
        reject(
          new HostRequestError(
            "REQUEST_CANCELLED",
            "not_started",
            options.operationId,
          ),
        );
      };
      const cleanup = () =>
        options.signal?.removeEventListener("abort", aborted);
      options.signal?.addEventListener("abort", aborted, { once: true });
      if (options.signal?.aborted) {
        aborted();
        return;
      }
      void connection.then(
        () => {
          cleanup();
          resolve();
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    });
    return this.sendRequest(method, params, options);
  }

  onEvent(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.explicitlyClosed = true;
    this.cursorGeneration++;
    this.queuedCursor = undefined;
    this.connectingSocket?.destroy();
    this.connectingSocket = undefined;
    this.socket?.destroy();
    this.socket = undefined;
    this.info = undefined;
    this.buffer = "";
    this.bufferBytes = 0;
    for (const request of this.pending.values())
      request.reject(new Error("Runtime Host disconnected"));
    this.pending.clear();
    // Closing the UI is a synchronization boundary. Flush the tiny cursor
    // synchronously so a newly-created UI process cannot replay old events.
    try {
      fsSync.mkdirSync(this.dataDir, { recursive: true });
      const target = this.cursorPath();
      const temp = `${target}.${process.pid}.close.tmp`;
      fsSync.writeFileSync(
        temp,
        `${JSON.stringify({ sequence: this.lastSequence })}\n`,
        "utf8",
      );
      fsSync.renameSync(temp, target);
    } catch {
      /* The Host snapshot remains the recovery source if the cursor is unavailable. */
    }
  }

  private async establishConnection(): Promise<void> {
    await this.loadCursor();
    if (this.explicitlyClosed) throw new Error("Runtime Host client is closed");
    const info = await readHostInfo(this.dataDir);
    if (this.explicitlyClosed) throw new Error("Runtime Host client is closed");
    if (!info) throw new Error("Runtime Host is not running");
    this.info = info;
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const candidate = net.createConnection(info.endpoint);
      this.connectingSocket = candidate;
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        candidate.removeListener("connect", onConnect);
        candidate.removeListener("close", onClose);
        candidate.removeListener("error", onError);
        if (this.connectingSocket === candidate)
          this.connectingSocket = undefined;
      };
      const onError = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        candidate.on("error", () => undefined);
        candidate.destroy();
        reject(error);
      };
      const onClose = () =>
        onError(
          new Error("Runtime Host connection closed before initialization"),
        );
      const onConnect = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(candidate);
      };
      const timer = setTimeout(
        () => onError(new Error("Runtime Host connection timed out")),
        HOST_CLIENT_CONNECT_TIMEOUT_MS,
      );
      timer.unref();
      candidate.once("connect", onConnect);
      candidate.once("close", onClose);
      candidate.once("error", onError);
    });
    if (this.explicitlyClosed) {
      socket.destroy();
      throw new Error("Runtime Host client is closed");
    }
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (this.socket === socket) this.onData(chunk);
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      for (const request of this.pending.values())
        request.reject(new Error("Runtime Host disconnected"));
      this.pending.clear();
      this.buffer = "";
      this.bufferBytes = 0;
    });
    socket.on("error", () => {
      /* the close handler rejects pending requests */
    });

    // The snapshot response carries all durable events after the last cursor.
    // It also provides an initial bounded replay for a brand new UI profile.
    let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.sendRequest("snapshot", {
          afterSequence: this.lastSequence,
          eventLimit: 1_000,
          includeHistory: false,
        }),
        new Promise<never>((_resolve, reject) => {
          handshakeTimer = setTimeout(
            () =>
              reject(new Error("Runtime Host snapshot handshake timed out")),
            HOST_CLIENT_HANDSHAKE_TIMEOUT_MS,
          );
          handshakeTimer.unref();
        }),
      ]);
    } catch (error) {
      socket.destroy();
      if (this.socket === socket) {
        this.socket = undefined;
        this.info = undefined;
        this.buffer = "";
        this.bufferBytes = 0;
        for (const request of this.pending.values())
          request.reject(new Error("Runtime Host handshake failed"));
        this.pending.clear();
      }
      throw error;
    } finally {
      if (handshakeTimer) clearTimeout(handshakeTimer);
    }
  }

  private sendRequest(
    method: HostMethod,
    params?: Record<string, unknown>,
    options: HostRequestOptions = {},
  ): Promise<unknown> {
    if (options.signal?.aborted)
      return Promise.reject(
        new HostRequestError(
          "REQUEST_CANCELLED",
          "not_started",
          options.operationId,
        ),
      );
    const socket = this.socket;
    const token = this.info?.token;
    if (!socket || socket.destroyed || !token)
      return Promise.reject(new Error("Runtime Host is not connected"));
    const release =
      this.requestBudget.acquire(method) ??
      (method === "hostStatus"
        ? this.requestBudget.acquire("abortRun")
        : undefined);
    if (!release)
      return Promise.reject(
        new Error("Runtime Host client request concurrency limit reached"),
      );
    const id = options.requestId ?? crypto.randomUUID();
    if (this.pending.has(id)) {
      release();
      return Promise.reject(new Error("Duplicate requestId"));
    }
    const mutation = !isReadOnlyRequest(method);
    const operationId = mutation
      ? (options.operationId ??
        (typeof params?.operationId === "string"
          ? params.operationId
          : crypto.randomUUID()))
      : undefined;
    const timeoutMs = options.timeoutMs ?? requestTimeoutMs(method);
    const payload = {
      id,
      token,
      method,
      params: {
        ...params,
        requestDeadlineAt: Date.now() + timeoutMs,
        ...(operationId ? { operationId } : {}),
      },
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    return new Promise((resolve, reject) => {
      const line = `${stringifyBounded(payload, MAX_HOST_REQUEST_BYTES)}\n`;
      const rejectUnknown = (error: Error) =>
        reject(
          error.message === "Runtime Host disconnected" ||
            error.message === "Runtime Host handshake failed"
            ? new HostRequestError(
                "REQUEST_DISCONNECTED",
                mutation ? "unknown" : "cancelled",
                operationId,
              )
            : error,
        );
      this.pending.set(id, { method, resolve, reject: rejectUnknown });
      if (
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs < 1 ||
        timeoutMs > 300_000
      ) {
        this.pending.delete(id);
        reject(
          new HostRequestError("INVALID_DEADLINE", "not_started", operationId),
        );
        return;
      }
      timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new HostRequestError(
            "REQUEST_TIMEOUT",
            mutation ? "unknown" : "cancelled",
            operationId,
          ),
        );
      }, timeoutMs);
      timer.unref();
      onAbort = () => {
        this.pending.delete(id);
        reject(
          new HostRequestError(
            "REQUEST_CANCELLED",
            mutation ? "unknown" : "cancelled",
            operationId,
          ),
        );
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      try {
        socket.write(line, (error) => {
          if (error) {
            this.pending.delete(id);
            reject(error);
          }
        });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    }).finally(() => {
      if (timer) clearTimeout(timer);
      if (onAbort) options.signal?.removeEventListener("abort", onAbort);
      this.pending.delete(id);
      release();
    });
  }

  private onData(chunk: string): void {
    let start = 0;
    while (start < chunk.length) {
      const index = chunk.indexOf("\n", start);
      const fragment = chunk.slice(start, index < 0 ? chunk.length : index);
      this.bufferBytes += Buffer.byteLength(fragment, "utf8");
      if (this.bufferBytes > MAX_HOST_RESPONSE_BYTES) {
        this.buffer = "";
        this.bufferBytes = 0;
        this.socket?.destroy();
        return;
      }
      this.buffer += fragment;
      if (index < 0) return;
      const line = this.buffer;
      this.buffer = "";
      this.bufferBytes = 0;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!isRecord(parsed))
          throw new Error("Invalid Runtime Host response frame");
        const value = parsed as HostResponse;
        if (value.event) this.consumeEvent(value.event);
        if (value.id) {
          const pending = this.pending.get(value.id);
          if (pending) {
            if (
              pending.method === "snapshot" &&
              value.ok === true &&
              isSnapshotResult(value.result)
            ) {
              const epoch = (value.result as unknown as { hostEpoch?: string })
                .hostEpoch;
              if (epoch && epoch !== this.hostEpoch) {
                this.hostEpoch = epoch;
                this.lastSequence = 0;
                this.seenEventIds.clear();
              }
              for (const event of value.result.events) this.consumeEvent(event);
            }
            this.pending.delete(value.id);
            if (typeof value.ok !== "boolean") {
              pending.reject(new Error("Invalid Runtime Host response status"));
            } else if (value.ok) {
              pending.resolve(value.result);
            } else {
              const message =
                typeof value.error === "string"
                  ? value.error
                  : "Host request failed";
              const metadata = {
                code: value.errorCode ?? "REQUEST_FAILED",
                outcome: value.outcome ?? "unknown",
                operationId: value.operationId,
              };
              const suffix =
                value.errorCode || value.outcome || value.operationId
                  ? "\n[TSUNAMI_REQUEST:" + JSON.stringify(metadata) + "]"
                  : "";
              pending.reject(
                Object.assign(new Error(message + suffix), metadata),
              );
            }
          }
        }
      } catch {
        this.socket?.destroy();
        return;
      }
      if (!this.socket || this.socket.destroyed) return;
      start = index + 1;
    }
  }

  private consumeEvent(event: RunEvent): void {
    if (!isRunEvent(event)) return;
    if (this.seenEventIds.has(event.eventId)) return;
    if (event.sequence <= this.lastSequence) return;
    this.seenEventIds.add(event.eventId);
    if (this.seenEventIds.size > 10_000) {
      const first = this.seenEventIds.values().next().value as
        | string
        | undefined;
      if (first) this.seenEventIds.delete(first);
    }
    this.lastSequence = event.sequence;
    this.persistCursor(event.sequence);
    for (const listener of this.listeners) {
      try {
        void Promise.resolve(listener(event)).catch(() => undefined);
      } catch {
        // A subscriber failure must not break IPC replay or other subscribers.
      }
    }
  }

  private async loadCursor(): Promise<void> {
    if (this.cursorLoaded) return;
    this.cursorLoaded = true;
    try {
      const target = this.cursorPath();
      const stat = await fs.stat(target);
      if (!stat.isFile() || stat.size > 4096) return;
      const handle = await fs.open(target, "r");
      let raw: string;
      try {
        if (!(await handle.stat()).isFile()) return;
        const buffer = Buffer.alloc(4097);
        let used = 0;
        while (used < buffer.length) {
          const { bytesRead } = await handle.read(
            buffer,
            used,
            buffer.length - used,
            null,
          );
          if (!bytesRead) break;
          used += bytesRead;
        }
        if (used > 4096) return;
        raw = buffer.subarray(0, used).toString("utf8");
      } finally {
        await handle.close();
      }
      const value: unknown = JSON.parse(raw);
      if (
        isRecord(value) &&
        typeof value.sequence === "number" &&
        Number.isSafeInteger(value.sequence) &&
        value.sequence >= 0
      )
        this.lastSequence = value.sequence;
    } catch {
      /* A new UI profile starts at sequence zero. */
    }
  }

  private persistCursor(sequence: number): void {
    this.queuedCursor = sequence;
    if (this.cursorWriting) return;
    this.cursorWriting = true;
    this.cursorWrite = Promise.resolve().then(async () => {
      try {
        while (this.queuedCursor !== undefined) {
          const latest = this.queuedCursor;
          const generation = this.cursorGeneration;
          this.queuedCursor = undefined;
          const target = this.cursorPath();
          const temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
          try {
            await fs.mkdir(this.dataDir, { recursive: true });
            await fs.writeFile(
              temp,
              `${JSON.stringify({ sequence: latest })}\n`,
              "utf8",
            );
            if (generation === this.cursorGeneration && !this.explicitlyClosed)
              fsSync.renameSync(temp, target);
          } catch {
            // Cursor persistence is best effort; the Host remains the replay source.
          } finally {
            await fs.rm(temp, { force: true }).catch(() => undefined);
          }
        }
      } finally {
        this.cursorWriting = false;
      }
    });
  }

  private cursorPath(): string {
    return path.join(this.dataDir, "host-client.cursor.json");
  }
}

/** Never terminate a PID from discovery metadata merely to open another window. */
export async function connectOrLaunchHost(
  dataDir: string,
  launch: () => void | Promise<void>,
): Promise<void> {
  try {
    await waitForHost(dataDir, 300);
    return;
  } catch {
    // Only a successful endpoint/token handshake qualifies a Host for reuse.
  }
  await launch();
  await waitForHost(dataDir, 20000);
}

export async function waitForHost(
  dataDir: string,
  timeoutMs = 15_000,
): Promise<void> {
  const endpoint = endpointFor(dataDir);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const info = await readHostInfo(dataDir);
    if (info && info.endpoint === endpoint && (await probeHost(info))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Timed out waiting for Runtime Host");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRunEvent(value: unknown): value is RunEvent {
  if (!isRecord(value)) return false;
  return (
    typeof value.eventId === "string" &&
    typeof value.sequence === "number" &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence > 0 &&
    typeof value.timestamp === "string" &&
    typeof value.type === "string" &&
    value.schemaVersion === 1 &&
    isRecord(value.payload)
  );
}

function isSnapshotResult(value: unknown): value is { events: RunEvent[] } {
  return (
    isRecord(value) &&
    Array.isArray(value.events) &&
    value.events.every((event) => isRunEvent(event))
  );
}
