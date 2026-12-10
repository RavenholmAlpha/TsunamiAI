import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { endpointFor, RuntimeHost } from "../src/runtime/host.js";
import { MAX_HOST_REQUEST_BYTES } from "../src/runtime/request-frames.js";

it("does not dispatch later coalesced frames after an oversized frame", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-frame-coalesced-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  await host.start();
  const { token } = JSON.parse(
    await fs.readFile(path.join(root, "host.json"), "utf8"),
  ) as { token: string };
  const socket = net.createConnection(endpointFor(root));
  socket.on("error", () => undefined);
  let dispatched = 0;
  const runtime = host as unknown as {
    dispatch(method: string, params: Record<string, unknown>): Promise<unknown>;
  };
  const original = runtime.dispatch.bind(host);
  const spy = vi
    .spyOn(runtime, "dispatch")
    .mockImplementation(async (method, params) => {
      dispatched++;
      return original(method, params);
    });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("socket did not connect")),
        3000,
      );
      socket.once("connect", () => {
        clearTimeout(timeout);
        resolve();
      });
      socket.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });
    let responses = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      responses += chunk;
    });
    socket.write(
      JSON.stringify({
        id: "control",
        token,
        method: "hostStatus",
        params: {},
      }) + "\n",
    );
    await vi.waitFor(() => expect(responses).toContain('"id":"control"'));
    expect(dispatched).toBe(1);
    dispatched = 0;
    const oversized = JSON.stringify({
      id: "large",
      token,
      method: "snapshot",
      params: { payload: "x".repeat(MAX_HOST_REQUEST_BYTES + 1) },
    });
    const later = JSON.stringify({
      id: "later",
      token,
      method: "snapshot",
      params: {},
    });
    socket.write(oversized + "\n" + later + "\n");
    await new Promise<void>((resolve) => socket.once("close", () => resolve()));
    expect(dispatched).toBe(0);
    expect(await client.request("hostStatus")).toBeTruthy();
  } finally {
    spy.mockRestore();
    socket.destroy();
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15000);
