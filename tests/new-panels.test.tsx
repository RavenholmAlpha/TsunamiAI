import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandPalette } from "../src/renderer/CommandPalette.js";
import { ErrorBoundary } from "../src/renderer/ErrorBoundary.js";
import { TerminalPanel } from "../src/renderer/TerminalPanel.js";
import { WorktreePanel } from "../src/renderer/WorktreePanel.js";

const noopRequest = async () => [];
const noopSubscribe = () => () => {};

describe("new renderer panels", () => {
  it("renders the command palette only when open", () => {
    const closed = renderToStaticMarkup(
      <CommandPalette
        open={false}
        onClose={() => {}}
        onPick={() => {}}
        sessions={[]}
        language="en-US"
      />,
    );
    expect(closed).toBe("");
    const open = renderToStaticMarkup(
      <CommandPalette
        open
        onClose={() => {}}
        onPick={() => {}}
        sessions={[{ id: "s1", title: "Fix login", projectId: "p" }]}
        language="en-US"
      />,
    );
    expect(open).toContain('role="dialog"');
    expect(open).toContain("Fix login");
  });

  it("renders an accessible terminal with a labelled command input", () => {
    const html = renderToStaticMarkup(
      <TerminalPanel
        projectId="p"
        language="zh-CN"
        request={noopRequest}
        subscribe={noopSubscribe}
      />,
    );
    expect(html).toContain('aria-label="终端"');
    expect(html).toContain('aria-label="命令"');
    expect(html).toContain('aria-live="polite"');
  });

  it("disables the terminal without a project", () => {
    const html = renderToStaticMarkup(
      <TerminalPanel
        language="en-US"
        request={noopRequest}
        subscribe={noopSubscribe}
      />,
    );
    expect(html).toMatch(/<textarea[^>]*disabled/);
  });

  it("renders the worktree panel", () => {
    const html = renderToStaticMarkup(
      <WorktreePanel
        projectId="p"
        rootPath="D:\\code\\app"
        language="en-US"
        request={noopRequest}
      />,
    );
    expect(html.toLowerCase()).toContain("worktree");
  });

  it("passes children through the error boundary when nothing throws", () => {
    const html = renderToStaticMarkup(
      <ErrorBoundary>
        <p>ok</p>
      </ErrorBoundary>,
    );
    expect(html).toBe("<p>ok</p>");
  });
});

describe("vault graph response normalization", () => {
  it("fills missing arrays so the layout never crashes", async () => {
    const { normalizeVaultGraph } = await import(
      "../src/renderer/VaultGraphPanel.js"
    );
    const { buildVaultGraphLayout } = await import(
      "../src/renderer/vaultGraph.js"
    );
    for (const raw of [[], null, "x", { available: true }]) {
      const graph = normalizeVaultGraph(raw);
      expect(graph.commits).toEqual([]);
      expect(() => buildVaultGraphLayout(graph)).not.toThrow();
    }
  });
});
