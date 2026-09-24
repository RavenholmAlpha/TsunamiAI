import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { AttachmentService } from "../src/runtime/attachments.js";
import { BrowserManager } from "../src/runtime/browser.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("BrowserManager and AttachmentService", () => {
  it("drives a local page, captures diagnostics, and persists profile state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-browser-"));
    roots.push(root);
    let pageLoads = 0;
    const server = http.createServer((_request, response) => {
      pageLoads += 1;
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><title>Fixture</title>
        <label>Name <input id="name"></label>
        <button id="save" onclick="localStorage.setItem('saved', document.querySelector('#name').value)">Save</button>
        <script>console.error('fixture-console-error')</script>`);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/`;
    const browser = new BrowserManager({
      profileDir: path.join(root, "profile"),
      allowedOrigins: [`http://127.0.0.1:${address.port}`],
    });
    try {
      assert.equal((await browser.open(url)).ok, true);
      assert.equal(
        (
          await browser.action({
            action: "fill",
            selector: "#name",
            text: "TSUNAMI",
          })
        ).ok,
        true,
      );
      assert.equal(
        (await browser.action({ action: "click", selector: "#save" })).ok,
        true,
      );
      const snapshot = await browser.action({ action: "snapshot" });
      assert.equal(snapshot.ok, true);
      const value = snapshot.value as { text: string; consoleErrors: string[] };
      assert.match(value.text, /Save/);
      assert.ok(
        value.consoleErrors.some((item) =>
          item.includes("fixture-console-error"),
        ),
      );
      const screenshot = await browser.action({
        action: "screenshot",
        outputPath: path.join(root, "page.png"),
      });
      assert.equal(screenshot.ok, true);
      assert.equal(
        await fs.stat(path.join(root, "page.png")).then(() => true),
        true,
      );
      await browser.close();
      assert.equal((await browser.open(url)).ok, true);
      assert.ok(pageLoads >= 2);
    } finally {
      await browser.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("stores text attachments by hash and rejects tampered content", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-attachment-"),
    );
    roots.push(root);
    const source = path.join(root, "notes.md");
    await fs.writeFile(source, "attachment fixture\n", "utf8");
    const store = new RuntimeStore(path.join(root, "data"));
    const service = new AttachmentService(store, path.join(root, "data"));
    try {
      const saved = await service.save({ sourcePath: source });
      const read = await service.read(saved.id);
      assert.equal(read.kind, "text");
      assert.equal(read.text, "attachment fixture\n");
      await fs.writeFile(saved.path, "tampered", "utf8");
      await assert.rejects(service.read(saved.id), /hash/);
    } finally {
      store.close();
    }
  });
});
