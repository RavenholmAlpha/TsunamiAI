import { describe, expect, it } from "vitest";
import { buildWorkstationCanvas } from "../src/renderer/workstationCanvas.js";
import { buildWorkstationTree } from "../src/renderer/workstationTree.js";
import type { Workstation } from "../src/runtime/workstations.js";

function desk(sessionId: string, parentSessionId?: string): Workstation {
  return {
    sessionId,
    title: `Session ${sessionId}`,
    projectId: "p1",
    projectName: "Tsunami",
    projectRoot: "C:/Tsunami",
    status: "running",
    mode: "execute",
    isChild: Boolean(parentSessionId),
    ...(parentSessionId ? { parentSessionId } : {}),
    live: true,
    locks: [],
    results: 0,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("workstation relationship tree", () => {
  it("keeps session identity and nested parentage from the canvas", () => {
    const canvas = buildWorkstationCanvas([
      desk("root"),
      desk("child", "root"),
      desk("grandchild", "child"),
      desk("other"),
    ]);

    expect(buildWorkstationTree(canvas, "Tsunami")).toEqual({
      id: "project",
      name: "Tsunami",
      children: [
        {
          id: "root",
          name: "Session root",
          children: [
            {
              id: "child",
              name: "Session child",
              children: [
                {
                  id: "grandchild",
                  name: "Session grandchild",
                  children: [],
                },
              ],
            },
          ],
        },
        { id: "other", name: "Session other", children: [] },
      ],
    });
  });

  it("shows orphaned and cyclic sessions once as project children", () => {
    const canvas = buildWorkstationCanvas([
      desk("orphan", "missing"),
      desk("a", "b"),
      desk("b", "a"),
    ]);
    const tree = buildWorkstationTree(canvas, "Tsunami");
    expect(tree.children.map((node) => node.id)).toEqual(["orphan", "a", "b"]);
    expect(tree.children.every((node) => node.children.length === 0)).toBe(
      true,
    );
  });
});
