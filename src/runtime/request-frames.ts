export const MAX_HOST_REQUEST_BYTES = 36 * 1024 * 1024;
export const MAX_HOST_FRAME_FRAGMENTS = 65_536;
export const HOST_REQUEST_IDLE_TIMEOUT_MS = 15_000;
export const HOST_REQUEST_FRAME_TIMEOUT_MS = 60_000;

/** Bounded JSONL framing; complete frames are emitted without buffering later frames. */
export class RequestFrames {
  private parts: string[] = [];
  private bytes = 0;
  private failed = false;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private frameTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly maxBytes = MAX_HOST_REQUEST_BYTES,
    private readonly idleTimeoutMs = HOST_REQUEST_IDLE_TIMEOUT_MS,
  ) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
      throw new Error("Frame byte limit must be a positive safe integer");
    if (
      !Number.isSafeInteger(idleTimeoutMs) ||
      idleTimeoutMs < 1 ||
      idleTimeoutMs > 2_147_483_647
    )
      throw new Error(
        "Frame idle timeout must be an integer between 1 and 2147483647 milliseconds",
      );
  }

  get hasPartialFrame(): boolean {
    return this.bytes > 0;
  }

  push(
    chunk: string,
    emit: (line: string) => void,
    shouldContinue: () => boolean = () => true,
  ): void {
    if (this.failed) throw new Error("Request frame reader is closed");
    if (!shouldContinue()) return;
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf("\n", start);
      const part = chunk.slice(start, newline < 0 ? chunk.length : newline);
      this.bytes += Buffer.byteLength(part, "utf8");
      if (this.bytes > this.maxBytes) {
        this.clear();
        this.failed = true;
        throw new Error("Host request exceeds the frame byte limit");
      }
      if (part) {
        if (this.parts.length >= MAX_HOST_FRAME_FRAGMENTS) {
          this.close();
          throw new Error("Host request exceeds the frame fragment limit");
        }
        this.parts.push(part);
      }
      if (newline < 0) return;
      const line = this.parts.join("");
      this.clear();
      try {
        emit(line);
      } catch (error) {
        this.close();
        throw error;
      }
      if (this.failed || !shouldContinue()) return;
      start = newline + 1;
    }
  }

  /** Reset the per-frame idle timer after each fragment. */
  touch(onIdle: () => void): void {
    if (!this.hasPartialFrame || this.failed) {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
      return;
    }
    const expire = () => {
      this.clear();
      this.failed = true;
      onIdle();
    };
    if (!this.frameTimer) {
      this.frameTimer = setTimeout(expire, HOST_REQUEST_FRAME_TIMEOUT_MS);
      this.frameTimer.unref?.();
    }
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(expire, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  close(): void {
    this.clear();
    this.failed = true;
  }

  private clear(): void {
    if (this.frameTimer) clearTimeout(this.frameTimer);
    this.frameTimer = undefined;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.parts = [];
    this.bytes = 0;
  }
}
