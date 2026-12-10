import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PullRequestPanel } from "../src/renderer/PullRequestPanel.js";

describe("PullRequestPanel", () => {
  it("renders the create form with labelled fields", () => {
    const html = renderToStaticMarkup(
      <PullRequestPanel
        projectId="p"
        language="en-US"
        request={async () => []}
        openExternal={() => {}}
      />,
    );
    expect(html).toContain('aria-label="Create pull request"');
    expect(html).toContain("Title");
    expect(html).toContain("Base branch (optional)");
    expect(html).toContain("Create PR");
  });
});
