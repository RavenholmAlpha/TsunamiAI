import type { AppSnapshot } from "../shared/contracts.js";

export interface WorkspaceSelection {
  projectId?: string;
  sessionId?: string;
}

export function resolveWorkspaceSelection(
  snapshot: AppSnapshot | undefined,
  requested: WorkspaceSelection,
): WorkspaceSelection {
  if (!snapshot) return {};
  const project =
    snapshot.projects.find((item) => item.id === requested.projectId) ??
    (requested.projectId === undefined
      ? snapshot.projects.find(
          (item) =>
            item.id ===
            snapshot.sessions.find(
              (session) => session.id === requested.sessionId,
            )?.projectId,
        )
      : undefined) ??
    snapshot.projects.find(
      (item) => item.id === snapshot.settings.lastProjectId,
    ) ??
    snapshot.projects[0];
  const projectSessions = snapshot.sessions.filter(
    (item) => item.projectId === project?.id,
  );
  const session =
    projectSessions.find((item) => item.id === requested.sessionId) ??
    projectSessions.find(
      (item) =>
        item.id === snapshot.settings.lastSessionId &&
        !item.archived &&
        !item.parentSessionId,
    ) ??
    projectSessions.find((item) => !item.archived && !item.parentSessionId);
  return { projectId: project?.id, sessionId: session?.id };
}
