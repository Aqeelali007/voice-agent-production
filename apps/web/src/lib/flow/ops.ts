import type {
  AgentSpec,
  NodeType,
  WorkflowEdge,
  WorkflowNode,
} from "@voice/agent-config";

// Editing operations on an agent's call flow. Pure functions over the spec's workflow, so the
// editor's state stays the spec itself (no second model to keep in sync) and each rule is testable.

export type Workflow = AgentSpec["workflow"];
export type EdgeKind = WorkflowEdge["kind"];

export const BRANCHING = new Set<NodeType>([
  "intent_classification",
  "condition",
  "decision_branch",
]);
export const COLLECTS = new Set<NodeType>([
  "customer_identification",
  "information_collection",
]);
export const USES_TOOL = new Set<NodeType>(["tool_execution", "api_request"]);

/** How each step type reads in the editor, in the brief's words. */
export const NODE_TYPE_LABELS: Record<NodeType, string> = {
  call_start: "Call start",
  greeting: "Greeting",
  customer_identification: "Customer identification",
  user_input: "User input",
  intent_classification: "Intent classification",
  information_collection: "Information collection",
  condition: "Condition",
  decision_branch: "Decision branch",
  knowledge_retrieval: "Knowledge retrieval",
  tool_execution: "Tool execution",
  api_request: "API request",
  llm_response: "LLM response",
  human_handoff: "Human handoff",
  confirmation: "Confirmation",
  error_handling: "Error handling",
  retry: "Retry",
  call_ending: "Call ending",
  post_call_action: "Post-call action",
};

export const EDGE_KIND_LABELS: Record<EdgeKind, string> = {
  next: "Next step",
  branch: "Branch",
  fallback: "If it fails / goes back",
  escalation: "Escalation",
};

/** An id not used by any step or connection: `base`, then base_2, base_3… */
export function uniqueId(workflow: Workflow, base: string) {
  const taken = new Set([
    ...workflow.nodes.map((n) => n.id),
    ...workflow.edges.map((e) => e.id),
  ]);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

export function addNode(
  workflow: Workflow,
  type: NodeType,
  position: { x: number; y: number },
) {
  const id = uniqueId(workflow, type);
  const node: WorkflowNode = {
    id,
    type,
    name: NODE_TYPE_LABELS[type],
    position,
  };
  return { workflow: { ...workflow, nodes: [...workflow.nodes, node] }, id };
}

/** Changes a step's fields; the id never changes, since connections point at it. */
export function updateNode(
  workflow: Workflow,
  id: string,
  patch: Partial<Omit<WorkflowNode, "id">>,
): Workflow {
  return {
    ...workflow,
    nodes: workflow.nodes.map((n) =>
      n.id === id ? clean({ ...n, ...patch }) : n,
    ),
  };
}

/** Removes a step and every connection to or from it. */
export function removeNode(workflow: Workflow, id: string): Workflow {
  return {
    nodes: workflow.nodes.filter((n) => n.id !== id),
    edges: workflow.edges.filter((e) => e.source !== id && e.target !== id),
  };
}

/**
 * Connects two steps. Without a kind it picks the usual one: a branch out of a decision step, the
 * next step otherwise, or a fallback if the step already has its next step. Two steps have at most
 * one connection (change its kind instead), and a step can't connect to itself.
 */
export function connect(
  workflow: Workflow,
  source: string,
  target: string,
  kind?: EdgeKind,
): { workflow: Workflow; id?: string } {
  const from = workflow.nodes.find((n) => n.id === source);
  if (
    !from ||
    source === target ||
    !workflow.nodes.some((n) => n.id === target)
  )
    return { workflow };
  const outgoing = workflow.edges.filter((e) => e.source === source);
  const chosen: EdgeKind =
    kind ??
    (BRANCHING.has(from.type)
      ? "branch"
      : outgoing.some((e) => e.kind === "next")
        ? "fallback"
        : "next");
  if (outgoing.some((e) => e.target === target)) return { workflow };
  const id = uniqueId(workflow, `${source}_to_${target}`.slice(0, 60));
  const edge: WorkflowEdge = { id, source, target, kind: chosen };
  return { workflow: { ...workflow, edges: [...workflow.edges, edge] }, id };
}

export function updateEdge(
  workflow: Workflow,
  id: string,
  patch: Partial<Pick<WorkflowEdge, "kind" | "condition">>,
): Workflow {
  return {
    ...workflow,
    edges: workflow.edges.map((e) =>
      e.id === id ? clean({ ...e, ...patch }) : e,
    ),
  };
}

export function removeEdge(workflow: Workflow, id: string): Workflow {
  return { ...workflow, edges: workflow.edges.filter((e) => e.id !== id) };
}

// Optional text left empty in a form means "not set" (the spec rejects empty strings). Required text
// (a step's name) stays, even empty, so it's reported as "can't be empty" rather than vanishing.
const OPTIONAL_TEXT = new Set([
  "purpose",
  "instructions",
  "say",
  "expects",
  "tool",
  "condition",
]);

function clean<T extends object>(item: T): T {
  return Object.fromEntries(
    Object.entries(item).filter(
      ([key, v]) => v !== undefined && !(v === "" && OPTIONAL_TEXT.has(key)),
    ),
  ) as T;
}
