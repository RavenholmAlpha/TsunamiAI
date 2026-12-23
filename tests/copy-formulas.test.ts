import os from "node:os";
import { build } from "esbuild";
import katex from "katex";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileSolveReportToHtml } from "../src/runtime/sci/sci-report-compiler.js";
import { copyFormulasAsTex } from "../src/shared/copy-formulas.js";
import type { SciSolveReport } from "../src/shared/sci-report-contracts.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 30_000);
afterAll(() => browser?.close());

/** What a copy of the selection puts on the clipboard. The event is synthetic: the real clipboard stays as it is. */
async function copied(page: Page) {
  return page.evaluate(() => {
    const event = new ClipboardEvent("copy", {
      clipboardData: new DataTransfer(),
      bubbles: true,
      cancelable: true,
    });
    const target = document.getSelection()?.anchorNode?.parentElement;
    (target ?? document.body).dispatchEvent(event);
    return {
      handled: event.defaultPrevented,
      text: event.clipboardData!.getData("text/plain"),
      html: event.clipboardData!.getData("text/html"),
      left: document.body.children.length,
    };
  });
}

async function openMessage() {
  const bundle = await build({
    entryPoints: ["tests/copy-formulas.fixture.tsx"],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const page = await browser.newPage();
  await page.setContent('<!doctype html><div id="root"></div>');
  await page.addStyleTag({ path: "node_modules/katex/dist/katex.min.css" });
  await page.addStyleTag({ path: "src/renderer/sci/sci.css" });
  await page.addScriptTag({ content: bundle.outputFiles[0]!.text });
  await page.locator(".katex").first().waitFor();
  return page;
}

it("copies formulas as LaTeX and keeps the paragraphs apart", async () => {
  const page = await openMessage();
  const children = await page.evaluate(() => document.body.children.length);
  await page.evaluate(() =>
    document
      .getSelection()!
      .selectAllChildren(document.getElementById("root")!),
  );
  const { handled, text, html, left } = await copied(page);
  expect(handled).toBe(true);
  expect(text).toBe(
    String.raw`设 $\frac{a^2}{b}$ 为振幅，于是

$$\int_0^1 x\,dx = \tfrac12$$

能级 $E_n$
动量

没有公式的一段：

$$E = mc^2$$`,
  );
  // Programs that take formatted text get the same formulas.
  expect(html).toMatch(/<strong[^>]*>于是<\/strong>/);
  expect(html).toContain(String.raw`$\frac{a^2}{b}$`);
  expect(html).not.toMatch(/katex|<math|<button/);
  expect(left).toBe(children);
}, 30_000);

it("takes a formula whole when the selection begins or ends within it", async () => {
  const page = await openMessage();
  await page.evaluate(() => {
    const [first, second] = [...document.querySelectorAll(".katex-html")];
    const character = (formula: Element, text: string) => {
      const texts = document.createTreeWalker(formula, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()?.textContent !== text);
      return texts.currentNode;
    };
    document
      .getSelection()!
      .setBaseAndExtent(character(first!, "b"), 0, character(second!, "∫"), 1);
  });
  expect((await copied(page)).text).toBe(
    String.raw`$\frac{a^2}{b}$ 为振幅，于是

$$\int_0^1 x\,dx = \tfrac12$$`,
  );
}, 30_000);

it("leaves out a formula of which nothing is selected", async () => {
  const page = await openMessage();
  const paragraph = page.locator("p", { hasText: "没有公式的一段" });
  const box = (await paragraph.boundingBox())!;
  await page.mouse.click(box.x + 5, box.y + 5, { clickCount: 3 });
  // The selection of a triple click ends within the formula below, before its first character.
  expect(
    await page.evaluate(() => {
      const { endContainer: end } = document.getSelection()!.getRangeAt(0);
      return !!(end.parentElement ?? (end as Element)).closest(".katex");
    }),
  ).toBe(true);
  // Left to the browser, the copy would have the MathML that stands before this character.
  const { handled, text, html } = await copied(page);
  expect({ handled, text }).toEqual({
    handled: true,
    text: "没有公式的一段：",
  });
  expect(html).not.toMatch(/<math|annotation/);

  await page.evaluate(() => {
    const formula = document.querySelector(".katex-html")!;
    const texts = document.createTreeWalker(formula, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) texts.currentNode;
    const end = texts.currentNode as Text;
    const list = document.querySelector("ul")!;
    document.getSelection()!.setBaseAndExtent(end, end.length, list, 0);
  });
  expect((await copied(page)).text).toBe(
    String.raw`为振幅，于是

$$\int_0^1 x\,dx = \tfrac12$$`,
  );
}, 30_000);

describe("the text around the formulas", () => {
  const tex = (source: string) => katex.renderToString(source);
  async function openPage(css: string, body: string) {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><style>${css}</style>${body}`);
    await page.addStyleTag({ path: "node_modules/katex/dist/katex.min.css" });
    await page.addScriptTag({
      content: `document.addEventListener("copy", ${copyFormulasAsTex.toString()});`,
    });
    return page;
  }
  const select = (page: Page, selector: string) =>
    page.evaluate(
      (selector) =>
        document
          .getSelection()!
          .selectAllChildren(document.querySelector(selector)!),
      selector,
    );

  it("is what the browser itself copies", async () => {
    // Rows of a conversation are not laid out while they are off the screen, and much depends on the parents.
    const page = await openPage(
      `.row { content-visibility: auto; contain-intrinsic-size: auto 120px; }
      .head { display: flex; user-select: none; }
      .name { user-select: text; }
      .pair { display: flex; }
      .old, .gone { display: none; }
      .faint { visibility: hidden; }
      .chat { white-space: pre-wrap; }
      .chat table, .chat ul { white-space: normal; }
      .loud { text-transform: uppercase; }`,
      `<div class="chat"><div class="row"><div class="head"><span>not copied</span><span class="name">Name</span></div><div>first line ${tex("a_1")}
second line</div></div><div class="row"><div class="pair"><span>left</span><span>right</span></div><span class="old">old</span><span class="faint">faint</span><select><option>an option</option></select><textarea>typed</textarea><button>Open</button></div><div class="row"><table><tr><th>n</th><th>W</th></tr><tr><td>1</td><td>${tex("b^2")}</td></tr></table><ul>
        <li>one</li>
        <li>two ${tex("c")}</li>
      </ul></div>${'<div class="row"><p>a long conversation</p></div>'.repeat(40)}<div class="row"><p class="loud">the end of ${tex("\\alpha")}</p></div></div>`,
    );
    await select(page, "body");
    const { text } = await copied(page);
    // The same page with the formulas as plain text.
    await page.evaluate(() => {
      for (const formula of document.querySelectorAll(".katex")) {
        const plain = document.createElement("span");
        plain.style.textTransform = "none";
        plain.textContent = `$${formula.querySelector("annotation")!.textContent}$`;
        formula.replaceWith(plain);
      }
    });
    await select(page, "body");
    const expected = await page.evaluate(() =>
      document.getSelection()!.toString(),
    );
    const lines = (value: string) => value.split(/\n+/).filter(Boolean);
    expect(lines(expected)).toHaveLength(51);
    expect(lines(expected).at(-1)).toBe("THE END OF $\\alpha$");
    expect(lines(text)).toEqual(lines(expected));
  }, 30_000);

  it("keeps its blanks at both ends, and has the titles of images", async () => {
    const page = await openPage(
      "",
      `<p id="all">The mass at 5\u00a0mT in <img alt="Figure 1" src="data:,"> is ${tex("m")} here.</p>`,
    );
    const words = (page: Page) =>
      page.evaluate(() => {
        const { firstChild, lastChild } = document.getElementById("all")!;
        const from = "The mass".length;
        document
          .getSelection()!
          .setBaseAndExtent(firstChild!, from, lastChild!, 1);
      });
    await words(page);
    const { text, html } = await copied(page);
    expect(text).toBe(" at 5 mT in Figure 1 is $m$ ");
    expect(html).toMatch(/^ at .*<img alt="Figure 1".*\$m\$<\/span> $/);

    // A drag of the selection carries what the browser itself would copy.
    await page.evaluate(() => {
      document.querySelector(".katex")!.replaceWith("$m$");
      document.getElementById("all")!.normalize();
      const { lastChild } = document.getElementById("all")!;
      (lastChild as Text).splitText(" is $m$".length);
      document.addEventListener("dragstart", (event) => {
        document.title = JSON.stringify(
          event.dataTransfer!.getData("text/plain"),
        );
        event.preventDefault();
      });
    });
    await words(page);
    const { x, y } = await page.evaluate(() => {
      const [box] = document.getSelection()!.getRangeAt(0).getClientRects();
      return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(x + 20, y + 5, { steps: 3 });
    await page.mouse.up();
    expect(JSON.parse(await page.title())).toBe(text);
  }, 30_000);

  it("has formulas of several lines as LaTeX takes them between dollar signs", async () => {
    const lines = String.raw`a &= b \\ c &= d`;
    const sources = [
      String.raw`\begin{align*}${lines}\end{align*}`,
      String.raw`\begin{alignat*}{2}${lines}\end{alignat*}`,
      String.raw`\begin{equation*}\begin{split}${lines}\end{split}\end{equation*}`,
      String.raw`\begin{gather*}a \\ b\end{gather*}`,
      String.raw`\begin{darray}{rcl}a &=& b\end{darray}`,
    ];
    const page = await openPage(
      "",
      `<div id="all">${sources.map((source) => katex.renderToString(source, { displayMode: true })).join("")}</div>`,
    );
    await select(page, "#all");
    expect((await copied(page)).text.split(/\n+/)).toEqual([
      String.raw`$$\begin{aligned}${lines}\end{aligned}$$`,
      String.raw`$$\begin{alignedat}{2}${lines}\end{alignedat}$$`,
      String.raw`$$\begin{aligned}${lines}\end{aligned}$$`,
      String.raw`$$\begin{gathered}a \\ b\end{gathered}$$`,
      String.raw`$$\begin{array}{rcl}a &=& b\end{array}$$`,
    ]);
  }, 30_000);

  it("writes the numbers of formulas as text, and leaves out comments", async () => {
    // LaTeX refuses \tag and blank lines between $$ and $$, and a comment would take the closing dollar signs along.
    const sources = [
      String.raw`\begin{align*} a &= b \tag{7} \\ c &= d \tag*{B$_{1}$} \end{align*}`,
      String.raw`E = mc^2 \tag{3.1}`,
      "a = 5\\% % five\n\n  % of all\n+ b \\\\% last",
    ];
    const page = await openPage(
      "",
      `<div id="all">${sources.map((source) => katex.renderToString(source, { displayMode: true, strict: false })).join("")}<p>${tex("c % last")}</p></div>`,
    );
    await select(page, "#all");
    expect((await copied(page)).text.split(/\n\n+/)).toEqual([
      String.raw`$$\begin{aligned} a &= b \qquad\text{(7)} \\ c &= d \qquad\text{B$_{1}$} \end{aligned}$$`,
      String.raw`$$E = mc^2 \qquad\text{(3.1)}$$`,
      "$$a = 5\\% \n+ b \\\\$$",
      "$c$",
    ]);
  }, 30_000);

  it("keeps the lines of code and of a formula", async () => {
    const code = "    return 1\n\n\ndef b():\n    return 2";
    const page = await openPage(
      "",
      `<div id="all"><pre>${code}</pre><p>${tex("a % note\n+ b")}</p></div>`,
    );
    await select(page, "#all");
    expect((await copied(page)).text).toBe(`${code}\n\n$a \n+ b$`);
  }, 30_000);

  it("stays a table when some rows are selected", async () => {
    const page = await openPage(
      "",
      `<table><tbody><tr><td>1</td><td>${tex("a")}</td></tr><tr><td>2</td><td>${tex("b")}</td></tr><tr><td>3</td><td>c</td></tr></tbody></table>`,
    );
    await page.evaluate(() => {
      const [first, second] = document.querySelectorAll("tr");
      document.getSelection()!.setBaseAndExtent(first!, 0, second!, 2);
    });
    const { text, html } = await copied(page);
    expect(text).toBe("1\t$a$\n2\t$b$");
    expect(html).toMatch(/^<table.*<\/table>$/);
    expect(html.match(/<td/g)).toHaveLength(4);
  }, 30_000);
});

it("leaves a selection without formulas to the browser", async () => {
  const page = await openMessage();
  await page.evaluate(() => {
    document
      .getSelection()!
      .selectAllChildren(document.querySelector("li:last-child")!);
  });
  expect(await copied(page)).toMatchObject({ handled: false, text: "" });
}, 30_000);

it("does the same in an exported report", async () => {
  const report: SciSolveReport = {
    schemaVersion: 1,
    reportId: "rep_copy",
    sessionId: "session",
    projectId: "project",
    mode: "solve",
    title: "报告",
    status: "completed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    goal: {
      question: String.raw`求 $\omega_n$`,
      knownConditions: [],
      conventions: [],
      assumptionsAndScope: [],
    },
    knowledgeRoute: {
      status: "idle",
      rawQuery: "",
      abstractQuery: "",
      channelA: [],
      channelM: [],
      channelB: [],
    },
    steps: [],
    summary: {
      finalAnswerBullets: [String.raw`得 $$\omega_n = n\omega$$`],
      independentChecks: [],
      failedRoutes: [],
      openQuestions: [],
    },
  };
  const page = await browser.newPage();
  await page.setContent(compileSolveReportToHtml(os.tmpdir(), report));
  await page.evaluate(() =>
    document.getSelection()!.selectAllChildren(document.body),
  );
  const { handled, text } = await copied(page);
  expect(handled).toBe(true);
  expect(text).toContain(String.raw`求 $\omega_n$`);
  expect(text).toContain(String.raw`$$\omega_n = n\omega$$`);
  expect(text).not.toMatch(/function|打印 PDF/);
}, 30_000);
