import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TerminalPanel } from "../src/renderer/TerminalPanel.js";

const request = async () => ({ terminalId: "term-test" });
const subscribe = () => () => {};

describe("TerminalPanel", () => {
  it("renders an xterm host and an accessible fallback input", () => {
    const html = renderToStaticMarkup(
      <TerminalPanel
        projectId="p"
        language="en-US"
        request={request}
        subscribe={subscribe}
      />,
    );
    expect(html).toContain("terminal-xterm");
    expect(html).toContain('aria-label="Command"');
  });
});
