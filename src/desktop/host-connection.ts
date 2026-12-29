import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { HOST_ALREADY_RUNNING } from "../runtime/host-start-lock.js";
import type {
  HostConnectionState,
  HostMethod,
  RunEvent,
} from "../shared/contracts.js";
import {
  HostRequestError,
  type HostRequestOptions,
  isReadOnlyRequest,
} from "../shared/request-policy.js";
import {
  connectOrLaunchHost,
  HostClient,
  HostUnreachableError,
  type LaunchedHost,
  RequestLimitError,
  untilAborted,
} from "./host-client.js";
import { hostProcesses, isAlive } from "./host-process.js";

/** Pauses before another attempt. When they are used up, the app gives up. */
const RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000] as const;
/** A connection that held this long worked; failures before it no longer count. */
const STABLE_MS = 60_000;
/** The Host itself gives the scientific kernel up to 13 seconds to finish what it writes. */
const STOP_TIMEOUT_MS = 20_000;
/** Pauses of several seconds are normal while the Host imports papers on a busy computer. */
const UNRESPONSIVE_MS = 20_000;
/** How often a connected Host is asked whether it still answers. */
const CHECK_MS = 5_000;

/** A Host is running, but it does not answer. */
class HostUnresponsiveError extends Error {}

/**
 * Keeps the app connected to the Runtime Host and starts a new Host when it is
 * gone. Requests made in the meantime wait for it. A request that the old Host
 * may have received is never sent again: it fails, and what became of it can be
 * looked up by its operation ID.
 */
export class HostConnection {
  private readonly client: HostClient;
  private readonly stateListeners = new Set<
    (state: HostConnectionState) => void
  >();
  private readonly closing = new AbortController();
  private current: HostConnectionState = { state: "connecting" };
  private restoring?: Promise<void>;
  private launched?: LaunchedHost;
  private connectedAt = 0;
  /** Failed attempts and short-lived connections in a row. */
  private failures = 0;

  constructor(
    private readonly dataDir: string,
    private readonly launch: () => Promise<LaunchedHost>,
    private readonly log: (text: string) => void,
    /** The end of the Host before. Until then everybody waits. */
    private readonly previous?: Promise<void>,
  ) {
    this.client = new HostClient(dataDir);
    this.client.onDisconnect(() => {
      // Lost while connecting: that attempt fails and is repeated anyway.
      if (this.restoring) return;
      const lasted = Date.now() - this.connectedAt;
      this.failures = lasted < STABLE_MS ? this.failures + 1 : 0;
      this.log(`lost the connection to Host process ${this.client.hostPid}`);
      void this.connect().catch(() => undefined);
    });
  }

  get state(): HostConnectionState {
    return this.current;
  }

  /** The installed build that the Host was started from; old ones do not say. */
  get hostBuild(): string | undefined {
    return this.client.hostBuild;
  }

