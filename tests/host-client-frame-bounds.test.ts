import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { endpointFor, MAX_HOST_RESPONSE_BYTES } from "../src/runtime/host.js";

it("rejects malformed response status instead of treating truthy values as success", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-response-status-"),
  );
  const client = new HostClient(root);
  const state = client as unknown as {
    onData(chunk: string): void;
    pending: Map<
      string,
      {
        method: string;
        resolve(value: unknown): void;
        reject(error: Error): void;
      }
    >;
  };
  try {
    for (const ok of [undefined, null, "false", 1, {}, []]) {
      const resolve = vi.fn();
      const reject = vi.fn();
      state.pending.set("fixture", { method: "hostStatus", resolve, reject });
      state.onData(
        JSON.stringify({ id: "fixture", ok, result: "untrusted" }) + "\n",
      );
      expect(resolve).not.toHaveBeenCalled();
      expect(reject).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Invalid Runtime Host response status",
        }),
      );
      expect(state.pending.size).toBe(0);
    }
    const reject = vi.fn();
    state.pending.set("error", {
      method: "hostStatus",
      resolve: vi.fn(),
      reject,
    });
    state.onData(
      JSON.stringify({ id: "error", ok: false, error: { unexpected: true } }) +
        "\n",
    );
    expect(reject).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Host request failed" }),
    );
  } finally {
    client.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each([
  "unterminated",
  "complete",
  "coalesced",
  "malformed",
  "null",
  "array",
  "scalar",
] as const)(
  "bounds desktop response frames (%s)",
  async (mode) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-client-frame-"),
    );
    const endpoint = endpointFor(root);
    const sockets = new Set<net.Socket>();
    const client = new HostClient(root);
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
      socket.setEncoding("utf8");
      let input = "";
      socket.on("data", (chunk: string) => {
        input += chunk;
        let end: number;
        while ((end = input.indexOf("\n")) >= 0) {
          const request = JSON.parse(input.slice(0, end)) as {
            id: string;
            method: string;
          };
          input = input.slice(end + 1);
          if (request.method === "snapshot") {
            socket.write(
              JSON.stringify({ id: request.id, ok: true, result: {} }) + "\n",
            );
          } else if (mode === "coalesced") {
            const ignored =
              JSON.stringify({
                ignored: "x".repeat(MAX_HOST_RESPONSE_BYTES / 2 + 100),
              }) + "\n";
            socket.write(
              ignored +
                ignored +
                JSON.stringify({
                  id: request.id,
                  ok: true,
                  result: "accepted",
                }) +
                "\n",
            );
          } else if (["malformed", "null", "array", "scalar"].includes(mode)) {
            const bad =
              mode === "malformed"
                ? "{bad json}"
                : mode === "null"
                  ? "null"
                  : mode === "array"
                    ? "[]"
                    : "42";
            socket.write(
              bad +
                "\n" +
                JSON.stringify({
                  id: request.id,
                  ok: true,
                  result: "must not be accepted",
                }) +
                "\n",
            );
          } else {
            socket.write(
              "x".repeat(MAX_HOST_RESPONSE_BYTES + 1) +
                (mode === "complete" ? "\n" : ""),
            );
          }
        }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(endpoint, resolve);
      });
      await fs.writeFile(
        path.join(root, "host.json"),
        JSON.stringify({
          endpoint,
          token: "fixture",
          pid: process.pid,
          version: "fixture",
        }),
      );
      if (mode === "coalesced")
        await expect(client.request("hostStatus")).resolves.toBe("accepted");
      else
        await expect(client.request("hostStatus")).rejects.toThrow(
          /disconnected/,
        );
      expect(
        (client as unknown as { pending: Map<string, unknown> }).pending.size,
      ).toBe(0);
    } finally {
      client.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  15000,
);
