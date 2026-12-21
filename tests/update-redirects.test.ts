import { afterEach, expect, it, vi } from "vitest";
import { readUrl } from "../src/runtime/update-manager.js";

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
  "cancels rejected HTTP response bodies (cleanup fails=%s)",
  async (cleanupFails) => {
    const cancel = vi.fn(() => {
      if (cleanupFails) throw new Error("fixture cancel failure");
    });
    const stream = new ReadableStream<Uint8Array>({ cancel });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(stream, { status: 503 })),
    );
    await expect(readUrl("https://updates.example/artifact")).rejects.toThrow(
      "Update request failed with HTTP 503",
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  },
);

it.each(["headers", "body"] as const)(
  "aborts stalled update %s and clears its deadline",
  async (phase) => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const fetch = vi.fn(async (_url: URL, options: RequestInit) => {
        const signal = options.signal as AbortSignal;
        signals.push(signal);
        if (signals.length === 1)
          return new Response(null, {
            status: 302,
            headers: { location: "/next" },
          });
        if (phase === "headers")
          return new Promise<Response>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            }),
          );
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              signal.addEventListener(
                "abort",
                () => controller.error(signal.reason),
                { once: true },
              );
            },
          }),
        );
      });
      vi.stubGlobal("fetch", fetch);
      const pending = readUrl("https://updates.example/start", 1024, 50);
      const rejected = expect(pending).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(50);
      await rejected;
      expect(signals).toHaveLength(2);
      expect(signals[0]).toBe(signals[1]);
      expect(signals[0]?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("accepts an installer of the size of the Mac disk image", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response("disk image", {
          headers: { "content-length": String(600 * 1024 * 1024) },
        }),
    ),
  );
  expect(await readUrl("https://updates.example/artifact")).toEqual(
    Buffer.from("disk image"),
  );
});

it("lets a slow but steady download take longer than the time limit", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: URL, options: RequestInit) => {
        const signal = options.signal as AbortSignal;
        let sent = 0;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              signal.addEventListener("abort", () =>
                controller.error(signal.reason),
              );
            },
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              controller.enqueue(Buffer.from(String(sent++)));
              if (sent === 5) controller.close();
            },
          }),
        );
      }),
    );
    const pending = readUrl("https://updates.example/slow", 1024, 50);
    const received = expect(pending).resolves.toEqual(Buffer.from("01234"));
    await vi.advanceTimersByTimeAsync(400);
    await received;
  } finally {
    vi.useRealTimers();
  }
});

it("bounds response bytes even when Content-Length understates them", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(5));
    },
    cancel,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response(stream, { headers: { "content-length": "1" } }),
    ),
  );
  await expect(readUrl("https://updates.example/artifact", 4)).rejects.toThrow(
    /byte limit/,
  );
  expect(cancel).toHaveBeenCalledTimes(1);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("1234")),
  );
  expect(await readUrl("https://updates.example/artifact", 4)).toEqual(
    Buffer.from("1234"),
  );
});

it("rejects declared oversize before consuming the response", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ cancel });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(stream, { headers: { "content-length": "100" } }),
    ),
  );
  await expect(readUrl("https://updates.example/artifact", 4)).rejects.toThrow(
    /byte limit/,
  );
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("rejects invalid size limits before issuing a request", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const limit of [0, -1, NaN, Infinity, 1.5])
    await expect(
      readUrl("https://updates.example/artifact", limit),
    ).rejects.toThrow(RangeError);
  expect(fetch).not.toHaveBeenCalled();
});

it("validates redirect destinations before fetching them", async () => {
  const fetch = vi.fn(
    async () =>
      new Response("redirect", {
        status: 302,
        headers: { location: "http://remote.example/update.exe" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(readUrl("https://updates.example/start")).rejects.toThrow(
    /must use https/,
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(new URL("https://updates.example/start"), {
    redirect: "manual",
    signal: expect.any(AbortSignal),
  });
});

it("follows permitted relative redirects and returns exact content", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, { status: 307, headers: { location: "/artifact" } }),
    )
    .mockResolvedValueOnce(new Response("installer bytes"));
  vi.stubGlobal("fetch", fetch);
  expect(await readUrl("https://updates.example/start")).toEqual(
    Buffer.from("installer bytes"),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    new URL("https://updates.example/artifact"),
    { redirect: "manual", signal: expect.any(AbortSignal) },
  );
});

it("rejects redirect loops and missing locations", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(null, { status: 302, headers: { location: "/loop" } }),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(readUrl("https://updates.example/loop")).rejects.toThrow(
    /redirect limit/,
  );
  expect(fetch).toHaveBeenCalledTimes(6);
  fetch.mockResolvedValueOnce(new Response(null, { status: 302 }));
  await expect(readUrl("https://updates.example/start")).rejects.toThrow(
    /missing Location/,
  );
});
