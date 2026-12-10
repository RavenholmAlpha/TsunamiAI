import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { endpointFor, probeHost } from "../src/runtime/host.js";

it.each(["valid", "wrong-id", "missing-id", "oversized"] as const)(
  "checks probe response identity and size (%s)",
  async (mode) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-probe-bounds-"),
    );
    const endpoint = endpointFor(root);
    const sockets = new Set<net.Socket>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => sockets.delete(socket));
      socket.setEncoding("utf8");
      let input = "";
      socket.on("data", (chunk: string) => {
        input += chunk;
        if (!input.includes("\n")) return;
        const request = JSON.parse(input.split("\n")[0]!) as { id: string };
        if (mode === "oversized") {
          socket.write("x".repeat(4 * 1024 * 1024 + 1));
          return;
        }
        const response =
          JSON.stringify({
            ...(mode === "missing-id"
              ? {}
              : { id: mode === "valid" ? request.id : "unrelated" }),
            ok: true,
            result: { status: "ready" },
          }) + "\n";
        socket.write(response.slice(0, 5));
        socket.write(response.slice(5));
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(endpoint, resolve);
      });
      expect(
        await probeHost({
          endpoint,
          token: "fixture",
          pid: process.pid,
          version: "fixture",
        }),
      ).toBe(mode === "valid");
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
