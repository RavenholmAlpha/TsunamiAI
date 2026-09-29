import type { WorkstationCanvas } from "./workstationCanvas.js";

export interface WorkstationTreeNode {
  id: string;
  name: string;
  children: WorkstationTreeNode[];
}

export function buildWorkstationTree(
  canvas: WorkstationCanvas,
  projectName: string,
): WorkstationTreeNode {
  const nodes = new Map(
    canvas.cards.map(({ desk }) => [
      desk.sessionId,
      {
        id: desk.sessionId,
        name: desk.title,
        children: [],
      } as WorkstationTreeNode,
    ]),
  );
  const linked = new Set<string>();
  for (const link of canvas.links) {
    const parent = nodes.get(link.parentSessionId);
    const child = nodes.get(link.childSessionId);
    if (!parent || !child) continue;
    parent.children.push(child);
    linked.add(child.id);
  }
  return {
    id: "project",
    name: projectName,
    children: canvas.cards
      .map(({ desk }) => nodes.get(desk.sessionId)!)
      .filter((node) => !linked.has(node.id)),
  };
}
