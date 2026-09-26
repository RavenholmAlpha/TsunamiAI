import { describe, expect, it } from "vitest";
import { formatAttachmentPreview } from "../src/renderer/ArtifactPanel.js";
import { goalActionForStatus } from "../src/renderer/GoalPanel.js";
import { buildMcpConfigCommand } from "../src/renderer/McpSettings.js";
import { getDisabledScheduleActions } from "../src/renderer/SchedulePanel.js";

describe("renderer product surfaces", () => {
  it("uses the MCP action + config schema for add and explicit ids for mutations", () => {
    expect(
      buildMcpConfigCommand("add", {
        id: "files",
        name: "Files",
        transport: "stdio",
        command: "npx server",
      }),
    ).toEqual({
      action: "add",
      config: {
        id: "files",
        name: "Files",
        transport: "stdio",
        command: "npx server",
      },
    });
    expect(
      buildMcpConfigCommand(
        "toggle",
        { id: "files", name: "Files", transport: "stdio" },
        true,
      ),
    ).toEqual({ action: "toggle", id: "files", enabled: true });
  });

  it("maps durable goal states to lifecycle actions", () => {
    expect(goalActionForStatus("draft")).toBe("startGoal");
    expect(goalActionForStatus("active")).toBe("pauseGoal");
    expect(goalActionForStatus("paused")).toBe("resumeGoal");
    expect(goalActionForStatus("completed")).toBeUndefined();
  });

  it("exposes scheduler mutations when Host methods exist", () => {
    expect(getDisabledScheduleActions()).toEqual([]);
  });

  it("creates a useful attachment metadata preview", () => {
    expect(
      formatAttachmentPreview({
        id: "a",
        name: "report.txt",
        mimeType: "text/plain",
        sizeBytes: 12,
      }),
    ).toBe("report.txt · text/plain · 12 bytes");
  });
});
