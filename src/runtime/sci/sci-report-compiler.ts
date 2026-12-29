import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { marked } from "marked";
import type { Language } from "../../shared/contracts.js";
import { copyFormulasAsTex } from "../../shared/copy-formulas.js";
import { isSafeExternalUrl, withoutLinks } from "../../shared/safe-url.js";
import {
  renderInlineMath,
  renderLatexHtml,
  replaceFormulas,
} from "../../shared/sci-inline-math.js";
import type {
  SciSolveReport,
  SciSolveReportExportResult,
} from "../../shared/sci-report-contracts.js";
import {
  checkStatusLabel,
  citedRunLabel,
  citedRunStatus,
  derivationStatusLabel,
  emptyRouteText,
  methodFieldLabel,
  originKindLabel,
  reportHeading,
  reportStatusLabel,
  routeStatusLabel,
  runStatusLabel,
} from "../../shared/sci-report-labels.js";
import {
  answersApart,
  hydrateReportRuns,
  reportDir,
  saveSciReport,
} from "./sci-report-store.js";

const require = createRequire(import.meta.url);

let cachedKatexCss: string | undefined;
let cachedEchartsJs: string | undefined;

// An app that lacks one of these files must say so: a report without its
// formulas or charts looks finished.
function loadBundledKatexCss(): string {
  if (cachedKatexCss !== undefined) return cachedKatexCss;
  const cssPath = require.resolve("katex/dist/katex.min.css");
  const fontsDir = path.join(path.dirname(cssPath), "fonts");
  // Strip legacy .woff and .ttf src entries and inline .woff2 as base64 for
  // 100% offline, cross-machine vector math rendering.
  cachedKatexCss = fs
    .readFileSync(cssPath, "utf8")
    .replace(
      /url\(fonts\/([^)]+\.woff2)\)\s*format\(["']woff2["']\)(?:\s*,\s*url\(fonts\/[^)]+\)\s*format\(["'][^"']+["']\))*/g,
      (_match, fontFile: string) => {
        const fontPath = path.join(fontsDir, fontFile);
        const b64 = fs.readFileSync(fontPath).toString("base64");
        return `url("data:font/woff2;base64,${b64}") format("woff2")`;
      },
    );
  return cachedKatexCss;
}

function loadBundledEchartsJs(): string {
  cachedEchartsJs ??= fs.readFileSync(
    require.resolve("echarts/dist/echarts.min.js"),
    "utf8",
  );
  return cachedEchartsJs;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

/** A short text of the model: its formulas rendered, the rest as text. */
function renderInline(text: string): string {
  return renderInlineMath(text, (tex) => renderLatexHtml(tex));
}

// The exported file is opened in a browser without the app around it: HTML of
// the model stays text, only web addresses become links, and no image is fetched:
// it is shown as the link to it.
const proseRenderer = new marked.Renderer();
proseRenderer.html = ({ text }) => escapeHtml(text);
proseRenderer.link = function ({ href, tokens }) {
  const label = withoutLinks(this.parser.parseInline(tokens));
  return isSafeExternalUrl(href)
    ? `<a href="${escapeHtml(href)}">${label || escapeHtml(href)}</a>`
    : label;
};
proseRenderer.image = function (image) {
  return this.link({ ...image, type: "link" });
};
const proseTable = proseRenderer.table;
proseRenderer.table = function (token) {
  return `<div class="table-scroll">${proseTable.call(this, token)}</div>`;
};

/** Renders the Markdown of the model with its formulas as static HTML. */
function renderAcademicMarkdown(source: string): string {
  if (!source.trim()) return "";
  const placeholders: string[] = [];
  const text = replaceFormulas(source, (tex, displayMode) => {
    const rendered = renderLatexHtml(tex, displayMode);
    placeholders.push(
      displayMode
        ? `<div class="inline-display-math">${rendered}</div>`
        : rendered,
    );
    return `@@SCIMATH_${placeholders.length - 1}@@`;
  });

  const rendered = marked.parse(text, {
    gfm: true,
    breaks: false,
    renderer: proseRenderer,
  });
  let html = typeof rendered === "string" ? rendered : "";
  html = html.replace(/@@SCIMATH_(\d+)@@/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return placeholders[idx] ?? "";
  });
  return html;
}

const MAX_INLINE_IMAGE_BYTES = 15 * 1024 * 1024;
const INLINE_IMAGE_MIMES: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function inlineStaticImage(
  projectRoot: string,
  relativePath: string | undefined,
): string | undefined {
  if (!relativePath || relativePath.includes("\0")) return undefined;
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(projectRoot);
    realTarget = fs.realpathSync(path.resolve(realRoot, relativePath));
  } catch {
    return undefined;
  }
  const rel = path.relative(realRoot, realTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return undefined;
  }
  const ext = path.extname(realTarget).toLowerCase();
  const mime = INLINE_IMAGE_MIMES[ext];
  if (!mime) return undefined;
  try {
    const stat = fs.statSync(realTarget);
    if (!stat.isFile() || stat.size > MAX_INLINE_IMAGE_BYTES) return undefined;
    const b64 = fs.readFileSync(realTarget).toString("base64");
    return `data:${mime};base64,${b64}`;
  } catch {
    return undefined;
  }
}

export function slugifyReportFilename(title: string, reportId: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return ascii ? `${ascii}-${reportId.slice(-6)}` : reportId;
}

/**
 * Deterministic, zero-network single-file HTML compiler for SciSolveReport.
 * Preserves TSUNAMI Sci's exact Ocean-Teal Light & Deep-Slate Dark palette,
 * serious monograph typography, pre-rendered KaTeX equations, interactive
 * boxed ECharts figures, reproducible code panels, and @media print A4 layout.
 */
