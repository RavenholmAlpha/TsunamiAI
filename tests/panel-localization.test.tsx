import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GoalPanel } from "../src/renderer/GoalPanel.js";
import { McpSettings } from "../src/renderer/McpSettings.js";
import { SchedulePanel } from "../src/renderer/SchedulePanel.js";

describe("panel localization copy", () => {
  it("keeps English defaults for MCP and scheduler panels", () => {
    const mcp = renderToStaticMarkup(
      <McpSettings servers={[]} onRequest={async () => undefined} />,
    );
    const schedule = renderToStaticMarkup(
      <SchedulePanel schedules={[]} onRun={async () => undefined} />,
    );
    expect(mcp).toContain("Servers");
    expect(mcp).toContain("No MCP servers configured.");
    expect(schedule).toContain("Automations");
    expect(schedule).toContain("No scheduled runs.");
  });

  it("uses localized labels supplied by the host", () => {
    const mcp = renderToStaticMarkup(
      <McpSettings
        servers={[]}
        labels={{ title: "Serveurs", add: "Ajouter", empty: "Aucun serveur" }}
        onRequest={async () => undefined}
      />,
    );
    const goals = renderToStaticMarkup(
      <GoalPanel
        goals={[]}
        labels={{ title: "Objectifs", empty: "Aucun objectif" }}
        onRequest={async () => []}
      />,
    );
    const schedule = renderToStaticMarkup(
      <SchedulePanel
        schedules={[]}
        labels={{ title: "Automatisations", empty: "Aucune exécution" }}
        onRun={async () => undefined}
      />,
    );
    expect(mcp).toContain("Serveurs");
    expect(mcp).toContain("Ajouter");
    expect(mcp).toContain("Aucun serveur");
    expect(goals).toContain("Objectifs");
    expect(goals).toContain("Aucun objectif");
    expect(schedule).toContain("Automatisations");
    expect(schedule).toContain("Aucune exécution");
  });
});
