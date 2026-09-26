import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  BrowserPanel,
  browserUnsupportedMessage,
  buildBrowserAction,
} from "../src/renderer/BrowserPanel.js";
import {
  buildMemorySearchParams,
  MemoryPanel,
  memoryUnsupportedMessage,
} from "../src/renderer/MemoryPanel.js";

describe("memory and browser renderer surfaces", () => {
  it("builds scoped memory searches from user input", () => {
    expect(
      buildMemorySearchParams("database", { projectId: "p1", sessionId: "s1" }),
    ).toEqual({ query: "database", projectId: "p1", sessionId: "s1" });
  });

  it("names unsupported memory artifact operations explicitly", () => {
    expect(memoryUnsupportedMessage()).toContain("metadata only");
  });

  it("builds typed browser actions", () => {
    expect(buildBrowserAction("click", { selector: "#save" })).toEqual({
      action: "click",
      selector: "#save",
    });
    expect(
      buildBrowserAction("navigate", { url: "https://example.com" }),
    ).toEqual({
      action: "navigate",
      url: "https://example.com",
    });
  });

  it("names unsupported browser operations explicitly", () => {
    expect(browserUnsupportedMessage()).toContain("not exposed");
  });

  it("renders localized memory and browser copy when labels are provided", () => {
    const memory = renderToStaticMarkup(
      <MemoryPanel
        labels={{
          title: "Mémoire",
          search: "Chercher",
          remember: "Mémoriser",
          empty: "Aucune entrée",
        }}
        onRequest={async () => []}
      />,
    );
    const browser = renderToStaticMarkup(
      <BrowserPanel
        labels={{
          title: "Navigateur",
          open: "Ouvrir",
          close: "Fermer",
          snapshot: "Instantané",
        }}
        onRequest={async () => undefined}
      />,
    );
    expect(memory).toContain("Mémoire");
    expect(memory).toContain("Chercher");
    expect(memory).toContain("Mémoriser");
    expect(browser).toContain("Navigateur");
    expect(browser).toContain("Ouvrir");
    expect(browser).toContain("Fermer");
    expect(browser).toContain("Instantané");
  });
});
