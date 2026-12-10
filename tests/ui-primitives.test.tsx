import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  Button,
  EmptyState,
  IconButton,
  ListRow,
  PanelHeader,
  SegmentedControl,
  Slider,
  StatusBadge,
  Switch,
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

  it("renders Slider, Switch, and SegmentedControl with accessible semantics", () => {
    const html = renderToStaticMarkup(
      <>
        <Button size="xs">Compact</Button>
        <Slider
          label="Contrast"
          min={10}
          max={90}
          value={65}
          defaultMarker={50}
          valueText="65"
          onChange={() => {}}
        />
        <Switch checked label="Enabled" onChange={() => {}} />
        <SegmentedControl
          role="tablist"
          value="a"
          onChange={() => {}}
          options={[
            { value: "a", label: "First" },
            { value: "b", label: "Second" },
          ]}
        />
      </>,
    );
    expect(html).toContain("ui-button-xs");
    expect(html).toContain("ui-slider-input");
    expect(html).toContain("ui-slider-reset");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('aria-selected="true"');
  });
});
