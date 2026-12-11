import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import katex from "katex";
import { marked } from "marked";
import type {
  SciSolveReport,
  SciSolveReportExportResult,
} from "../../shared/sci-report-contracts.js";
import {
  hydrateReportRuns,
  reportDir,
  saveSciReport,
} from "./sci-report-store.js";

const require = createRequire(import.meta.url);

let cachedKatexCss: string | undefined;
let cachedEchartsJs: string | undefined;

function loadBundledKatexCss(): string {
  if (cachedKatexCss !== undefined) return cachedKatexCss;
  try {
    const cssPath = require.resolve("katex/dist/katex.min.css");
    const fontsDir = path.join(path.dirname(cssPath), "fonts");
    let css = fs.readFileSync(cssPath, "utf8");
    // Strip legacy .woff and .ttf src entries and inline .woff2 as base64 for
    // 100% offline, cross-machine vector math rendering.
    css = css.replace(
      /url\(fonts\/([^)]+\.woff2)\)\s*format\(["']woff2["']\)(?:\s*,\s*url\(fonts\/[^)]+\)\s*format\(["'][^"']+["']\))*/g,
      (_match, fontFile: string) => {
        const fontPath = path.join(fontsDir, fontFile);
        if (!fs.existsSync(fontPath)) return "";
        const b64 = fs.readFileSync(fontPath).toString("base64");
        return `url("data:font/woff2;base64,${b64}") format("woff2")`;
      },
    );
    cachedKatexCss = css;
  } catch {
    cachedKatexCss = "";
  }
  return cachedKatexCss;
}

function loadBundledEchartsJs(): string {
  if (cachedEchartsJs !== undefined) return cachedEchartsJs;
  try {
    const echartsPath = require.resolve("echarts/dist/echarts.min.js");
    cachedEchartsJs = fs.readFileSync(echartsPath, "utf8");
  } catch {
    cachedEchartsJs = "";
  }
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

function renderKatex(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code>${escapeHtml(latex)}</code>`;
  }
}

/**
 * Renders prose markdown containing display `$$...$$` and inline `$...$`
 * expressions into clean static HTML with pre-rendered KaTeX.
 */
function renderAcademicMarkdown(source: string): string {
  if (!source.trim()) return "";
  const placeholders: string[] = [];
  const stash = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `@@SCIMATH_${idx}@@`;
  };

  let text = source.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) =>
    stash(
      `<div class="inline-display-math">${renderKatex(tex.trim(), true)}</div>`,
    ),
  );
  text = text.replace(/\\\[([\s\S]+?)\\\]/g, (_m, tex: string) =>
    stash(
      `<div class="inline-display-math">${renderKatex(tex.trim(), true)}</div>`,
    ),
  );
  text = text.replace(
    /(^|[^\\$])\$([^\n$]+?)\$/g,
    (_m, prefix: string, tex: string) =>
      `${prefix}${stash(renderKatex(tex.trim(), false))}`,
  );
  text = text.replace(/\\\(([^\n]+?)\\\)/g, (_m, tex: string) =>
    stash(renderKatex(tex.trim(), false)),
  );

  const rendered = marked.parse(text, { gfm: true, breaks: false });
  let html = typeof rendered === "string" ? rendered : "";
  html = html.replace(/@@SCIMATH_(\d+)@@/g, (_m, idxStr: string) => {
    const idx = Number(idxStr);
    return placeholders[idx] ?? "";
  });
  return html;
}

function inlineStaticImage(
  projectRoot: string,
  relativePath: string | undefined,
): string | undefined {
  if (!relativePath) return undefined;
  const root = path.resolve(projectRoot);
  const abs = path.resolve(root, relativePath);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(abs)) {
    return undefined;
  }
  const ext = path.extname(abs).toLowerCase();
  const mime =
    ext === ".svg"
      ? "image/svg+xml"
      : ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".webp"
          ? "image/webp"
          : "image/png";
  const b64 = fs.readFileSync(abs).toString("base64");
  return `data:${mime};base64,${b64}`;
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
  options: { defaultTheme?: "light" | "dark" } = {},
): string {
  const report = hydrateReportRuns(projectRoot, rawReport);
  const theme = options.defaultTheme ?? "light";
  const katexCss = loadBundledKatexCss();

  const chartPayloads: Array<{ domId: string; spec: unknown }> = [];
  let eqCounter = 0;
  let figCounter = 0;

  const kbHits =
    report.knowledgeRoute.channelA.length +
    report.knowledgeRoute.channelM.length +
    report.knowledgeRoute.channelB.length;

  const conventionsSummary =
    report.goal.conventions.length > 0
      ? report.goal.conventions
          .map((c) => `${c.name}: ${c.value}`)
          .join("  ·  ")
      : "Standard natural / problem-declared units";

  // Build § 1 Knowledge Grounding table rows
  const kbRows: string[] = [];
  for (const a of report.knowledgeRoute.channelA) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel A</td>
      <td class="mono">${escapeHtml(a.documentId)}</td>
      <td>${escapeHtml(a.title)} — ${escapeHtml(a.excerpt)}</td>
      <td class="mono">${a.page ? `p.${a.page}` : escapeHtml(a.blockId.slice(0, 8))}</td>
    </tr>`);
  }
  for (const m of report.knowledgeRoute.channelM) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel M</td>
      <td class="mono">${escapeHtml(m.documentId ?? m.cardId ?? "framework")}</td>
      <td><strong>${escapeHtml(m.title)}</strong>: ${escapeHtml(m.validityRegime)}${m.conventions ? ` <span class="muted">[${escapeHtml(m.conventions)}]</span>` : ""}</td>
      <td class="mono">${m.page ? `p.${m.page}` : "M"}</td>
    </tr>`);
  }
  for (const b of report.knowledgeRoute.channelB) {
    kbRows.push(`<tr>
      <td class="ch-cell">Channel B</td>
      <td class="mono">${escapeHtml(b.cardId)}</td>
      <td><strong>${escapeHtml(b.title)}</strong> — ${escapeHtml(b.transformationEffect || b.mathematicalForm)}</td>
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
            <div class="eq-math">${renderKatex(eq.latex, true)}</div>
            <span class="eq-num">${escapeHtml(label)}</span>
          </div>`;
        })
        .join("");

      const diffHtml = step.reviewDiff
        ? `<div class="diff-grid">
            <div class="diff-col orig">
              <div class="diff-label">ORIGINAL ${escapeHtml(step.reviewDiff.label ?? "")}</div>
              <div>${renderKatex(step.reviewDiff.originalLatex, true)}</div>
            </div>
            <div class="diff-col fixed">
              <div class="diff-label">CORRECTED</div>
              <div>${renderKatex(step.reviewDiff.correctedLatex, true)}</div>
            </div>
          </div>
          <p class="diff-note">${escapeHtml(step.reviewDiff.note)}</p>`
        : "";

      const fieldRows: string[] = [];
      if (step.inputPremise) {
        fieldRows.push(
          `<tr><td>输入前提</td><td>${renderAcademicMarkdown(step.inputPremise)}</td></tr>`,
        );
      }
      if (step.methodChoiceReason) {
        fieldRows.push(
          `<tr><td>方法选择理由</td><td>${renderAcademicMarkdown(step.methodChoiceReason)}</td></tr>`,
        );
      }
      if (step.newAssumptions) {
        fieldRows.push(
          `<tr><td>新增假设与有效域</td><td>${renderAcademicMarkdown(step.newAssumptions)}</td></tr>`,
        );
      }
      if (step.checksPerformed) {
        fieldRows.push(
          `<tr><td>独立交叉检验</td><td>${renderAcademicMarkdown(step.checksPerformed)}</td></tr>`,
        );
      }
      if (step.sourceBlockIds && step.sourceBlockIds.length > 0) {
        fieldRows.push(
          `<tr><td>原文锚点</td><td class="mono">${step.sourceBlockIds.map(escapeHtml).join(", ")}</td></tr>`,
        );
      }

      const tablesHtml = (step.tables ?? [])
        .map(
          (tbl) => `<div class="data-table-wrap">
            <div class="data-table-title">${escapeHtml(tbl.title)}</div>
            <table class="data-table">
              <thead><tr>${tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
              <tbody>${tbl.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
            </table>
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
          return `<figure class="fig-frame" id="fig-${figCounter}">
            <div class="fig-head">
              <div class="fig-title"><span class="sec-num">Fig. ${figCounter}</span> ${escapeHtml(fig.title)}</div>
              <div class="fig-controls no-print">
                ${hasInteractive ? `<button type="button" class="mini-btn" data-toggle-log="${domId}">Log / Linear</button>` : ""}
                ${hasInteractive ? `<button type="button" class="mini-btn" data-export-csv="${domId}">CSV</button>` : ""}
                ${hasInteractive && hasStatic ? `<button type="button" class="mini-btn" data-toggle-static="${domId}">HD Static</button>` : ""}
              </div>
            </div>
            ${hasInteractive ? `<div id="${domId}" class="chart-host"></div>` : ""}
            ${hasStatic ? `<div class="static-img-wrap${hasInteractive ? " is-hidden" : ""}" data-static-for="${domId}"><img src="${staticDataUri}" alt="${escapeHtml(fig.title)}" /></div>` : ""}
            ${fig.caption ? `<figcaption class="fig-cap">${escapeHtml(fig.caption)}${fig.runId ? ` <span class="mono">[${escapeHtml(fig.runId)}]</span>` : ""}</figcaption>` : ""}
          </figure>`;
        })
        .join("");

      const runsHtml = (step.hydratedRuns ?? [])
        .filter((r) => r.code || r.stdout)
        .map(
          (run) => `<details class="code-details">
            <summary>
              <span>可复现计算记录 · <span class="mono">${escapeHtml(run.runId)}</span> (${escapeHtml(run.operation)} · ${escapeHtml(run.status)})</span>
              ${run.code ? `<button type="button" class="mini-btn copy-code-btn no-print">复制脚本</button>` : ""}
            </summary>
            ${run.code ? `<pre class="code-pre"><code>${escapeHtml(run.code)}</code></pre>` : ""}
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
          <div class="step-title"><span class="step-code">${escapeHtml(step.stepId)}</span> ${escapeHtml(step.title)}</div>
          <div class="step-badges">
            <span class="meta-tag ${statusClass}">${escapeHtml(step.derivationStatus.toUpperCase())}</span>
            <span class="meta-tag">${escapeHtml(step.originKind.toUpperCase())}</span>
            ${(step.runIds ?? []).map((id) => `<span class="meta-tag accent">RUN ${escapeHtml(id.slice(-8))}</span>`).join("")}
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
    `<a href="#sec-goal" class="toc-link"><span>§ 0 问题目标与约定</span><span class="toc-st">GOAL</span></a>`,
    `<a href="#sec-kb" class="toc-link"><span>§ 1 三通道知识库路由</span><span class="toc-st">${kbHits}</span></a>`,
    ...report.steps.map(
      (s, i) =>
        `<a href="#sec-step-${i + 1}" class="toc-link"><span>§ 2.${i + 1} ${escapeHtml(s.stepId)} ${escapeHtml(s.title.slice(0, 14))}</span><span class="toc-st">${s.derivationStatus === "supported_under_assumptions" ? "PASS" : "STEP"}</span></a>`,
    ),
    `<a href="#sec-audit" class="toc-link"><span>§ 3 独立检验与失败路线</span><span class="toc-st">AUDIT</span></a>`,
    `<a href="#sec-summary" class="toc-link"><span>§ 4 最终解答与方法沉淀</span><span class="toc-st">END</span></a>`,
  ].join("");

  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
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
  .toc-st { font-family: var(--font-mono); font-size: 9.5px; color: var(--muted); }
  .paper {
    background: var(--surface); border: 1px solid var(--line); border-radius: 6px;
    padding: 28px 34px 36px; min-width: 0;
  }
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
    font-family: var(--font-ui);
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
  .kb-table th, .data-table th {
    text-align: left; padding: 6px 9px; background: var(--surface-2);
    border-bottom: 1px solid var(--line-strong); font-family: var(--font-mono);
    font-size: 10.5px; color: var(--muted); text-transform: uppercase;
  }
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
    margin: 10px 0; padding: 11px 48px 11px 16px;
    background: var(--surface-2); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line);
    position: relative; overflow-x: auto; text-align: center;
  }
  .eq-num {
    position: absolute; right: 12px; top: 50%; transform: translateY(-50%);
    font-family: var(--font-serif); font-size: 12.5px; color: var(--muted);
  }
  .inline-display-math { margin: 8px 0; overflow-x: auto; text-align: center; }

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

  .summary-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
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
    .layout { grid-template-columns: 1fr; padding: 12px; }
    .toc { position: static; max-height: none; }
    .summary-grid, .diff-grid { grid-template-columns: 1fr; }
  }
  @media print {
    body { background: #ffffff !important; color: #102023 !important; }
    .toc, .no-print { display: none !important; }
    .layout { display: block; max-width: none; padding: 0; }
    .paper { border: 0; padding: 0; }
    .step-card, .fig-frame, .panel-warn, .panel-ans { break-inside: avoid; }
    @page { size: A4; margin: 14mm 15mm; }
  }
</style>
</head>
<body>
<div class="layout">
  <aside class="toc no-print">
    <div class="toc-head">Outline · 解题目录</div>
    ${tocItems}
  </aside>

  <main class="paper">
    <header class="paper-header">
      <div class="paper-kicker">
        <span>TSUNAMI SCI · TECHNICAL DERIVATION &amp; SOLUTION REPORT</span>
        <span>${escapeHtml(report.reportId)} · ${escapeHtml(report.updatedAt.slice(0, 19).replace("T", " "))} UTC</span>
      </div>
      <div class="paper-title-row">
        <h1 class="paper-title">${escapeHtml(report.title)}</h1>
        <div class="header-actions no-print">
          <button type="button" class="btn" id="themeToggle">切换主题</button>
          <button type="button" class="btn primary" onclick="window.print()">打印 PDF</button>
        </div>
      </div>
      <div class="meta-bar">
        <span class="meta-tag accent">MODE: ${escapeHtml(report.mode.toUpperCase())}</span>
        <span class="meta-tag accent">KB: A(${report.knowledgeRoute.channelA.length}) · M(${report.knowledgeRoute.channelM.length}) · B(${report.knowledgeRoute.channelB.length})</span>
        <span class="meta-tag ok">STEPS: ${report.steps.length}</span>
        <span class="meta-tag">CONVENTIONS: ${escapeHtml(conventionsSummary.slice(0, 88))}</span>
      </div>
    </header>

    <section class="doc-sec" id="sec-goal">
      <div class="sec-h"><h2><span class="sec-num">§ 0</span>问题目标、已知条件与符号约定</h2></div>
      <div class="prose">${renderAcademicMarkdown(report.goal.question)}</div>
      ${report.goal.targetExpression ? `<div class="eq-block">${renderKatex(report.goal.targetExpression, true)}<span class="eq-num">Target</span></div>` : ""}
      ${
        report.goal.knownConditions.length > 0 ||
        report.goal.conventions.length > 0 ||
        report.goal.assumptionsAndScope.length > 0
          ? `<table class="field-table"><tbody>
              ${report.goal.knownConditions.length > 0 ? `<tr><td>已知条件</td><td>${report.goal.knownConditions.map(escapeHtml).join("；")}</td></tr>` : ""}
              ${report.goal.conventions.length > 0 ? `<tr><td>单位与符号约定</td><td>${report.goal.conventions.map((c) => `<strong>${escapeHtml(c.name)}</strong>: ${escapeHtml(c.value)}`).join(" · ")}</td></tr>` : ""}
              ${report.goal.assumptionsAndScope.length > 0 ? `<tr><td>适用范围与假设</td><td>${report.goal.assumptionsAndScope.map(escapeHtml).join("；")}</td></tr>` : ""}
            </tbody></table>`
          : ""
      }
    </section>

    <section class="doc-sec" id="sec-kb">
      <div class="sec-h">
        <h2><span class="sec-num">§ 1</span>自动知识库检索依据与方法路由</h2>
        <span class="mono muted" style="font-size:11px;">${escapeHtml(report.knowledgeRoute.status.toUpperCase())}${report.knowledgeRoute.durationMs ? ` · ${report.knowledgeRoute.durationMs}ms` : ""}</span>
      </div>
      ${
        kbRows.length > 0
          ? `<table class="kb-table">
              <thead><tr><th>通道</th><th>来源 / 标识</th><th>关键依据、约定边界或变换策略</th><th>定位</th></tr></thead>
              <tbody>${kbRows.join("")}</tbody>
            </table>`
          : `<p class="muted">${escapeHtml(report.knowledgeRoute.note ?? "本地知识库未命中直接条目，基于第一性原理与内置符号/数值计算求解。")}</p>`
      }
    </section>

    <section class="doc-sec" id="sec-steps">
      <div class="sec-h"><h2><span class="sec-num">§ 2</span>结构化分步推导与数值求解</h2></div>
      ${stepsHtml || `<p class="muted">暂无步骤记录。</p>`}
    </section>

    <section class="doc-sec" id="sec-audit">
      <div class="sec-h"><h2><span class="sec-num">§ 3</span>独立交叉检验、失败路线与适用边界</h2></div>
      ${
        report.summary.independentChecks.length > 0
          ? `<table class="data-table">
              <thead><tr><th>检验类别</th><th>状态</th><th>证据与结果</th></tr></thead>
              <tbody>${report.summary.independentChecks
                .map(
                  (chk) =>
                    `<tr><td><strong>${escapeHtml(chk.kind)}</strong></td><td class="mono">${escapeHtml(chk.status.toUpperCase())}</td><td>${escapeHtml(chk.detail)}${chk.runId ? ` <span class="mono muted">[${escapeHtml(chk.runId)}]</span>` : ""}</td></tr>`,
                )
                .join("")}</tbody>
            </table>`
          : ""
      }
      <div class="summary-grid">
        <div class="panel-warn">
          <div class="box-kicker" style="color:var(--warning);">FAILED ROUTES &amp; VALIDITY BOUNDARIES</div>
          ${
            report.summary.failedRoutes.length > 0 ||
            report.summary.openQuestions.length > 0
              ? `<ul>${[
                  ...report.summary.failedRoutes.map(
                    (f) =>
                      `<li><strong>已排除路线：</strong>${escapeHtml(f)}</li>`,
                  ),
                  ...report.summary.openQuestions.map(
                    (q) =>
                      `<li><strong>适用限制/疑点：</strong>${escapeHtml(q)}</li>`,
                  ),
                ].join("")}</ul>`
              : `<p class="muted">本次推导未记录失败路线或未决疑点。</p>`
          }
        </div>
        <div class="panel-ans" id="sec-summary">
          <div class="box-kicker" style="color:var(--accent-strong);">EXECUTIVE SOLUTION SUMMARY</div>
          ${report.summary.finalFormulaLatex ? `<div class="eq-block" style="margin:6px 0 8px;">${renderKatex(report.summary.finalFormulaLatex, true)}<span class="eq-num">Result</span></div>` : ""}
          ${
            report.summary.finalAnswerBullets.length > 0
              ? `<ul>${report.summary.finalAnswerBullets.map((b) => `<li>${renderAcademicMarkdown(b)}</li>`).join("")}</ul>`
              : `<p class="muted">详见上方各推导步骤。</p>`
          }
        </div>
      </div>
      ${
        report.summary.candidateMethodCard
          ? `<div class="mc-box">
              <div class="box-kicker" style="color:var(--accent-strong);">DISTILLED 4-TUPLE METHODCARD${report.summary.promotedCardId ? ` · PROMOTED (${escapeHtml(report.summary.promotedCardId)})` : ""}</div>
              <div><strong>Mathematical Form:</strong> ${escapeHtml(report.summary.candidateMethodCard.mathematicalForm)}</div>
              <div><strong>Core Obstacle:</strong> ${escapeHtml(report.summary.candidateMethodCard.coreObstacle)}</div>
              <div><strong>Transformation Effect:</strong> ${escapeHtml(report.summary.candidateMethodCard.transformationEffect)}</div>
              <div><strong>Validity Regime:</strong> ${escapeHtml(report.summary.candidateMethodCard.validityRegime)}</div>
            </div>`
          : ""
      }
    </section>
  </main>
</div>

${echartsScriptTag}
<script>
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

    return {
      animation: false,
      color: palette,
      tooltip: { trigger: 'axis', backgroundColor: isDark ? '#111a1c' : '#ffffff', borderColor: axisColor, textStyle: { color: isDark ? '#e2eeee' : '#102023', fontSize: 11 } },
      legend: { type: 'scroll', top: 4, right: 16, itemWidth: 16, itemHeight: 2, icon: 'rect', textStyle: { color: labelColor, fontSize: 11 } },
      grid: { left: 68, right: 20, top: 36, bottom: 44, show: true, borderColor: axisColor, borderWidth: 1 },
      dataZoom: [{ type: 'inside' }],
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
      series: (spec.series || []).map(function(s, idx) {
        var pts = (s.data || []).map(function(p) {
          var xv = p[0];
          var yv = p[1];
          if (xType === 'log' && typeof xv === 'number' && xv <= 0) return null;
          if (yType === 'log' && typeof yv === 'number' && yv <= 0) return [xv, null];
          return [xv, yv];
        }).filter(Boolean);
        return {
          name: s.name,
          type: s.type === 'scatter' ? 'scatter' : s.type === 'bar' ? 'bar' : 'line',
          showSymbol: Boolean(s.showSymbol),
          lineStyle: { width: 1.9, type: s.lineStyle || (idx === 2 ? 'dashed' : 'solid') },
          data: pts
        };
      })
    };
  }

  function renderAllCharts() {
    if (typeof echarts === 'undefined') return;
    var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    CHARTS.forEach(function(item) {
      var el = document.getElementById(item.domId);
      if (!el) return;
      if (!instances[item.domId]) {
        instances[item.domId] = echarts.init(el, null, { renderer: 'svg' });
        logState[item.domId] = Boolean(item.spec && item.spec.yAxis && item.spec.yAxis.scale === 'log');
      }
      instances[item.domId].setOption(buildOption(item.spec, isDark, logState[item.domId]), true);
    });
  }

  renderAllCharts();
  window.addEventListener('resize', function() {
    Object.keys(instances).forEach(function(k) { instances[k].resize(); });
  });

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
      btn.textContent = showingStatic ? 'HD Static' : 'Interactive';
    });
  });

  document.querySelectorAll('[data-export-csv]').forEach(function(btn) {
    btn.addEventListener('click', function() {
      var id = btn.getAttribute('data-export-csv');
      var entry = CHARTS.find(function(c) { return c.domId === id; });
      if (!entry || !entry.spec) return;
      var rows = ['series,x,y'];
      (entry.spec.series || []).forEach(function(s) {
        (s.data || []).forEach(function(p) {
          rows.push(JSON.stringify(s.name) + ',' + p[0] + ',' + p[1]);
        });
      });
      var blob = new Blob([rows.join('\\n')], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = id + '.csv';
      a.click();
    });
  });

  document.querySelectorAll('.copy-code-btn').forEach(function(btn) {
    btn.addEventListener('click', function(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var pre = btn.closest('details') && btn.closest('details').querySelector('.code-pre');
      if (!pre || !navigator.clipboard) return;
      navigator.clipboard.writeText(pre.textContent || '');
      btn.textContent = '已复制';
      setTimeout(function() { btn.textContent = '复制脚本'; }, 1400);
    });
  });
})();
</script>
</body>
</html>`;
}

export function exportSolveReportHtml(
  projectRoot: string,
  report: SciSolveReport,
  options: { targetPath?: string; defaultTheme?: "light" | "dark" } = {},
): SciSolveReportExportResult {
  const html = compileSolveReportToHtml(projectRoot, report, {
    defaultTheme: options.defaultTheme,
  });
  const dir = reportDir(projectRoot, report.reportId);
  fs.mkdirSync(dir, { recursive: true });
  const filename = `${slugifyReportFilename(report.title, report.reportId)}.html`;
  const absolutePath = options.targetPath
    ? path.resolve(options.targetPath)
    : path.join(dir, filename);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, html, "utf8");
  const relativePath = path
    .relative(path.resolve(projectRoot), absolutePath)
    .replace(/\\/g, "/");
  saveSciReport(projectRoot, {
    ...report,
    exportedHtmlPath: relativePath.startsWith("..")
      ? absolutePath
      : relativePath,
  });
  return {
    ok: true,
    reportId: report.reportId,
    format: "html",
    absolutePath,
    relativePath: relativePath.startsWith("..") ? absolutePath : relativePath,
    bytes: Buffer.byteLength(html, "utf8"),
    html,
  };
}
