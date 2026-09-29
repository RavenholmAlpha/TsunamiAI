import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ModelPicker, nextModelIndex } from "../src/renderer/ModelPicker.js";
import type { ProviderConfig } from "../src/shared/contracts.js";

const provider: ProviderConfig = {
  id: "p1",
  name: "Example",
  protocol: "openai-chat",
  baseUrl: "https://example.com",
  modelId: "vision-model",
  contextWindow: 128_000,
  hasCredential: true,
  capabilities: {
    tools: true,
    images: true,
    reasoning: false,
    parallelTools: false,
  },
  enabled: true,
  updatedAt: "2026-01-01",
};

describe("model picker", () => {
  it("wraps keyboard navigation through the filtered options", () => {
    expect(nextModelIndex(0, 2, "ArrowDown")).toBe(1);
    expect(nextModelIndex(1, 2, "ArrowDown")).toBe(0);
    expect(nextModelIndex(1, 2, "Home")).toBe(0);
    expect(nextModelIndex(0, 2, "End")).toBe(1);
  });

  it("renders a shared labelled model trigger", () => {
    const html = renderToStaticMarkup(
      <ModelPicker
        providers={[provider]}
        activeId="p1"
        language="en-US"
        label="Select model"
        onChange={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Select model"');
    expect(html).toContain("vision-model");
  });
});
