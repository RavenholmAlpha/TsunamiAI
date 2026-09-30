import { describe, expect, it } from "vitest";
import { resolveWorkspaceSelection } from "../src/renderer/workspaceState.js";
import type { AppSnapshot, Project, Session } from "../src/shared/contracts.js";

const projects = [
  { id: "project-a", name: "A" },
  { id: "project-b", name: "B" },
] as Project[];
const sessions = [
  { id: "session-b", projectId: "project-b" },
  { id: "session-a", projectId: "project-a" },
] as Session[];
const snapshot = {
  projects,
  sessions,
  settings: { lastProjectId: "project-a" },
} as AppSnapshot;

describe("workspace selection", () => {
  it("restores a session belonging to the saved project, not the newest global session", () => {
    expect(resolveWorkspaceSelection(snapshot, {})).toEqual({
      projectId: "project-a",
      sessionId: "session-a",
    });
  });

  it("rejects a selected session from a different project", () => {
    expect(
      resolveWorkspaceSelection(snapshot, {
        projectId: "project-a",
        sessionId: "session-b",
      }),
    ).toEqual({ projectId: "project-a", sessionId: "session-a" });
  });

  it("restores the saved session within the selected project", () => {
    const another = { id: "session-a2", projectId: "project-a" } as Session;
    expect(
      resolveWorkspaceSelection(
        {
          ...snapshot,
          sessions: [another, ...sessions],
          settings: { ...snapshot.settings, lastSessionId: "session-a" },
        },
        {},
      ),
    ).toEqual({ projectId: "project-a", sessionId: "session-a" });
  });

  it("does not default to archived sessions or child agents", () => {
    expect(
      resolveWorkspaceSelection(
        {
          ...snapshot,
          sessions: [
            { ...sessions[1]!, id: "archived", archived: true },
            { ...sessions[1]!, id: "child", parentSessionId: "session-a" },
            ...sessions,
          ],
        },
        {},
      ),
    ).toEqual({ projectId: "project-a", sessionId: "session-a" });
  });

  it("keeps an explicitly selected archived session in its own project", () => {
    expect(
      resolveWorkspaceSelection(
        { ...snapshot, sessions: [{ ...sessions[1]!, archived: true }] },
        { projectId: "project-a", sessionId: "session-a" },
      ),
    ).toEqual({ projectId: "project-a", sessionId: "session-a" });
  });

  it("leaves a project with no sessions empty instead of borrowing another project", () => {
    expect(
      resolveWorkspaceSelection(
        { ...snapshot, sessions: [sessions[0]!] },
        { projectId: "project-a" },
      ),
    ).toEqual({ projectId: "project-a", sessionId: undefined });
  });

  it("recovers deleted selections and handles an empty snapshot", () => {
    expect(
      resolveWorkspaceSelection(snapshot, {
        projectId: "deleted",
        sessionId: "deleted",
      }),
    ).toEqual({ projectId: "project-a", sessionId: "session-a" });
    expect(
      resolveWorkspaceSelection(
        { ...snapshot, projects: [], sessions: [] },
        {},
      ),
    ).toEqual({ projectId: undefined, sessionId: undefined });
  });
});
