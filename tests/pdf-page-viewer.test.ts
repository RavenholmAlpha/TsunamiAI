import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  _electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";

/** The Chromium of Electron is older than the one that the other tests of the interface use. */
let server: ViteDevServer;
let app: ElectronApplication;
let page: Page;
let root: string;

beforeAll(async () => {
  server = await createServer({
    server: { host: "127.0.0.1", port: 0, strictPort: false },
    logLevel: "error",
    plugins: [
      {
        name: "narrow-empty-page",
        configureServer({ middlewares, transformIndexHtml }) {
          middlewares.use("/narrow", async (_request, response) => {
            const html = "<!doctype html><body style='width: 300px'></body>";
            response.setHeader("content-type", "text/html");
            response.end(await transformIndexHtml("/narrow", html));
          });
        },
      },
    ],
  });
  await server.listen();
  const { port } = server.httpServer?.address() as AddressInfo;
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-pdf-"));
  const main = path.join(root, "main.cjs");
  await fs.writeFile(
    main,
    `const { app, BrowserWindow } = require("electron");
     app.dock?.hide();
     app.setPath("userData", __dirname);
     app.whenReady().then(() => new BrowserWindow({ show: false }).loadURL("http://127.0.0.1:${port}/narrow"));`,
  );
  app = await _electron.launch({ args: [main, "--use-mock-keychain"] });
  page = await app.firstWindow();
}, 60_000);

afterAll(async () => {
  await app?.close();
  await server?.close();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A document whose second page has this drawing. */
function pdf(drawing: string, ...objects: string[]): string {
  const all = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /XObject << /Scan 6 0 R >> >> >>",
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
    ...objects,
  ];
  let text = "%PDF-1.4\n";
  const offsets = all.map((object, n) => {
    const offset = text.length;
    text += `${n + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = text.length;
  text += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(text, "latin1").toString("base64");
}

/** A black page, compressed in the way of a scanner or a fax. */
const SCAN = `<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /BitsPerComponent 1
/ColorSpace /DeviceGray /Decode [1 0] /Filter [/ASCIIHexDecode /CCITTFaxDecode]
/DecodeParms [null << /K -1 /Columns 8 /Rows 8 >>] /Length 9 >>
stream
FF001001>
endstream`;

async function open(base64: string) {
  await page.goto(new URL("/narrow", page.url()).href);
  const fixturePath = path
    .resolve("tests/pdf-page-viewer.fixture.tsx")
    .replaceAll("\\", "/")
    .replace(/^\/+/, "");
  await page.evaluate(
    `import("/@fs/${fixturePath}")
       .then(({ show }) => show("${base64}"))`,
  );
  const canvas = page.locator("canvas");
  const problem = page.locator("[role=alert]");
  await canvas.or(problem).first().waitFor();
  expect(await problem.allTextContents()).toEqual([]);
  return canvas;
}

const colour = (canvas: Locator) =>
  canvas.evaluate((node: HTMLCanvasElement) => [
    ...(node.getContext("2d")?.getImageData(9, 9, 1, 1).data ?? []),
  ]);

it("draws a page of a paper, all of which can be reached in a narrow panel", async () => {
  const canvas = await open(pdf("0 0 1 rg 0 0 612 792 re f"));
  await expect.poll(() => colour(canvas)).toEqual([0, 0, 255, 255]);
  const hidden = await canvas.evaluate((node) => {
    const view = node.parentElement as HTMLElement;
    view.scrollLeft = 0;
    return (
      view.getBoundingClientRect().left - node.getBoundingClientRect().left
    );
  });
  expect(hidden).toBeLessThanOrEqual(0);
}, 60_000);

it("draws a page that was scanned", async () => {
  const canvas = await open(pdf("612 0 0 792 0 0 cm /Scan Do", SCAN));
  await expect.poll(() => colour(canvas)).toEqual([0, 0, 0, 255]);
}, 60_000);
