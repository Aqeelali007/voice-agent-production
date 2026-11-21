import ELK from "elkjs/lib/elk.bundled.js";

import type { Workflow } from "@/lib/flow/ops";

export const STEP_SIZE = { width: 240, height: 76 };

const elk = new ELK();

/** Positions every step top to bottom along the flow (ELK's layered layout). */
export async function layoutWorkflow(workflow: Workflow): Promise<Workflow> {
  const graph = await elk.layout({
    id: "flow",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.spacing.nodeNode": "40",
      "elk.layered.spacing.nodeNodeBetweenLayers": "56",
      "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
    },
    children: workflow.nodes.map((n) => ({ id: n.id, ...STEP_SIZE })),
    edges: workflow.edges
      .filter((e) => e.source !== e.target)
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  });
  const placed = new Map(
    graph.children?.map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]),
  );
  return {
    ...workflow,
    nodes: workflow.nodes.map((n) => ({
      ...n,
      position: placed.get(n.id) ?? n.position,
    })),
  };
}
