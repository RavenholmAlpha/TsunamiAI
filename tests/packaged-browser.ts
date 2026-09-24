import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { HostClient, waitForHost } from "../src/desktop/host-client.js";

const executable = path.resolve("dist/smoke-install-final27/TSUNAMI.exe");
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "tsunami-packaged-browser-"),
);
const dataDir = path.join(root, "data");
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(
    "<title>TSUNAMI browser</title><button id=go>Go</button><script>console.error('fixture error')</script>",
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as { port: number }).port;
const host = spawn(executable, ["--host", `--data-dir=${dataDir}`], {
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: path.join(root, "empty-browser-cache"),
  },
});
const client = new HostClient(dataDir);
async function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return;
  await new Promise<void>((resolve) => {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.once("exit", () => resolve());
    killer.once("error", () => resolve());
  });
}
try {
  await waitForHost(dataDir, 20_000);
  const opened = (await client.request("browserOpen", {
    url: `http://127.0.0.1:${port}/`,
    headless: true,
  })) as { ok: boolean; error?: string; value?: { title?: string } };
  assert.equal(opened.ok, true, opened.error);
  const snapshot = (await client.request("browserAction", {
    action: "snapshot",
  })) as {
    ok: boolean;
    value?: { title?: string; consoleErrors?: string[] };
  };
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.value?.title, "TSUNAMI browser");
  assert.ok(
    snapshot.value?.consoleErrors?.some((message) =>
      message.includes("fixture error"),
    ),
  );
  await client.request("browserClose");
  console.log(
    JSON.stringify({
      ok: true,
      title: snapshot.value?.title,
      consoleErrors: snapshot.value?.consoleErrors?.length ?? 0,
    }),
  );
} finally {
  client.close();
  await killTree(host.pid);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}