  onState(listener: (state: HostConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onEvent(listener: (event: RunEvent) => void): () => void {
    return this.client.onEvent(listener);
  }

  /** Connects, starting the Host if none is running. */
  connect(): Promise<void> {
    return this.share(() => this.restore());
  }

  /** The user asks for another round after the app has given up. */
  async retry(): Promise<void> {
    await this.restoring?.catch(() => undefined);
    if (this.client.connected) return;
    this.failures = 0;
    await this.connect();
  }

  async request(
    method: HostMethod,
    params?: Record<string, unknown>,
    options: HostRequestOptions = {},
  ): Promise<unknown> {
    // The same ID every time: the Host runs an operation it knows only once.
    const operationId = isReadOnlyRequest(method)
      ? undefined
      : (options.operationId ??
        (typeof params?.operationId === "string"
          ? params.operationId
          : crypto.randomUUID()));
    const sent = { ...options, operationId };
    let waited = false;
    for (;;) {
      if (!this.client.connected) {
        await this.available(sent);
        waited = true;
      }
      try {
        return await this.client.request(method, params, sent);
      } catch (error) {
        // Everything that waited is sent at once, more than the Host takes.
        if (waited && error instanceof RequestLimitError) await sleep(50);
        else if (
          error instanceof HostRequestError &&
          error.code === "REQUEST_DISCONNECTED" &&
          error.outcome === "cancelled" &&
          isReadOnlyRequest(method)
        ) {
          // A read-only call raced a Windows named-pipe close after Host crash; wait for reconnect.
          await sleep(20);
        } else if (!(error instanceof HostUnreachableError)) throw error;
      }
    }
  }

  /** Ends the Host and all its work. It is not started again. */
  async stopHost(): Promise<void> {
    this.closing.abort();
    await this.endHost();
    this.client.close();
  }

  /**
   * Ends the Host and its work; a new one starts as after every other end.
   * Without a process that is the Host for certain, nothing happens.
   */
  async restartHost(): Promise<boolean> {
    // The attempts that this Host has spoiled do not count against the next one.
    this.failures = 0;
    if (!(await this.endHost())) return false;
    this.setState({ state: "connecting" });
    await this.retry();
    return true;
  }

  private async endHost(): Promise<boolean> {
    const pids = await this.knownHosts();
    if (!pids.length) {
      this.log("no process is the Host for certain, so none is ended");
      return false;
    }
    await Promise.all(
      pids.map(async (pid) => {
        this.log(`stopping Host process ${pid} because the user asked for it`);
        if (process.platform === "win32") {
          let asked = false;
          if (this.client.connected && this.client.hostPid === pid) {
            asked = true;
            void this.client
              .request("shutdownHost", {}, { timeoutMs: 2_000 })
              .catch(() => {
                if (this.launched?.pid === pid) this.launched.requestStop?.();
              });
          } else if (this.launched?.pid === pid && this.launched.requestStop) {
            asked = true;
            this.launched.requestStop();
          }
          if (asked && (await waitForExit(pid, STOP_TIMEOUT_MS))) return;
        } else if (await endProcess(pid, "SIGTERM")) {
          return;
        }
        this.log(`Host process ${pid} did not stop and is ended by force`);
        await endProcess(pid, "SIGKILL");
      }),
    );
    return true;
  }

  /**
   * The processes that are the Host of this data for certain: the one this app
   * started, and those that their command line tells. The process number in
   * host.json proves nothing, also while the Host that wrote it answers.
   */
  private async knownHosts(): Promise<number[]> {
    const pids = new Set(await hostProcesses(this.dataDir));
    if (this.launched?.pid && !this.launched.ended) pids.add(this.launched.pid);
    // Windows has no ps. There the word of the Host that is connected has to do.
    const said = this.client.hostPid;
    if (process.platform === "win32" && this.client.connected && said)
      pids.add(said);
    return [...pids];
  }

  close(): void {
    this.closing.abort();
    this.client.close();
  }

  /** Everybody who needs a connection waits for the same attempt. */
  private share(attempt: () => Promise<void>): Promise<void> {
    this.restoring ??= attempt().finally(() => {
      this.restoring = undefined;
    });
    return this.restoring;
  }

  private async available(options: HostRequestOptions): Promise<void> {
    try {
      // After giving up, a request starts no Host, but it uses one that is back.
      await untilAborted(
        this.current.state === "failed"
          ? this.share(() => this.join())
          : this.connect(),
        options,
      );
    } catch (error) {
      if (error instanceof HostRequestError) throw error;
      const metadata = {
        code: "HOST_UNAVAILABLE",
        outcome: "not_started",
        operationId: options.operationId,
      };
      throw Object.assign(
        new Error(
          `Runtime Host is not available: ${this.current.reason ?? "the app is closing"}\n[TSUNAMI_REQUEST:${JSON.stringify(metadata)}]`,
        ),
        metadata,
      );
    }
  }

  private async restore(): Promise<void> {
    this.closing.signal.throwIfAborted();
    // Asking a Host that hangs once more is no news.
    if (this.current.state !== "unresponsive")
      this.setState({ state: "connecting" });
    await this.previous;
    const started = Date.now();
    let reason: string | undefined;
    let unresponsive = false;
    while (this.failures <= RETRY_DELAYS_MS.length) {
      if (this.failures) await this.pause(RETRY_DELAYS_MS[this.failures - 1]!);
      try {
        await this.attempt();
        return;
      } catch (error) {
        this.closing.signal.throwIfAborted();
        reason = error instanceof Error ? error.message : String(error);
        this.log(`no connection to the Host: ${reason}`);
        unresponsive = error instanceof HostUnresponsiveError;
        if (unresponsive && Date.now() - started < UNRESPONSIVE_MS) {
          // No failure yet: one that is stopping turns everybody away at once.
          await this.pause(RETRY_DELAYS_MS[1]);
          continue;
        }
        this.failures++;
        if (unresponsive) await this.setUnresponsive(reason);
      }
    }
    if (unresponsive) {
      // It may answer again, or end, so the next request gets another round.
      this.failures = 0;
      await this.setUnresponsive(reason);
      throw new Error(reason);
    }
    if (!reason) {
      // It was lost soon after every start. How it ended is known a moment later.
      await this.pause(RETRY_DELAYS_MS[0]!);
      const ended = this.launched?.ended;
      reason = ended
        ? `it ended again soon after every start (${ended})`
        : "the connection was lost repeatedly";
    }
    this.log(`gave up until the user asks for another try: ${reason}`);
    this.setState({ state: "failed", reason });
    throw new Error(reason);
  }

  private async pause(ms: number): Promise<void> {
    await sleep(ms, undefined, { signal: this.closing.signal });
  }

  private async attempt(): Promise<void> {
    try {
      await this.join();
      return;
    } catch (error) {
      if (!(error instanceof HostUnreachableError)) {
        // It may still be finishing its work or be held up. A second Host on
        // the same data would do harm.
        const message = error instanceof Error ? error.message : String(error);
        throw new HostUnresponsiveError(
          `the Host is running but does not answer (${message})`,
        );
      }
      // That is no proof that none is running: a Host that hangs refuses
      // connections once its queue is full, and host.json can be lost.
      this.log(`the Host cannot be reached (${error.message})`);
      // The message about a Host that hangs stays until that process has ended.
      if (this.current.pid !== undefined && !isAlive(this.current.pid))
        this.setState({ state: "connecting" });
    }
    let host: LaunchedHost | undefined;
    await connectOrLaunchHost(this.dataDir, async () => {
      this.closing.signal.throwIfAborted();
      host = await this.livingHost();
      return host;
    }).catch((error) => {
      if (host && !host.ended)
        throw new HostUnresponsiveError(
          `Host process ${host.pid} is running but cannot be reached (${error.message})`,
        );
      if (host?.ended === HOST_ALREADY_RUNNING)
        throw new HostUnresponsiveError(
          `a Host is running but cannot be reached or identified (${error.message})`,
        );
      throw error;
    });
    await this.join();
  }

  /** A Host that is alive gets more time instead of company; without one, a new one starts. */
  private async livingHost(): Promise<LaunchedHost> {
    if (this.launched && !this.launched.ended) return this.launched;
    const [pid] = await hostProcesses(this.dataDir);
    if (pid)
      return {
        pid,
        get ended() {
          return isAlive(pid) ? undefined : "the Host ended";
        },
      };
    this.closing.signal.throwIfAborted();
    this.launched = await this.launch();
    this.log(`started Host process ${this.launched.pid}`);
    return this.launched;
  }

  /** Connects to a Host that is already running. */
  private async join(): Promise<void> {
    this.closing.signal.throwIfAborted();
    await this.client.connect();
    this.connectedAt = Date.now();
    this.log(`connected to Host process ${this.client.hostPid}`);
    this.setState({ state: "connected" });
    void this.watch(this.connectedAt);
  }

  /** A Host that hangs keeps its connection, so it is asked again and again. */
  private async watch(connectedAt: number): Promise<void> {
    const over = () =>
      this.connectedAt !== connectedAt || !this.client.connected;
    for (;;) {
      await sleep(CHECK_MS, undefined, { ref: false });
      if (over()) return;
      const asked = Date.now();
      try {
        await this.client.request(
          "hostStatus",
          {},
          { timeoutMs: UNRESPONSIVE_MS },
        );
      } catch (error) {
        // Too many answers are owed already; one of them will do.
        if (error instanceof RequestLimitError)
          await sleep(UNRESPONSIVE_MS, undefined, { ref: false });
      }
      if (over()) return;
      if (this.client.heardAt >= asked) this.setState({ state: "connected" });
      else {
        if (this.current.state === "connected")
          this.log(`Host process ${this.client.hostPid} does not answer`);
        await this.setUnresponsive(undefined, over);
      }
    }
  }

  /** Names the process only if it is the Host for certain. */
  private async setUnresponsive(
    reason?: string,
    over = () => false,
  ): Promise<void> {
    const [pid] = await this.knownHosts();
    if (!over()) this.setState({ state: "unresponsive", reason, pid });
  }

  private setState(state: HostConnectionState): void {
    if (this.closing.signal.aborted || isDeepStrictEqual(state, this.current))
      return;
    this.current = state;
    for (const listener of this.stateListeners) listener(state);
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  try {
    while (Date.now() - started < timeoutMs) {
      await sleep(50);
      process.kill(pid, 0);
    }
    return false;
  } catch {
    return true;
  }
}

/** Whether the process is gone within the time that a Host needs to stop. */
async function endProcess(
  pid: number,
  signal: NodeJS.Signals,
): Promise<boolean> {
  if (process.platform === "win32" && signal === "SIGKILL") {
    try {
      await promisify(execFile)("taskkill", ["/pid", String(pid), "/t", "/f"], {
        windowsHide: true,
        timeout: 10_000,
      });
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        return true;
      }
    }
    return await waitForExit(pid, STOP_TIMEOUT_MS);
  }
  try {
    process.kill(pid, signal);
    return await waitForExit(pid, STOP_TIMEOUT_MS);
  } catch {
    return true;
  }
}
