import { describe, expect, it } from "vitest";
import {
  browserUnsupportedMessage,
  buildBrowserAction,
} from "../src/renderer/BrowserPanel.js";
import {
  buildMemorySearchParams,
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
});
