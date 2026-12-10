import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RightDock } from "../src/renderer/RightDock.js";
import {
  dockWindowDelta,
  nextDockPanel,
  normalizeDockPanel,
} from "../src/renderer/rightDockState.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const request = async () => [];
const subscribe = () => () => {};

describe("right workspace dock", () => {
  it("normalizes invalid persisted panels and accepts a requested panel", () => {
    expect(normalizeDockPanel("unknown")).toBeUndefined();
    expect(nextDockPanel(undefined, "files")).toBe("files");
    expect(normalizeDockPanel("pull-requests")).toBe("pull-requests");
  });

  it("grows the window by the dock width and gives back only what it took", () => {
    // Opening a 380px dock asks for 380px more window.
    expect(dockWindowDelta(0, 380, 0)).toBe(380);
    // Widening the dock by drag asks for the difference.
    expect(dockWindowDelta(380, 900, 380)).toBe(520);
    // Closing returns everything the window actually grew.
    expect(dockWindowDelta(900, 0, 900)).toBe(-900);
    // If the screen edge capped growth at 200px, closing returns only 200px.
    expect(dockWindowDelta(380, 0, 200)).toBe(-200);
    // Narrowing the dock never shrinks below the user's own window size.
    expect(dockWindowDelta(900, 600, 100)).toBe(-100);
    expect(dockWindowDelta(500, 500, 500)).toBe(0);
  });

  it("renders a labelled rail and the selected panel", () => {
    const html = renderToStaticMarkup(
      <RightDock
        activePanel="files"
        onPanelChange={() => {}}
        onClose={() => {}}
        width={380}
        onWidthChange={() => {}}
        isNarrow={false}
        projectId="p"
        language="en-US"
        request={request}
        subscribe={subscribe}
      />,
    );
    expect(html).toContain('aria-label="Files"');
    expect(html).toContain("file-explorer");
  });

  it("shows a usable compact chat for the selected session", () => {
    const html = renderToStaticMarkup(
      <RightDock
        activePanel="chat"
        onPanelChange={() => {}}
        onClose={() => {}}
        width={380}
        onWidthChange={() => {}}
        isNarrow={false}
        sessionId="session-1"
        snapshot={
          {
            messages: [
              {
                id: "m",
                sessionId: "session-1",
                role: "assistant",
                text: "Recent answer",
                createdAt: "2026-01-01T00:00:00Z",
              },
            ],
          } as AppSnapshot
        }
        language="en-US"
        request={request}
        subscribe={subscribe}
        onChatSend={async () => true}
      />,
    );
    expect(html).toContain("Recent answer");
    expect(html).toContain('aria-label="Side chat message"');
    expect(html).toContain('aria-label="Send side chat message"');
  });

  it("lists only the current conversation's sub-agents", () => {
    const snapshot = {
      sessions: [
        { id: "parent", projectId: "p", title: "Parent" },
        { id: "c1", projectId: "p", title: "Mine", parentSessionId: "parent" },
        { id: "c2", projectId: "p", title: "Other", parentSessionId: "x" },
      ],
      runs: [
        {
          id: "r1",
          sessionId: "c1",
          status: "succeeded",
          startedAt: new Date(0).toISOString(),
        },
      ],
    } as unknown as AppSnapshot;
    const html = renderToStaticMarkup(
      <RightDock
        activePanel="agents"
        onPanelChange={() => {}}
        onClose={() => {}}
        width={380}
        onWidthChange={() => {}}
        isNarrow={false}
        projectId="p"
        sessionId="parent"
        snapshot={snapshot}
        language="en-US"
        request={request}
        subscribe={subscribe}
      />,
    );
    expect(html).toContain('aria-label="Sub-agents"');
    expect(html).toContain("Mine");
    expect(html).not.toContain("Other");
    expect(html).toContain("Merge");
  });

  it("renders the artifacts panel with zh-CN copy and no duplicate heading", () => {
    const html = renderToStaticMarkup(
      <RightDock
        activePanel="artifacts"
        onPanelChange={() => {}}
        onClose={() => {}}
        width={380}
        onWidthChange={() => {}}
        isNarrow={false}
        projectId="p"
        language="zh-CN"
        request={request}
        subscribe={subscribe}
      />,
    );
    expect(html).toContain("工件与附件");
    expect(html).toContain("暂无附件或工件。");
    expect(html).not.toContain("Attachments");
    // The dock header already carries the panel title, so the panel body must
    // not repeat it with its own heading.
    expect(html).not.toContain("<h2>");
  });

  it("localizes run statuses instead of printing the raw enum", () => {
    const snapshot = {
      runs: [
        {
          id: "r1",
          sessionId: "s1",
          status: "succeeded",
          startedAt: new Date(0).toISOString(),
        },
      ],
    } as unknown as AppSnapshot;
    const html = renderToStaticMarkup(
      <RightDock
        activePanel="runs"
        onPanelChange={() => {}}
        onClose={() => {}}
        width={380}
        onWidthChange={() => {}}
        isNarrow={false}
        language="zh-CN"
        snapshot={snapshot}
        request={request}
        subscribe={subscribe}
      />,
    );
    expect(html).toContain("已完成");
    expect(html).toContain("status-pill succeeded");
    expect(html).not.toContain(">succeeded<");
  });
});
