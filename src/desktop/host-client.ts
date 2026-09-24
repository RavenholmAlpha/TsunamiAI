import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import {
  endpointFor,
  isHostMethod,
  probeHost,
  readHostInfo,
} from "../runtime/host.js";
import type { HostMethod, RunEvent } from "../shared/contracts.js";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface HostResponse {
  id?: string;
  ok?: boolean;
  result?: unknown;
  error?: string;
  event?: RunEvent;
}

/**
 * Small, line-delimited client for the Runtime Host. The Host is the source
 * of truth for events; this client only keeps a durable cursor and a bounded
 * de-duplication set so a UI reconnect cannot render an event twice.
 */
export class HostClient {
  private socket?: net.Socket;
  private info?: {
    endpoint: string;
    token: string;
    pid: number;
    version: string;
  };
  private buffer = "";
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(event: RunEvent) => void>();
  private readonly seenEventIds = new Set<string>();
  private connecting?: Promise<void>;
  private cursorLoaded = false;
  private lastSequence = 0;
  private cursorWrite: Promise<void> = Promise.resolve();
  private explicitlyClosed = false;

  constructor(private readonly dataDir: string) {}

  async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return;
    if (this.connecting) return this.connecting;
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
  ): Promise<unknown> {
    if (!isHostMethod(method)) throw new Error("Unsupported host method");
    if (params !== undefined && !isRecord(params))
      throw new Error("Invalid host params");
    await this.connect();
    return this.sendRequest(method, params);
  }

  onEvent(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.explicitlyClosed = true;
    this.socket?.destroy();
    this.socket = undefined;
    this.info = undefined;
    this.buffer = "";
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
    const info = await readHostInfo(this.dataDir);
    if (!info) throw new Error("Runtime Host is not running");
    this.info = info;
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const candidate = net.createConnection(info.endpoint);
      const onError = (error: Error) => {
        candidate.destroy();
        reject(error);
      };
      candidate.once("connect", () => {
        candidate.removeListener("error", onError);
        resolve(candidate);
      });
      candidate.once("error", onError);
    });
    if (this.explicitlyClosed) {
      socket.destroy();
      throw new Error("Runtime Host client is closed");
    }
    this.socket = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
    socket.on("close", () => {
      if (this.socket === socket) this.socket = undefined;
      for (const request of this.pending.values())
        request.reject(new Error("Runtime Host disconnected"));
      this.pending.clear();
      this.buffer = "";
    });
    socket.on("error", () => {
      /* the close handler rejects pending requests */
    });

    // The snapshot response carries all durable events after the last cursor.
    // It also provides an initial bounded replay for a brand new UI profile.
    await this.sendRequest("snapshot", {
      afterSequence: this.lastSequence,
      eventLimit: 1_000,
    });
  }

  private sendRequest(
    method: HostMethod,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    const socket = this.socket;
    const token = this.info?.token;
    if (!socket || socket.destroyed || !token)
      return Promise.reject(new Error("Runtime Host is not connected"));
    const id = crypto.randomUUID();
    const payload = { id, token, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      socket.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) {
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      try {
        const value = JSON.parse(line) as HostResponse;
        if (value.event) this.consumeEvent(value.event);
        if (isSnapshotResult(value.result))
          for (const event of value.result.events) this.consumeEvent(event);
        if (value.id) {
          const pending = this.pending.get(value.id);
          if (pending) {
            this.pending.delete(value.id);
            value.ok
              ? pending.resolve(value.result)
              : pending.reject(new Error(value.error ?? "Host request failed"));
          }
        }
      } catch {
        /* Ignore malformed lines; the request close reports failure. */
      }
      index = this.buffer.indexOf("\n");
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
    for (const listener of this.listeners) listener(event);
  }

  private async loadCursor(): Promise<void> {
    if (this.cursorLoaded) return;
    this.cursorLoaded = true;
    try {
      const raw = await fs.readFile(this.cursorPath(), "utf8");
      const value: unknown = JSON.parse(raw);
      if (
        isRecord(value) &&
        typeof value.sequence === "number" &&
        value.sequence >= 0
      )
        this.lastSequence = Math.floor(value.sequence);
    } catch {
      /* A new UI profile starts at sequence zero. */
    }
  }

  private persistCursor(sequence: number): void {
    this.cursorWrite = this.cursorWrite
      .catch(() => undefined)
      .then(async () => {
        await fs.mkdir(this.dataDir, { recursive: true });
        const target = this.cursorPath();
        const temp = `${target}.${process.pid}.tmp`;
        await fs.writeFile(temp, `${JSON.stringify({ sequence })}\n`, "utf8");
        await fs.rename(temp, target);
      });
  }

  private cursorPath(): string {
    return path.join(this.dataDir, "host-client.cursor.json");
  }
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
    Number.isInteger(value.sequence) &&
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
