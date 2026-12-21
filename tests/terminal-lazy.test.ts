import { createServer } from "node:http";
import path from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

it("loads xterm only after opening the terminal and keeps keyboard input working", async () => {
  const bundle = await build({
    entryPoints: ["tests/terminal-lazy.fixture.tsx"],
    bundle: true,
    write: false,
    splitting: true,
    format: "esm",
    outdir: "output/test-terminal-lazy",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const files = new Map(
    bundle.outputFiles.map((file) => [
      "/" + path.basename(file.path),
      file.text,
    ]),
  );
  const requested: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture").pathname;
    requested.push(url);
    if (url === "/") {
      res.setHeader("content-type", "text/html");
      res.end(
        '<html><head><link rel="stylesheet" href="/terminal-lazy.fixture.css"></head><body><div id="root"></div><script type="module" src="/terminal-lazy.fixture.js"></script></body></html>',
      );
      return;
    }
    const content = files.get(url);
    res.statusCode = content === undefined ? 404 : 200;
    res.setHeader(
      "content-type",
      url.endsWith(".css") ? "text/css" : "text/javascript",
    );
    res.end(content ?? "not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing fixture port");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}`);
    await page.getByRole("button", { name: "Toggle terminal" }).waitFor();
    expect(requested.some((url) => url.includes("terminal-runtime"))).toBe(
      false,
    );
    await page.getByRole("button", { name: "Toggle terminal" }).click();
    await page.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
    expect(requested.some((url) => url.includes("terminal-runtime"))).toBe(
      true,
    );
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("hello");
    await page.waitForFunction(
      () => document.getElementById("written")?.textContent === "hello",
    );
    await page.getByRole("button", { name: "Exit active terminal" }).click();
    await page.getByText("Terminal exited", { exact: true }).waitFor();
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type("blocked");
    expect(await page.locator("#written").innerText()).toBe("hello");
    await page.getByRole("button", { name: "Toggle terminal" }).click();
    expect(await page.locator(".xterm").count()).toBe(0);
    expect(await page.locator("#kills").innerText()).toBe("0");
    const switched = await browser.newPage();
    await switched.goto(`http://127.0.0.1:${address.port}/?delay=1`);
    await switched.getByRole("button", { name: "Toggle terminal" }).click();
    await switched.getByRole("button", { name: "Switch project B" }).click();
    await switched
      .locator(".xterm-helper-textarea")
      .waitFor({ state: "attached" });
    await switched.getByRole("button", { name: "Finish old startup" }).click();
    await switched.locator(".xterm-helper-textarea").focus();
    await switched.keyboard.type("b");
    await switched.waitForFunction(
      () => document.getElementById("written")?.textContent === "b",
    );
    expect(await switched.locator("#targets").innerText()).toBe(
      '["B-terminal"]',
    );
    expect(await switched.locator("#kills").innerText()).toBe("0");
    // The Host knows the terminal no longer, so the text has not arrived.
    const gone = await browser.newPage();
    await gone.goto(`http://127.0.0.1:${address.port}/?gone=1`);
    await gone.getByRole("button", { name: "Toggle terminal" }).click();
    await gone.locator(".xterm-helper-textarea").waitFor({ state: "attached" });
    expect(await gone.locator(".terminal-ended").count()).toBe(0);
    await gone.locator(".xterm-helper-textarea").focus();
    await gone.keyboard.type("x");
    await gone
      .locator(".terminal-ended")
      .getByText("This terminal has ended")
      .waitFor();
    const fallback = await browser.newPage();
    await fallback.route("**/*terminal-runtime*.js", (route) => route.abort());
    await fallback.goto(`http://127.0.0.1:${address.port}`);
    await fallback.getByRole("button", { name: "Toggle terminal" }).click();
    await fallback.locator(".terminal-input.fallback-visible").waitFor();
    await fallback.locator(".terminal-input textarea").fill("fallback-command");
    await fallback.locator(".terminal-input textarea").press("Enter");
    await fallback.waitForFunction(
      () =>
        document.getElementById("written")?.textContent ===
        "fallback-command\r\n",
    );
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 20000);
