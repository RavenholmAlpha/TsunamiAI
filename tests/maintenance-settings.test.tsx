import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MaintenanceSettings } from "../src/renderer/MaintenanceSettings.js";

describe("MaintenanceSettings", () => {
  it("renders update and diagnostics controls", () => {
    const html = renderToStaticMarkup(
      <MaintenanceSettings language="en-US" request={async () => ({})} />,
    );
    expect(html).toContain("Updates &amp; diagnostics");
    expect(html).toContain("Check for updates");
    expect(html).toContain("Prepare install");
    expect(html).toContain("Export diagnostics");
  });
});
