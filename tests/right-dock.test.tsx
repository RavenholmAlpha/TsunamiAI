import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RightDock } from "../src/renderer/RightDock.js";
import {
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
});
