import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-packaged-host-"));
const exe = path.resolve(process.argv[2] ?? "dist/win-unpacked/TSUNAMI.exe");
let stderr = "";
let exitStatus = "still running";
const child = spawn(exe, ["--host", `--data-dir=${root}`], {
  windowsHide: true,
  stdio: ["ignore", "ignore", "pipe"],
});
child.stderr?.on("data", (chunk: Buffer) => {
  stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8_192);
});
child.once("exit", (code, signal) => {
  exitStatus = `exit code ${code ?? "none"}, signal ${signal ?? "none"}`;
});
try {
  let info: { endpoint: string; token: string } | undefined;
  const started = Date.now();
  while (
    !info &&
    exitStatus === "still running" &&
    Date.now() - started < 20_000
  ) {
    try {
      info = JSON.parse(
        await fs.readFile(path.join(root, "host.json"), "utf8"),
      ) as { endpoint: string; token: string };
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert(
    info,
    `packaged Host did not write host.json (${exitStatus})\n${stderr}`,
  );
  const response = await new Promise<{
    ok: boolean;
    result?: { vault?: { available?: boolean; message?: string } };
    error?: string;
  }>((resolve, reject) => {
    const socket = net.createConnection(info!.endpoint);
    let buffer = "";
    socket.once("error", reject);
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const index = buffer.indexOf("\n");
      if (index < 0) return;
      const value = JSON.parse(buffer.slice(0, index)) as {
        id?: string;
        ok: boolean;
        result?: { vault?: { available?: boolean; message?: string } };
        error?: string;
      };
      if (value.id === "check") {
        socket.destroy();
        resolve(value);
      }
    });
    socket.on("connect", () =>
      socket.write(
        `${JSON.stringify({ id: "check", token: info!.token, method: "hostStatus", params: {} })}\n`,
      ),
    );
  });
  assert.equal(response.ok, true, response.error);
  assert.equal(
    response.result?.vault?.available,
    true,
    response.result?.vault?.message,
  );
  console.log(JSON.stringify({ ok: true, vault: response.result?.vault }));
} finally {
  if (child.pid)
    spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