export function compileSolveReportToHtml(
  projectRoot: string,
  rawReport: SciSolveReport,
  options: { defaultTheme?: "light" | "dark"; language?: Language } = {},
): string {
  const report = hydrateReportRuns(projectRoot, rawReport);
  const theme = options.defaultTheme ?? "light";
  const zh = (options.language ?? "zh-CN") !== "en-US";
  const katexCss = loadBundledKatexCss();

  const chartPayloads: Array<{ domId: string; spec: unknown }> = [];
  let eqCounter = 0;
  let figCounter = 0;

  const kbHits =
    report.knowledgeRoute.channelA.length +
    report.knowledgeRoute.channelM.length +
    report.knowledgeRoute.channelB.length;

  // The header takes whole conventions only: a cut one would lose half of a formula.
  const inHeader: string[] = [];
  for (const c of report.goal.conventions) {
    const item = `${c.name}: ${c.value}`;
    if (inHeader.length > 0 && [...inHeader, item].join("  ·  ").length > 88)
      break;
    inHeader.push(item);
  }
  const conventionsSummary =
    inHeader.length > 0
      ? inHeader.join("  ·  ") +
        (inHeader.length < report.goal.conventions.length ? " …" : "")
      : zh
        ? "未说明"
        : "Not stated";

  const sourceConventions = (conventions: string | undefined) =>
    conventions
      ? `<div class="muted">${zh ? "该文献的约定：" : "Source conventions: "}${renderInline(conventions)}</div>`
      : "";

  // Build § 1 Knowledge Grounding table rows
  const kbRows: string[] = [];
  for (const a of report.knowledgeRoute.channelA) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel A</td>
      <td class="mono name-cell">${escapeHtml(a.documentId)}</td>
      <td class="prose-cell">${renderInline(a.title)} — ${escapeHtml(a.excerpt)}${sourceConventions(a.conventions)}</td>
      <td class="mono">${a.page ? `p.${a.page}` : escapeHtml(a.blockId.slice(0, 8))}</td>
    </tr>`);
  }
  for (const m of report.knowledgeRoute.channelM) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel M</td>
      <td class="mono name-cell">${escapeHtml(m.documentId ?? m.cardId ?? "framework")}</td>
      <td class="prose-cell"><strong>${renderInline(m.title)}</strong>: ${renderInline(m.validityRegime)}${sourceConventions(m.conventions)}</td>
      <td class="mono">${m.page ? `p.${m.page}` : "M"}</td>
    </tr>`);
  }
  for (const b of report.knowledgeRoute.channelB) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel B</td>
      <td class="mono name-cell">${escapeHtml(b.cardId)}</td>
      <td class="prose-cell"><strong>${renderInline(b.title)}</strong> — ${renderInline(b.transformationEffect || b.mathematicalForm)}</td>
      <td class="mono">Card</td>
    </tr>`);
  }

  // Build § 2 Steps HTML
  const stepsHtml = report.steps
    .map((step, sIdx) => {
      const eqHtml = (step.equations ?? [])
        .map((eq) => {
          eqCounter += 1;
          const label = eq.label?.trim() || `(${eqCounter})`;
          return `<div class="eq-block">
            <div class="eq-math">${renderLatexHtml(eq.latex, true)}</div>
            <span class="eq-num">${renderInline(label)}</span>
          </div>${eq.note?.trim() ? `<p class="eq-note">${renderInline(eq.note)}</p>` : ""}`;
        })
        .join("");

      const diffHtml = step.reviewDiff
        ? `<div class="diff-grid">
            <div class="diff-col orig">
              <div class="diff-label">ORIGINAL ${renderInline(step.reviewDiff.label ?? "")}</div>
              <div>${renderLatexHtml(step.reviewDiff.originalLatex, true)}</div>
            </div>
            <div class="diff-col fixed">
              <div class="diff-label">CORRECTED</div>
              <div>${renderLatexHtml(step.reviewDiff.correctedLatex, true)}</div>
            </div>
          </div>
          <p class="diff-note">${renderInline(step.reviewDiff.note)}</p>`
        : "";

      const fieldRows: string[] = [];
      if (step.inputPremise) {
        fieldRows.push(
          `<tr><td>${zh ? "输入前提" : "Input Premise"}</td><td>${renderAcademicMarkdown(step.inputPremise)}</td></tr>`,
        );
      }
      if (step.methodChoiceReason) {
        fieldRows.push(
          `<tr><td>${zh ? "方法选择理由" : "Method Choice"}</td><td>${renderAcademicMarkdown(step.methodChoiceReason)}</td></tr>`,
        );
      }
      if (step.newAssumptions) {
        fieldRows.push(
          `<tr><td>${zh ? "新增假设与有效域" : "New Assumptions & Regime"}</td><td>${renderAcademicMarkdown(step.newAssumptions)}</td></tr>`,
        );
      }
      if (step.checksPerformed) {
        fieldRows.push(
          `<tr><td>${zh ? "独立交叉检验" : "Independent Checks"}</td><td>${renderAcademicMarkdown(step.checksPerformed)}</td></tr>`,
        );
      }
      if (step.sourceBlockIds && step.sourceBlockIds.length > 0) {
        fieldRows.push(
          `<tr><td>${zh ? "原文锚点" : "Source Anchors"}</td><td class="mono">${step.sourceBlockIds.map((id) => `${escapeHtml(id)}${report.uncheckedBlockIds?.includes(id) ? (zh ? "（未核对）" : " (unchecked)") : ""}`).join(", ")}</td></tr>`,
        );
      }

      const tablesHtml = (step.tables ?? [])
        .map(
          (tbl) => `<div class="data-table-wrap">
            <div class="data-table-title">${renderInline(tbl.title)}</div>
            <div class="table-scroll"><table class="data-table">
              <thead><tr>${tbl.headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>
              <tbody>${tbl.rows.map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("")}</tbody>
            </table></div>
          </div>`,
        )
        .join("");

      const figuresHtml = (step.figures ?? [])
        .map((fig) => {
          figCounter += 1;
          const domId = `sci-chart-${figCounter}`;
          const staticDataUri = inlineStaticImage(
            projectRoot,
            fig.staticImagePath,
          );
          if (fig.plotSpec) {
            chartPayloads.push({ domId, spec: fig.plotSpec });
          }
          const hasInteractive = Boolean(fig.plotSpec);
          const hasStatic = Boolean(staticDataUri);
          const missing = fig.staticImagePath
            ? zh
              ? `图像文件无法读取：${fig.staticImagePath}`
              : `Image file unreadable: ${fig.staticImagePath}`
            : zh
              ? "这张图没有可绘制的数据。"
              : "This figure has no plottable data.";
          return `<figure class="fig-frame" id="fig-${figCounter}">
            <div class="fig-head">
              <div class="fig-title"><span class="sec-num">Fig. ${figCounter}</span> ${renderInline(fig.title)}</div>
              <div class="fig-controls no-print">
                ${hasInteractive && fig.plotSpec?.chartType !== "heatmap" ? `<button type="button" class="mini-btn" data-toggle-log="${domId}">Log / Linear</button>` : ""}
                ${hasInteractive ? `<button type="button" class="mini-btn" data-export-csv="${domId}">CSV</button>` : ""}
                ${hasInteractive && hasStatic ? `<button type="button" class="mini-btn" data-toggle-static="${domId}">HD Static</button>` : ""}
              </div>
            </div>
            ${hasInteractive ? `<div id="${domId}" class="chart-host"></div>` : ""}
            ${hasStatic ? `<div class="static-img-wrap${hasInteractive ? " is-hidden" : ""}" data-static-for="${domId}"><img src="${staticDataUri}" alt="${escapeHtml(fig.title)}" /></div>` : ""}
            ${!hasInteractive && !hasStatic ? `<p class="fig-missing muted">${escapeHtml(missing)}</p>` : ""}
            ${fig.caption || fig.runId ? `<figcaption class="fig-cap">${renderInline(fig.caption ?? "")}${fig.runId ? ` <span class="mono">[${escapeHtml(fig.runId)}]</span>` : ""}</figcaption>` : ""}
          </figure>`;
        })
        .join("");

      const runsHtml = (step.hydratedRuns ?? [])
        .filter((r) => r.code || r.stdout || r.error)
        .map(
          (run) => `<details class="code-details">
            <summary>
              <span>${zh ? "可复现计算记录" : "Reproducible Compute Run"} · <span class="mono">${escapeHtml(run.runId)}</span> (${escapeHtml(run.operation)} · ${escapeHtml(runStatusLabel(run.status, zh))})</span>
              ${run.code ? `<button type="button" class="mini-btn copy-code-btn no-print">${zh ? "复制脚本" : "Copy Script"}</button>` : ""}
            </summary>
            ${run.code ? `<pre class="code-pre"><code>${escapeHtml(run.code)}</code></pre>` : ""}
            ${run.error ? `<pre class="stdout-pre"><code>${escapeHtml(run.error)}</code></pre>` : ""}
            ${run.stdout ? `<pre class="stdout-pre"><code>${escapeHtml(run.stdout)}</code></pre>` : ""}
          </details>`,
        )
        .join("");

      const statusClass =
        step.derivationStatus === "supported_under_assumptions"
          ? "ok"
          : step.derivationStatus === "disputed"
            ? "warn"
            : "";

      return `<article class="step-card" id="sec-step-${sIdx + 1}">
        <div class="step-head">
          <div class="step-title"><span class="step-code">${escapeHtml(step.stepId)}</span> ${renderInline(step.title)}</div>
          <div class="step-badges">
            <span class="meta-tag ${statusClass}">${escapeHtml(derivationStatusLabel(step.derivationStatus, zh))}</span>
            <span class="meta-tag">${escapeHtml(originKindLabel(step.originKind, zh))}</span>
            ${(step.runIds ?? [])
              .map((id) => {
                const status = citedRunStatus(step, id);
                return `<span class="meta-tag ${status === "success" ? "accent" : "warn"}">${zh ? "计算" : "Run"} ${escapeHtml(citedRunLabel(id.slice(-12), status, zh))}</span>`;
              })
              .join("")}
          </div>
        </div>
        ${step.derivationMarkdown ? `<div class="prose">${renderAcademicMarkdown(step.derivationMarkdown)}</div>` : ""}
        ${eqHtml}
        ${diffHtml}
        ${fieldRows.length > 0 ? `<table class="field-table"><tbody>${fieldRows.join("")}</tbody></table>` : ""}
        ${tablesHtml}
        ${figuresHtml}
        ${runsHtml}
      </article>`;
    })
    .join("");

  const echartsScriptTag =
    chartPayloads.length > 0
      ? `<script>${loadBundledEchartsJs()}</script>`
      : "";

  const tocItems = [
    `<a href="#sec-goal" class="toc-link"><span>${zh ? "§ 0 问题目标与约定" : "§ 0 Goal &amp; Conventions"}</span></a>`,
    `<a href="#sec-kb" class="toc-link"><span>${zh ? "§ 1 三通道知识库路由" : "§ 1 3-Channel KB Route"}</span><span class="toc-st">${kbHits}</span></a>`,
    ...report.steps.map(
      (s, i) =>
        `<a href="#sec-step-${i + 1}" class="toc-link"><span class="toc-title">§ 2.${i + 1} ${escapeHtml(s.stepId)} ${renderInline(s.title)}</span><span class="toc-st">${escapeHtml(derivationStatusLabel(s.derivationStatus, zh))}</span></a>`,
    ),
    `<a href="#sec-audit" class="toc-link"><span>${zh ? "§ 3 独立检验与失败路线" : "§ 3 Checks &amp; Failed Routes"}</span></a>`,
    `<a href="#sec-summary" class="toc-link"><span>${zh ? "§ 4 最终解答与方法沉淀" : "§ 4 Final Answer &amp; MethodCard"}</span></a>`,
  ].join("");

  return `<!doctype html>
<html lang="${zh ? "zh-CN" : "en"}" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(report.title)} — TSUNAMI Sci</title>
<style>${katexCss}</style>
<style>
  * { box-sizing: border-box; }
  :root {
    --font-ui: "Inter", "Segoe UI Variable", "Microsoft YaHei UI", system-ui, sans-serif;
    --font-serif: "Georgia", "Cambria", "Source Han Serif SC", "Songti SC", "SimSun", serif;
    --font-mono: "JetBrains Mono", "Cascadia Code", Consolas, monospace;
    --bg: #f5f8f8;
    --sidebar: #ecf2f2;
    --surface: #ffffff;
    --surface-2: #f1f5f5;
    --line: #d6e1e1;
    --line-strong: #b8c9c9;
    --text: #102023;
    --text-2: #35494d;
    --muted: #566a6e;
    --accent: #0b8278;
    --accent-strong: #06635c;
    --accent-soft: #e3f3f1;
    --success: #1b7f52;
    --warning: #926015;
    --danger: #b8373e;
  }
  :root[data-theme="dark"] {
    --bg: #0b1214;
    --sidebar: #080e10;
    --surface: #111a1c;
    --surface-2: #162124;
    --line: #203033;
    --line-strong: #33484b;
    --text: #e2eeee;
    --text-2: #b9d0d2;
    --muted: #8ea9ab;
    --accent: #34d1bf;
    --accent-strong: #7fe6da;
    --accent-soft: rgba(52, 209, 191, 0.12);
    --success: #4cc38a;
    --warning: #e5b05a;
    --danger: #f0717a;
  }
  html, body {
    margin: 0; padding: 0;
    background: var(--bg); color: var(--text);
    font-family: var(--font-ui); font-size: 13.5px; line-height: 1.62;
    font-variant-numeric: tabular-nums;
  }
  .mono { font-family: var(--font-mono); }
  .muted { color: var(--muted); }
  .layout {
    max-width: 1320px; margin: 0 auto;
    display: grid; grid-template-columns: 248px minmax(0, 1fr); gap: 24px;
    padding: 20px 24px 48px;
  }
  .toc {
    position: sticky; top: 20px; align-self: start;
    background: var(--sidebar); border: 1px solid var(--line); border-radius: 6px;
    padding: 14px 12px; max-height: calc(100vh - 40px); overflow-y: auto;
  }
  .toc-head {
    font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.06em;
    text-transform: uppercase; color: var(--muted); padding: 0 6px 8px;
    border-bottom: 1px solid var(--line); margin-bottom: 8px;
  }
  .toc-link {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 6px 8px; border-radius: 4px; color: var(--text-2); text-decoration: none;
    font-size: 12px;
  }
  .toc-link:hover { background: var(--surface); color: var(--text); }
  .toc-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .toc-st { flex-shrink: 0; font-family: var(--font-mono); font-size: 9.5px; color: var(--muted); }
  /* Wide content stays in its box: a long word breaks; a table, a display formula and
     a block of code scroll in a box of their own. */
  .paper {
    background: var(--surface); border: 1px solid var(--line); border-radius: 6px;
    padding: 28px 34px 36px; min-width: 0; overflow-wrap: anywhere;
  }
  .paper pre { overflow-x: auto; }
  .paper a { color: var(--accent-strong); }
  .paper-header {
    border-bottom: 1.5px solid var(--text); padding-bottom: 14px; margin-bottom: 20px;
  }
  .paper-kicker {
    display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px;
    font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); margin-bottom: 8px;
  }
  .paper-title-row {
    display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
  }
  h1.paper-title {
    font-family: var(--font-serif); font-size: 22px; font-weight: 700; line-height: 1.32;
    margin: 0 0 10px; color: var(--text);
  }
  .header-actions { display: flex; gap: 6px; flex-shrink: 0; }
  .btn, .mini-btn {
    display: inline-flex; align-items: center; gap: 5px;
    border: 1px solid var(--line-strong); background: var(--surface); color: var(--text);
    border-radius: 4px; padding: 4px 10px; font-size: 11.5px; font-weight: 500; cursor: pointer;
    -webkit-user-select: none; user-select: none;
    font-family: var(--font-ui); white-space: nowrap;
  }
  .btn.primary { background: var(--accent); border-color: var(--accent-strong); color: #fff; }
  :root[data-theme="dark"] .btn.primary { color: #06181b; }
  .mini-btn { padding: 2px 7px; font-size: 10.5px; }
  .meta-bar { display: flex; flex-wrap: wrap; gap: 6px; }
  .meta-tag {
    display: inline-flex; align-items: center; padding: 1.5px 7px; border-radius: 3px;
    font-family: var(--font-mono); font-size: 10.5px; font-weight: 600;
    border: 1px solid var(--line); background: var(--surface-2); color: var(--text-2);
  }
  .meta-tag.accent { background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 34%, transparent); color: var(--accent-strong); }
  .meta-tag.ok { background: color-mix(in srgb, var(--success) 12%, transparent); border-color: color-mix(in srgb, var(--success) 32%, transparent); color: var(--success); }
  .meta-tag.warn { background: color-mix(in srgb, var(--warning) 12%, transparent); border-color: color-mix(in srgb, var(--warning) 32%, transparent); color: var(--warning); }

  section.doc-sec { margin-bottom: 22px; }
  .sec-h {
    display: flex; justify-content: space-between; align-items: baseline;
    border-bottom: 1px solid var(--line); padding-bottom: 5px; margin-bottom: 11px;
  }
  .sec-h h2 { font-size: 14px; font-weight: 700; margin: 0; }
  .sec-num { font-family: var(--font-mono); color: var(--accent-strong); margin-right: 6px; font-size: 12px; }

  .kb-table, .data-table, .field-table {
    width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 10px;
  }
  /* A table keeps its words whole; only a name and a cell of running text break a word
     that is too long for their column. */
  .table-scroll { overflow-x: auto; overflow-wrap: normal; margin-bottom: 10px; }
  .table-scroll > table { margin-bottom: 0; }
  .name-cell { max-width: 240px; overflow-wrap: break-word; }
  .prose-cell { min-width: 120px; overflow-wrap: anywhere; }
  .kb-table th, .data-table th {
    text-align: left; padding: 6px 9px; background: var(--surface-2);
    border-bottom: 1px solid var(--line-strong); font-family: var(--font-mono);
    font-size: 10.5px; color: var(--muted);
  }
  .kb-table th { text-transform: uppercase; }
  .kb-table td, .data-table td { padding: 6px 9px; border-bottom: 1px solid var(--line); vertical-align: top; }
  .ch-cell { font-family: var(--font-mono); font-weight: 700; color: var(--accent-strong); white-space: nowrap; }

  .step-card {
    border: 1px solid var(--line); border-radius: 5px; padding: 14px 18px;
    margin-bottom: 14px; background: var(--surface); break-inside: avoid;
  }
  .step-head {
    display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;
    border-bottom: 1px solid var(--line); padding-bottom: 8px; margin-bottom: 10px;
  }
  .step-title { font-size: 13.5px; font-weight: 700; }
  .step-code { font-family: var(--font-mono); color: var(--accent-strong); margin-right: 6px; }
  .step-badges { display: flex; flex-wrap: wrap; gap: 5px; }

  .eq-block {
    margin: 10px 0; padding: 11px 12px 11px 16px;
    background: var(--surface-2); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line);
    display: flex; align-items: center; gap: 10px;
  }
  /* The formula scrolls beside its label, not below it. */
  .eq-math { flex: 1; min-width: 0; overflow-x: auto; overflow-y: hidden; text-align: center; }
  .eq-num {
    max-width: 40%; overflow-wrap: break-word;
    font-family: var(--font-serif); font-size: 12.5px; color: var(--muted);
  }
  .eq-note { margin: -6px 0 10px; overflow-wrap: break-word; font-size: 12px; color: var(--text-2); }
  .inline-display-math { margin: 8px 0; overflow-x: auto; text-align: center; }

  /* Fixed columns: what a cell holds scrolls or breaks inside the cell. */
  .field-table { table-layout: fixed; }
  .field-table td { padding: 6px 10px; border-top: 1px solid var(--line); vertical-align: top; }
  .field-table td:first-child {
    width: 128px; font-weight: 650; background: var(--surface-2);
    border-right: 1px solid var(--line); color: var(--text);
  }
  .field-table p { margin: 0; }

  .diff-grid { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; margin: 10px 0 4px; }
  .diff-col { padding: 10px 12px; overflow-x: auto; }
  .diff-col.orig { background: color-mix(in srgb, var(--danger) 6%, var(--surface)); border-right: 1px solid var(--line); }
  .diff-col.fixed { background: color-mix(in srgb, var(--success) 6%, var(--surface)); }
  .diff-label { font-family: var(--font-mono); font-size: 10px; font-weight: 700; color: var(--muted); margin-bottom: 6px; }
  .diff-note { font-size: 12px; color: var(--text-2); margin: 4px 0 8px; }

  .fig-frame {
    margin: 12px 0; border: 1px solid var(--line); border-radius: 5px;
    padding: 11px 14px; background: var(--surface); break-inside: avoid;
  }
  .fig-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 6px; }
  .fig-title { font-size: 12.5px; font-weight: 700; }
  .fig-controls { display: flex; gap: 5px; }
  .chart-host { width: 100%; height: 320px; }
  .static-img-wrap { text-align: center; padding: 6px 0; }
  .static-img-wrap img { max-width: 100%; height: auto; border: 1px solid var(--line); }
  .is-hidden { display: none; }
  .fig-cap { font-size: 11.5px; color: var(--muted); border-top: 1px solid var(--line); padding-top: 6px; margin-top: 6px; }

  .code-details {
    margin-top: 10px; border: 1px solid var(--line); border-radius: 4px;
    background: var(--surface-2); overflow: hidden;
  }
  .code-details summary {
    padding: 6px 10px; cursor: pointer; font-size: 11.5px; font-weight: 600;
    display: flex; justify-content: space-between; align-items: center; list-style: none;
  }
  .code-pre, .stdout-pre {
    margin: 0; padding: 10px 12px; overflow-x: auto; font-family: var(--font-mono);
    font-size: 11px; line-height: 1.5; border-top: 1px solid var(--line);
    background: var(--bg); color: var(--text);
  }

  /* Side by side while the final formula leaves room for both. */
  .summary-grid { display: flex; flex-wrap: wrap; gap: 14px; }
  .summary-grid > * { flex: 1 1 300px; max-width: 100%; }
  .panel-warn {
    border: 1px solid var(--line); border-left: 3px solid var(--warning);
    border-radius: 4px; padding: 11px 14px; background: color-mix(in srgb, var(--warning) 5%, var(--surface));
  }
  .panel-ans {
    border: 1px solid var(--line); border-left: 3px solid var(--accent);
    border-radius: 4px; padding: 11px 14px; background: color-mix(in srgb, var(--accent) 5%, var(--surface));
  }
  .box-kicker { font-family: var(--font-mono); font-size: 10.5px; font-weight: 700; margin-bottom: 6px; }
  .mc-box {
    margin-top: 12px; border: 1px solid var(--line); border-radius: 4px; padding: 11px 14px;
    background: var(--surface-2); font-size: 12px;
  }

  @media (max-width: 960px) {
    .layout { grid-template-columns: minmax(0, 1fr); padding: 12px; }
    .toc { position: static; max-height: none; }
    .summary-grid > * { flex-basis: 100%; }
    .diff-grid { grid-template-columns: 1fr; }
  }
  /* In a narrow window the running text of a row stands below its name. */
  @media screen and (max-width: 640px) {
    table:has(.prose-cell) thead { display: none; }
    tr:has(.prose-cell) { display: flex; flex-wrap: wrap; border-bottom: 1px solid var(--line); }
    tr:has(.prose-cell) td { border-bottom: 0; }
    .name-cell { flex: 1; min-width: 0; max-width: none; }
    .prose-cell { order: 1; flex: 0 0 100%; padding-top: 0 !important; }
  }
  @media print {
    body { background: #ffffff !important; color: #102023 !important; }
    .toc, .no-print { display: none !important; }
    .layout { display: block; max-width: none; padding: 0; }
    .paper { border: 0; padding: 0; }
    .step-card, .fig-frame, .panel-warn, .panel-ans { break-inside: avoid; }
    /* Paper does not scroll: a display formula wraps at its operators, code wraps, and a
       table that is wider than the page (.is-wide, see beforeprint) breaks its cells. */
    .table-scroll, .eq-math, .inline-display-math, .diff-col, .paper pre { overflow: visible; }
    .paper pre { white-space: pre-wrap; }
    .katex-display > .katex { white-space: normal; }
    .table-scroll.is-wide { overflow-wrap: anywhere; }
    @page { size: A4; margin: 14mm 15mm; }
  }
</style>
</head>
<body>
<div class="layout">
  <aside class="toc no-print">
    <div class="toc-head">${zh ? "Outline · 解题目录" : "Outline"}</div>
    ${tocItems}
  </aside>

  <main class="paper">
    <header class="paper-header">
      <div class="paper-kicker">
        <span>TSUNAMI SCI · TECHNICAL DERIVATION &amp; SOLUTION REPORT</span>
        <span>${escapeHtml(report.reportId)} · ${escapeHtml(report.updatedAt.slice(0, 19).replace("T", " "))} UTC</span>
      </div>
      <div class="paper-title-row">
        <h1 class="paper-title">${renderInline(report.title)}</h1>
        <div class="header-actions no-print">
          <button type="button" class="btn" id="themeToggle">${zh ? "切换主题" : "Toggle Theme"}</button>
          <button type="button" class="btn primary" onclick="window.print()">${zh ? "打印 PDF" : "Print PDF"}</button>
        </div>
      </div>
      <div class="meta-bar">
        <span class="meta-tag ${report.status === "completed" ? "ok" : "warn"}">${escapeHtml(reportStatusLabel(report.status, zh))}</span>
        ${report.mode === "review" ? `<span class="meta-tag accent">${zh ? "审稿" : "Review"}</span>` : ""}
        <span class="meta-tag accent">${zh ? "知识库" : "KB"} A(${report.knowledgeRoute.channelA.length}) · M(${report.knowledgeRoute.channelM.length}) · B(${report.knowledgeRoute.channelB.length})</span>
        <span class="meta-tag">${zh ? `${report.steps.length} 个步骤` : `${report.steps.length} ${report.steps.length === 1 ? "step" : "steps"}`}</span>
        <span class="meta-tag"><span>${zh ? "约定：" : "Conventions: "}${renderInline(conventionsSummary)}</span></span>
      </div>
    </header>

    <section class="doc-sec" id="sec-goal">
      <div class="sec-h"><h2><span class="sec-num">§ 0</span>${zh ? "问题目标、已知条件与符号约定" : "Problem Goal, Known Conditions &amp; Conventions"}</h2></div>
      <div class="prose">${renderAcademicMarkdown(report.goal.question)}</div>
      ${report.goal.targetExpression ? `<div class="eq-block"><div class="eq-math">${renderLatexHtml(report.goal.targetExpression, true)}</div><span class="eq-num">Target</span></div>` : ""}
      ${
        report.goal.knownConditions.length > 0 ||
        report.goal.conventions.length > 0 ||
        report.goal.assumptionsAndScope.length > 0
          ? `<table class="field-table"><tbody>
              ${report.goal.knownConditions.length > 0 ? `<tr><td>${zh ? "已知条件" : "Known Conditions"}</td><td>${report.goal.knownConditions.map(renderInline).join(zh ? "；" : "; ")}</td></tr>` : ""}
              ${report.goal.conventions.length > 0 ? `<tr><td>${zh ? "单位与符号约定" : "Units &amp; Conventions"}</td><td>${report.goal.conventions.map((c) => `<strong>${renderInline(c.name)}</strong>: ${renderInline(c.value)}`).join(" · ")}</td></tr>` : ""}
              ${report.goal.assumptionsAndScope.length > 0 ? `<tr><td>${zh ? "适用范围与假设" : "Assumptions &amp; Scope"}</td><td>${report.goal.assumptionsAndScope.map(renderInline).join(zh ? "；" : "; ")}</td></tr>` : ""}
            </tbody></table>`
          : ""
      }
    </section>

    <section class="doc-sec" id="sec-kb">
      <div class="sec-h">
        <h2><span class="sec-num">§ 1</span>${zh ? "自动知识库检索依据与方法路由" : "Automatic Knowledge Grounding &amp; Method Route"}</h2>
        <span class="mono muted" style="font-size:11px;">${escapeHtml(routeStatusLabel(report.knowledgeRoute.status, zh))}${report.knowledgeRoute.durationMs ? ` · ${report.knowledgeRoute.durationMs}ms` : ""}</span>
      </div>
      ${
        kbRows.length > 0
          ? `<div class="table-scroll"><table class="kb-table">
              <thead><tr>${zh ? "<th>通道</th><th>来源 / 标识</th><th>关键依据、约定边界或变换策略</th><th>定位</th>" : "<th>Channel</th><th>Source / ID</th><th>Key Evidence, Regime or Transformation</th><th>Anchor</th>"}</tr></thead>
              <tbody>${kbRows.join("")}</tbody>
            </table></div>`
          : `<p class="muted">${escapeHtml(emptyRouteText(report.knowledgeRoute, zh))}</p>`
      }
    </section>

    <section class="doc-sec" id="sec-steps">
      <div class="sec-h"><h2><span class="sec-num">§ 2</span>${zh ? "结构化分步推导与数值求解" : "Structured Step-by-Step Derivation &amp; Computation"}</h2></div>
      ${stepsHtml || `<p class="muted">${zh ? "暂无步骤记录。" : "No derivation steps recorded yet."}</p>`}
    </section>

    <section class="doc-sec" id="sec-audit">
      <div class="sec-h"><h2><span class="sec-num">§ 3</span>${zh ? "独立交叉检验、失败路线与适用边界" : "Independent Cross-Checks, Failed Routes &amp; Validity Boundaries"}</h2></div>
      ${
        report.summary.independentChecks.length > 0
          ? `<div class="table-scroll"><table class="data-table">
              <thead><tr>${zh ? "<th>检验类别</th><th>状态</th><th>证据与结果</th>" : "<th>Check</th><th>Status</th><th>Evidence &amp; Result</th>"}</tr></thead>
              <tbody>${report.summary.independentChecks
                .map(
                  (chk) =>
                    `<tr><td class="name-cell"><strong>${renderInline(chk.kind)}</strong></td><td class="mono" style="white-space:nowrap;">${escapeHtml(checkStatusLabel(chk.status, zh))}</td><td class="prose-cell">${renderInline(chk.detail)}${chk.runId ? ` <span class="mono muted">[${escapeHtml(citedRunLabel(chk.runId, chk.runStatus, zh))}]</span>` : ""}</td></tr>`,
                )
                .join("")}</tbody>
            </table></div>`
          : ""
      }
      <div class="summary-grid">
        <div class="panel-warn">
          <div class="box-kicker" style="color:var(--warning);">${reportHeading("failedRoutes", zh)}</div>
          ${
            report.summary.failedRoutes.length > 0 ||
            report.summary.openQuestions.length > 0
              ? `<ul>${[
                  ...report.summary.failedRoutes.map(
                    (f) =>
                      `<li><strong>${zh ? "已排除路线：" : "Ruled out: "}</strong>${renderInline(f)}</li>`,
                  ),
                  ...report.summary.openQuestions.map(
                    (q) =>
                      `<li><strong>${zh ? "适用限制/疑点：" : "Limitation / open question: "}</strong>${renderInline(q)}</li>`,
                  ),
                ].join("")}</ul>`
              : `<p class="muted">${zh ? "本次推导未记录失败路线或未决疑点。" : "No failed routes or open questions were recorded."}</p>`
          }
        </div>
        <div class="panel-ans" id="sec-summary">
          <div class="box-kicker" style="color:var(--accent-strong);">${reportHeading("answer", zh)}</div>
          ${report.summary.finalFormulaLatex ? `<div class="eq-block" style="margin:6px 0 8px;"><div class="eq-math">${renderLatexHtml(report.summary.finalFormulaLatex, true)}</div><span class="eq-num">Result</span></div>` : ""}
          ${
            report.summary.finalAnswerBullets.length > 0
              ? `<ul>${report.summary.finalAnswerBullets.map((b) => `<li>${renderAcademicMarkdown(b)}</li>`).join("")}</ul>`
              : `<p class="muted">${report.steps.length === 0 ? (zh ? "还没有解答。" : "No answer yet.") : zh ? "详见上方各推导步骤。" : "See derivation steps above."}</p>`
          }
        </div>
      </div>
      ${answersApart(report)
        .map(
          ({ question, answer }) =>
            `<div class="prose"><strong>${zh ? "追问" : "Follow-up"}</strong>${renderAcademicMarkdown(question)}${answer ? `<strong>${zh ? "回答" : "Answer"}</strong>${renderAcademicMarkdown(answer)}` : ""}</div>`,
        )
        .join("")}
      ${
        report.summary.candidateMethodCard
          ? `<div class="mc-box">
              <div class="box-kicker" style="color:var(--accent-strong);">${report.summary.promotedCardId ? (zh ? `${reportHeading("storedCard", true)} · 已写入知识库（${escapeHtml(report.summary.promotedCardId)}）` : `${reportHeading("storedCard", false)} · Stored in KB (${escapeHtml(report.summary.promotedCardId)})`) : reportHeading("candidateCard", zh)}</div>
              <div><strong>${methodFieldLabel("mathematicalForm", zh)}</strong> ${renderInline(report.summary.candidateMethodCard.mathematicalForm)}</div>
              <div><strong>${methodFieldLabel("coreObstacle", zh)}</strong> ${renderInline(report.summary.candidateMethodCard.coreObstacle)}</div>
              <div><strong>${methodFieldLabel("transformationEffect", zh)}</strong> ${renderInline(report.summary.candidateMethodCard.transformationEffect)}</div>
              <div><strong>${methodFieldLabel("validityRegime", zh)}</strong> ${renderInline(report.summary.candidateMethodCard.validityRegime)}</div>
            </div>`
          : ""
      }
    </section>
  </main>
</div>

${echartsScriptTag}
<script>
document.addEventListener("copy", ${copyFormulasAsTex.toString()});
(function() {
  var CHARTS = ${safeJsonForScript(chartPayloads)};
  var instances = {};
  var logState = {};

  function supFormat(v) {
    if (typeof v !== 'number' || v <= 0) return String(v);
    var e = Math.round(Math.log10(v));
    var map = {'-':'\\u207b','0':'\\u2070','1':'\\u00b9','2':'\\u00b2','3':'\\u00b3','4':'\\u2074','5':'\\u2075','6':'\\u2076','7':'\\u2077','8':'\\u2078','9':'\\u2079'};
    return '10' + String(e).split('').map(function(c){ return map[c] || c; }).join('');
  }

  // A tooltip is HTML, the labels of a plot are text of the model.
  function asText(value) {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function buildOption(spec, isDark, forceLog) {
    var palette = isDark
      ? ['#34d1bf', '#6ea8ff', '#e5b05a', '#f0717a', '#c49bff']
      : ['#0b8278', '#1d4ed8', '#9a3412', '#7c3aed', '#0f766e'];
    var axisColor = isDark ? '#4d6a6e' : '#64748b';
    var labelColor = isDark ? '#9ab4b6' : '#35494d';
    var gridColor = isDark ? '#1b292c' : '#edf2f2';
    var xType = (spec.xAxis && spec.xAxis.scale) || 'value';
    var yType = forceLog ? 'log' : 'value';
    var xLabel = [spec.xAxis && spec.xAxis.label, spec.xAxis && spec.xAxis.unit ? '[' + spec.xAxis.unit + ']' : ''].filter(Boolean).join(' ');
    var yLabel = [spec.yAxis && spec.yAxis.label, spec.yAxis && spec.yAxis.unit ? '[' + spec.yAxis.unit + ']' : ''].filter(Boolean).join(' ');

    if (spec.chartType === 'heatmap') {
      var cells = spec.series[0].data.filter(function(p) { return typeof p[2] === 'number'; });
      var valuesOf = function(dim) {
        return Array.from(new Set(cells.map(function(p) { return p[dim]; })))
          .sort(function(a, b) { return a - b; });
      };
      var xs = valuesOf(0), ys = valuesOf(1);
      var zs = cells.map(function(p) { return p[2]; });
      var zMin = zs.reduce(function(a, b) { return Math.min(a, b); }, Infinity);
      var zMax = zs.reduce(function(a, b) { return Math.max(a, b); }, -Infinity);
      var axis = function(values, label, gap) {
        return {
          type: 'category',
          data: values.map(function(v) { return typeof v === 'number' ? Number(v.toPrecision(4)) : v; }),
          name: label, nameLocation: 'middle', nameGap: gap,
          nameTextStyle: { color: labelColor, fontSize: 11 },
          axisLabel: { color: labelColor, fontSize: 10.5 }
        };
      };
      return {
        animation: false,
        tooltip: { formatter: function(p) { return asText(xLabel || 'x') + ': ' + asText(xs[p.value[0]]) + '<br/>' + asText(yLabel || 'y') + ': ' + asText(ys[p.value[1]]) + '<br/>z: ' + asText(typeof p.value[2] === 'number' ? p.value[2].toPrecision(6) : p.value[2]); } },
        grid: { left: 68, right: 84, top: 20, bottom: 44 },
        xAxis: axis(xs, xLabel, 26),
        yAxis: axis(ys, yLabel, 44),
        visualMap: { min: zMin, max: zMax === zMin ? zMin + 1 : zMax, calculable: true, right: 4, top: 'center', textStyle: { color: labelColor, fontSize: 10 }, inRange: { color: ['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'] } },
        series: [{ name: spec.series[0].name, type: 'heatmap', data: cells.map(function(p) { return [xs.indexOf(p[0]), ys.indexOf(p[1]), p[2]]; }) }]
      };
    }

    return {
      animation: false,
      color: palette,
      tooltip: { trigger: 'axis', backgroundColor: isDark ? '#111a1c' : '#ffffff', borderColor: axisColor, textStyle: { color: isDark ? '#e2eeee' : '#102023', fontSize: 11 } },
      legend: { type: 'scroll', top: 4, right: 16, itemWidth: 16, itemHeight: 2, icon: 'rect', textStyle: { color: labelColor, fontSize: 11 } },
      grid: { left: 68, right: 20, top: 36, bottom: 44, show: true, borderColor: axisColor, borderWidth: 1 },
      dataZoom: [{ type: 'inside', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false }],
      xAxis: {
        type: xType,
        name: xLabel, nameLocation: 'middle', nameGap: 26,
        nameTextStyle: { color: labelColor, fontSize: 11 },
        axisLine: { lineStyle: { color: axisColor } },
        axisTick: { inside: true, lineStyle: { color: axisColor } },
        axisLabel: { color: labelColor, fontSize: 10.5 },
        splitLine: { lineStyle: { color: gridColor, type: 'dashed' } }
      },
      yAxis: {
        type: yType,
        name: yLabel, nameGap: 10, nameTextStyle: { color: labelColor, fontSize: 11 },
        axisLine: { lineStyle: { color: axisColor } },
        axisTick: { inside: true, lineStyle: { color: axisColor } },
        axisLabel: { color: labelColor, fontSize: 10.5, formatter: yType === 'log' ? supFormat : undefined },
        splitLine: { lineStyle: { color: gridColor, type: 'dashed' } }
      },
      series: (spec.series || []).flatMap(function(s, idx) {
        var color = s.color || palette[idx % palette.length];
        var pts = (s.data || []).map(function(p) {
          var xv = p[0];
          var yv = p[1];
          if (xType === 'log' && typeof xv === 'number' && xv <= 0) return null;
          if (yType === 'log' && typeof yv === 'number' && yv <= 0) return [xv, null];
          return [xv, yv];
        }).filter(Boolean);
        var parts = [{
          name: s.name,
          type: s.type === 'scatter' ? 'scatter' : s.type === 'bar' ? 'bar' : 'line',
          z: 3,
          showSymbol: Boolean(s.showSymbol),
          itemStyle: { color: color },
          lineStyle: { width: 1.9, type: s.lineStyle || (idx === 2 ? 'dashed' : 'solid') },
          data: pts
        }];
        // [x, lower, upper], as in the chart of the report panel.
        var band = (s.confidenceBand || []).filter(function(p) {
          if (xType === 'log' && typeof p[0] === 'number' && p[0] <= 0) return false;
          if (yType === 'log' && ((typeof p[1] === 'number' && p[1] <= 0) || (typeof p[2] === 'number' && p[2] <= 0))) return false;
          return true;
        });
        if (band.length >= 2) parts.unshift({
          name: s.name + ' (95% CI)', type: 'custom', silent: true, z: 1, itemStyle: { color: color, opacity: 0.16 }, data: band,
          renderItem: function(params, api) {
            if (params.dataIndex !== 0) return null;
            var edge = function(dim) { return band.map(function(p) { return api.coord([p[0], p[dim]]); }); };
            return { type: 'polygon', shape: { points: edge(2).concat(edge(1).reverse()) }, style: { fill: color, opacity: 0.16 } };
          }
        });
        var errBars = (s.errorBars || []).filter(function(p) {
          if (xType === 'log' && typeof p[0] === 'number' && p[0] <= 0) return false;
          if (yType === 'log' && ((typeof p[1] === 'number' && p[1] <= 0) || (typeof p[2] === 'number' && p[2] <= 0))) return false;
          return true;
        });
        if (errBars.length > 0) parts.push({
          name: s.name + ' (±err)', type: 'custom', silent: true, z: 4, itemStyle: { color: color }, data: errBars,
          renderItem: function(params, api) {
            var low = api.coord([api.value(0), api.value(1)]);
            var high = api.coord([api.value(0), api.value(2)]);
            var line = function(x1, y1, x2, y2) { return { type: 'line', shape: { x1: x1, y1: y1, x2: x2, y2: y2 }, style: { stroke: color, lineWidth: 1.4, opacity: 0.85 } }; };
            return { type: 'group', children: [line(low[0], low[1], high[0], high[1]), line(low[0] - 4, low[1], low[0] + 4, low[1]), line(high[0] - 4, high[1], high[0] + 4, high[1])] };
          }
        });
        return parts;
      })
    };
  }

  function renderAllCharts() {
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    CHARTS.forEach(function(item) {
      var el = document.getElementById(item.domId);
      if (!el || typeof echarts === 'undefined') return;
      if (!instances[item.domId]) {
        instances[item.domId] = echarts.init(el, null, { renderer: 'svg' });
        logState[item.domId] = Boolean(item.spec && item.spec.yAxis && item.spec.yAxis.scale === 'log');
      }
      instances[item.domId].setOption(buildOption(item.spec, isDark, logState[item.domId]), true);
    });
    document.documentElement.dataset.chartsReady = '1';
  }

  renderAllCharts();
  function fitCharts() {
    Object.keys(instances).forEach(function(k) { instances[k].resize({ width: 'auto' }); });
  }
  window.addEventListener('resize', fitCharts);
  window.addEventListener('afterprint', fitCharts);

  var toggleBtn = document.getElementById('themeToggle');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', function() {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
      renderAllCharts();
    });
  }

  document.querySelectorAll('[data-toggle-log]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var id = btn.getAttribute('data-toggle-log');
      logState[id] = !logState[id];
      renderAllCharts();
    });
  });

  document.querySelectorAll('[data-toggle-static]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var id = btn.getAttribute('data-toggle-static');
      var chartEl = document.getElementById(id);
      var staticEl = document.querySelector('[data-static-for="' + id + '"]');
      if (!chartEl || !staticEl) return;
      var showingStatic = !staticEl.classList.contains('is-hidden');
      staticEl.classList.toggle('is-hidden', showingStatic);
      chartEl.classList.toggle('is-hidden', !showingStatic);
      if (showingStatic && instances[id]) instances[id].resize();
      btn.textContent = showingStatic ? 'HD Static' : 'Interactive';
    });
  });

  document.querySelectorAll('[data-export-csv]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var id = btn.getAttribute('data-export-csv');
      var entry = CHARTS.find(function(c) { return c.domId === id; });
      if (!entry || !entry.spec) return;
      var heatmap = entry.spec.chartType === 'heatmap';
      var rows = [heatmap ? 'series,x,y,z' : 'series,x,y'];
      (entry.spec.series || []).forEach(function(s) {
        (s.data || []).forEach(function(p) {
          rows.push(JSON.stringify(s.name) + ',' + p.slice(0, heatmap ? 3 : 2).join(','));
        });
      });
      var blob = new Blob([rows.join('\\n')], { type: 'text/csv;charset=utf-8' });
      var blobUrl = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = blobUrl;
      a.download = id + '.csv';
      a.click();
      setTimeout(function() { URL.revokeObjectURL(blobUrl); }, 1000);
    });
  });

  // 680: the width of an A4 page inside the margins of @page, in px.
  window.addEventListener('beforeprint', function() {
    var paper = document.querySelector('.paper-header').offsetWidth;
    Object.keys(instances).forEach(function(k) {
      var width = instances[k].getDom().offsetWidth;
      if (!width) return;
      instances[k].resize({ width: 680 - paper + width });
      // A chart is drawn again in the next frame, which comes after the printing.
      instances[k].getZr().flush();
    });
    var tables = Array.prototype.slice.call(document.querySelectorAll('.table-scroll > table'));
    tables.forEach(function(table) { table.style.width = 'min-content'; });
    var wide = tables.map(function(table) { return table.offsetWidth > 680; });
    tables.forEach(function(table, i) {
      table.style.width = '';
      table.parentNode.classList.toggle('is-wide', wide[i]);
    });
  });

  var copyLabel = ${safeJsonForScript(zh ? "复制脚本" : "Copy Script")};
  var copiedLabel = ${safeJsonForScript(zh ? "已复制" : "Copied")};
  document.querySelectorAll('.copy-code-btn').forEach(function(btn) {
    btn.addEventListener('click', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var pre = btn.closest('details') && btn.closest('details').querySelector('.code-pre');
      if (!pre || !navigator.clipboard) return;
      navigator.clipboard.writeText(pre.textContent || '');
      btn.textContent = copiedLabel;
      setTimeout(function() { btn.textContent = copyLabel; }, 1400);
    });
  });
})();
</script>
</body>
</html>`;
}

function resolveContainedHtmlTarget(dir: string, targetPath: string): string {
  if (!targetPath || targetPath.includes("\0")) {
    throw new Error("Invalid report export targetPath");
  }
  const realDir = fs.realpathSync(dir);
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(realDir, targetPath);
  if (path.extname(candidate).toLowerCase() !== ".html") {
    throw new Error("Report export targetPath must have a .html extension");
  }
  let probe = path.dirname(candidate);
  const pending: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    pending.unshift(path.basename(probe));
    probe = parent;
  }
  const realParent = path.join(fs.realpathSync(probe), ...pending);
  const resolvedTarget = path.join(realParent, path.basename(candidate));
  const rel = path.relative(realDir, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      "Report export targetPath must stay inside the report directory",
    );
  }
  if (
    fs.existsSync(resolvedTarget) &&
    fs.lstatSync(resolvedTarget).isSymbolicLink()
  ) {
    throw new Error("Report export targetPath must not be a symbolic link");
  }
  return resolvedTarget;
}

export function exportSolveReportHtml(
  projectRoot: string,
  report: SciSolveReport,
  options: {
    targetPath?: string;
    defaultTheme?: "light" | "dark";
    language?: Language;
  } = {},
): SciSolveReportExportResult {
  const html = compileSolveReportToHtml(projectRoot, report, {
    defaultTheme: options.defaultTheme,
    language: options.language,
  });
  const dir = reportDir(projectRoot, report.reportId);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${slugifyReportFilename(report.title, report.reportId)}.html`;
  const absolutePath = options.targetPath
    ? resolveContainedHtmlTarget(dir, options.targetPath)
    : path.join(dir, filename);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, html, "utf8");
  const relativePath = path
    .relative(path.resolve(projectRoot), absolutePath)
    .replace(/\\/g, "/");
  saveSciReport(projectRoot, {
    ...report,
    exportedHtmlPath: relativePath,
  });
  return {
    ok: true,
    reportId: report.reportId,
    format: "html",
    absolutePath,
    relativePath,
    bytes: Buffer.byteLength(html, "utf8"),
  };
}
