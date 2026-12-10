import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { build } from "esbuild";
import { type Browser, chromium } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

let server: Server;
let browser: Browser;
let url: string;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["tests/pr-panel-race.fixture.tsx"],
    bundle: true,
    write: false,
    format: "esm",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const javascript = bundle.outputFiles[0]!.text;
  server = createServer((req, res) => {
    const script = req.url === "/fixture.js";
    res.setHeader("content-type", script ? "text/javascript" : "text/html");
    res.end(
      script
        ? javascript
        : '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ headless: true });
}, 30000);
afterAll(async () => {
  await browser?.close();
  if (server)
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

it("ignores late PR lists from the previously selected project", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    await page.getByRole("button", { name: "Project B", exact: true }).click();
    await page.getByRole("button", { name: "Resolve B list" }).click();
    await page.getByRole("button", { name: "#1 PR for B" }).waitFor();
    await page.getByRole("button", { name: "Resolve A list" }).click();
    expect(
      await page.getByRole("button", { name: "#1 PR for B" }).isVisible(),
    ).toBe(true);
    expect(
      await page.getByRole("button", { name: "#1 PR for A" }).count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});

it("restores project-specific drafts after navigation and reload without erasing newer edits", async () => {
  const page = await browser.newPage();
  page.setDefaultTimeout(1500);
  try {
    await page.goto(url);
    await page.getByLabel("Title", { exact: true }).fill("saved A");
    await page.getByLabel("Description", { exact: true }).fill("A description");
    await page.getByRole("button", { name: "Project B", exact: true }).click();
    await page.getByLabel("Title", { exact: true }).fill("saved B");
    await page.getByRole("button", { name: "Project A", exact: true }).click();
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe(
      "saved A",
    );
    await page.reload();
    expect(
      await page.getByLabel("Description", { exact: true }).inputValue(),
    ).toBe("A description");
    await page.getByRole("button", { name: "Create PR", exact: true }).click();
    await page.getByRole("button", { name: "Creating" }).waitFor();
    await page.getByLabel("Title", { exact: true }).fill("new A edit");
    await page.getByRole("button", { name: "Resolve A create" }).click();
    await page.reload();
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe(
      "new A edit",
    );
    await page.getByRole("button", { name: "Project B", exact: true }).click();
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe(
      "saved B",
    );
  } finally {
    await page.close();
  }
});

it("does not clear another project's draft or show an old creation result", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(url);
    await page.getByLabel("Title", { exact: true }).fill("A draft");
    await page.getByRole("button", { name: "Create PR", exact: true }).click();
    await page.getByRole("button", { name: "Creating" }).waitFor();
    await page.getByRole("button", { name: "Project B", exact: true }).click();
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe(
      "",
    );
    await page.getByLabel("Title", { exact: true }).fill("B draft");
    await page.getByRole("button", { name: "Resolve A create" }).click();
    expect(await page.getByLabel("Title", { exact: true }).inputValue()).toBe(
      "B draft",
    );
    expect(
      await page
        .getByText("https://example.test/created-A", { exact: true })
        .count(),
    ).toBe(0);
  } finally {
    await page.close();
  }
});
