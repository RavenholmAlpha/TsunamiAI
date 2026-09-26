import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Button,
  EmptyState,
  IconButton,
  ListRow,
  PanelHeader,
  StatusBadge,
} from "../src/renderer/ui/index.js";

describe("shared UI primitives", () => {
  it("renders semantic status labels with a data status", () => {
    const html = renderToStaticMarkup(
      <StatusBadge status="running" label="Running" />,
    );
    expect(html).toContain('data-status="running"');
    expect(html).toContain("Running");
  });

  it("adds a shared focus-visible class to interactive primitives", () => {
    const html = renderToStaticMarkup(
      <>
        <Button>Run</Button>
        <IconButton label="Close">×</IconButton>
      </>,
    );
    expect(html).toContain("ui-focus-ring");
    expect(html).toContain('aria-label="Close"');
  });

  it("supports compact and actionable empty states", () => {
    const html = renderToStaticMarkup(
      <EmptyState
        variant="disconnected"
        title="Not connected"
        action={<Button>Connect</Button>}
      />,
    );
    expect(html).toContain('data-variant="disconnected"');
    expect(html).toContain("Connect");
  });

  it("composes panel headers and list rows with accessible structure", () => {
    const html = renderToStaticMarkup(
      <PanelHeader title="Sessions" action={<Button size="sm">New</Button>} />,
    );
    expect(html).toContain("ui-panel-header");
    expect(html).toContain("Sessions");
    expect(
      renderToStaticMarkup(<ListRow title="main" description="Ready" />),
    ).toContain('role="listitem"');
  });
});
