import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { RuntimeHost, readHostInfo } from "../src/runtime/host.js";

it("keeps stopped metadata harmless and replaces it on the next authenticated start", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-host-restart-record-"),
  );
  const first = new RuntimeHost(root);
  const second = new RuntimeHost(root);
  let firstStopped = false;
  try {
    const oldInfo = await first.start();
    await first.stop();
    firstStopped = true;
    expect((await readHostInfo(root))?.token).toBe(oldInfo.token);

    const newInfo = await second.start();
    expect(newInfo.token).not.toBe(oldInfo.token);
    expect((await readHostInfo(root))?.token).toBe(newInfo.token);
    expect((await readHostInfo(root))?.token).toBe(newInfo.token);
  } finally {
    if (!firstStopped) await first.stop();
    await second.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
