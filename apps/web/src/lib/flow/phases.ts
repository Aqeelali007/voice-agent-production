import {
  type AgentSpec,
  type NodeType,
  validateWorkflow,
  type WorkflowEdge,
  type WorkflowIssue,
  type WorkflowNode,
} from "@voice/agent-config";

import {
  BRANCHING,
  connect,
  EDGE_KIND_LABELS,
  removeEdge,
  removeNode,
  updateEdge,
  USES_TOOL,
  type Workflow,
} from "@/lib/flow/ops";

// The simple call flow: a projection of the same spec.workflow the detailed editor edits, grouped into
// a few phases by step type, plus the handful of edits a business owner needs. Each edit is a pure
// function returning the new workflow, the reason it isn't possible, or (for an edit that removes or
// bypasses detailed logic) what it would change, to confirm first. No edit adds a flow problem.

export const PHASES = [
  { id: "greeting", title: "Greeting", types: ["call_start", "greeting"] },
  {
    id: "understand",
    title: "Understand the need",
    types: [
      "user_input",
      "intent_classification",
      "condition",
      "decision_branch",
    ],
  },
  {
    id: "collect",
    title: "Collect information",
    types: [
      "customer_identification",
      "information_collection",
      "confirmation",
    ],
  },
  {
    id: "answer",
    title: "Answer questions",
    types: ["knowledge_retrieval", "llm_response"],
  },
  { id: "act", title: "Take action", types: ["tool_execution", "api_request"] },
  { id: "errors", title: "Error handling", types: ["error_handling", "retry"] },
  { id: "handoff", title: "Hand-off to a person", types: ["human_handoff"] },
  { id: "close", title: "Close", types: ["call_ending", "post_call_action"] },
] as const satisfies { id: string; title: string; types: NodeType[] }[];

export type PhaseId = (typeof PHASES)[number]["id"];
/** A phase and its steps in flow order (the call start is left out: there's nothing to edit on it). */
export type Phase = {
  id: PhaseId;
  title: string;
  steps: WorkflowNode[];
  optional: boolean;
};
export type Edit =
  | { workflow: Workflow }
  | { reason: string }
  | { confirm: string; steps: string[] };

const REQUIRED = new Set<PhaseId>(["greeting", "close"]);

/** Step ids in flow order: breadth-first from the call start over next and branch connections, then the rest. */
export function flowOrder(workflow: Workflow): string[] {
  const start = workflow.nodes.find((n) => n.type === "call_start");
  const seen = new Set(start ? [start.id] : []);
  for (const id of seen)
    for (const e of workflow.edges)
      if (e.source === id && (e.kind === "next" || e.kind === "branch"))
        seen.add(e.target); // a Set iterates what's added during the loop: breadth-first
  for (const n of workflow.nodes) seen.add(n.id);
  return [...seen].filter((id) => workflow.nodes.some((n) => n.id === id));
}

/** The phases that have steps, in the order a call meets them; closing the call always comes last. */
export function phasesOf(workflow: Workflow): Phase[] {
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const ordered = flowOrder(workflow).map((id) => byId.get(id)!);
  const first = (p: { id: PhaseId; steps: WorkflowNode[] }) =>
    p.id === "close" ? Infinity : ordered.indexOf(p.steps[0]!);
  return PHASES.map(({ id, title, types }) => ({
    id,
    title,
    steps: ordered.filter((n) =>
      (types as readonly NodeType[]).includes(n.type),
    ),
    optional: !REQUIRED.has(id),
  }))
    .filter((p) => p.steps.length > 0)
    .sort((a, b) => first(a) - first(b))
    .map((p) => ({
      ...p,
      steps: p.steps.filter((n) => n.type !== "call_start"),
    }))
    .filter((p) => p.steps.length > 0);
}

const CHANGE_ORDER = "Change its order in the detailed flow.";
export const REASONS = {
  start: "The call always starts here.",
  greetingFirst: "The greeting always comes first.",
  endingLast: "Closing the call always comes last.",
  branches: `This step has branches. ${CHANGE_ORDER}`,
  chain: `It isn't in a simple line of steps here. ${CHANGE_ORDER}`,
  required: "Every call needs this phase.",
  only: (what: string) => `This is the only ${what}; the call needs it.`,
  waysOut: (step: string) =>
    `${step} has other ways out (branches, a failure path or a hand-over). Change it in the detailed flow.`,
  stops: (step: string) =>
    `${step} ends the call's path, so callers would have nowhere to go. Change it in the detailed flow.`,
};

const into = (w: Workflow, id: string) =>
  w.edges.filter((e) => e.target === id);
const outOf = (w: Workflow, id: string) =>
  w.edges.filter((e) => e.source === id);
const stepOf = (w: Workflow, id: string) => w.nodes.find((n) => n.id === id);
const nameOf = (w: Workflow, id: string) => `“${stepOf(w, id)?.name ?? id}”`;
const issueKey = (i: WorkflowIssue) => `${i.code}|${i.node}|${i.edge}`;
const pairs = (w: Workflow) => w.edges.map((e) => `${e.source}>${e.target}`);
const FIXED_FIRST = new Set<NodeType>(["call_start", "greeting"]);
const FIXED_LAST = new Set<NodeType>(["call_ending", "post_call_action"]);

/** The edit, unless it adds a flow problem or connects two steps twice (then the reason). */
function checked(spec: AgentSpec, after: Workflow): Edit {
  const had = new Set(
    pairs(spec.workflow).filter((p, i, all) => all.indexOf(p) !== i),
  );
  const now = pairs(after);
  const twice = after.edges.find(
    (_, i) => now.indexOf(now[i]!) !== i && !had.has(now[i]!),
  );
  if (twice)
    return {
      reason: `That would connect ${nameOf(after, twice.source)} to ${nameOf(after, twice.target)} twice. Change it in the detailed flow.`,
    };
  const known = new Set(validateWorkflow(spec).map(issueKey));
  const added = validateWorkflow({ ...spec, workflow: after }).find(
    (i) => !known.has(issueKey(i)),
  );
  return added
    ? { reason: `Not possible: ${added.message}` }
    : { workflow: after };
}

/**
 * Swaps a step with the one before or after it. Only along a plain line: `a` leads to `b` by its next
 * step and nothing else joins or leaves between them, so no branch or failure path changes meaning.
 * The greeting stays first and closing the call stays last. Edge ids and every other step stay as they are.
 */
export function moveStep(
  spec: AgentSpec,
  id: string,
  direction: "earlier" | "later",
): Edit {
  const w = spec.workflow;
  const step = stepOf(w, id);
  if (!step) return { reason: REASONS.chain };
  if (step.type === "call_start") return { reason: REASONS.start };
  if (step.type === "greeting") return { reason: REASONS.greetingFirst };
  if (FIXED_LAST.has(step.type)) return { reason: REASONS.endingLast };
  if (BRANCHING.has(step.type)) return { reason: REASONS.branches };
  const link =
    direction === "earlier"
      ? into(w, id).length === 1 && into(w, id)[0]
      : outOf(w, id).find((e) => e.kind === "next");
  if (!link || link.kind !== "next") return { reason: REASONS.chain };
  const [a, b] = [link.source, link.target].map((nodeId) =>
    stepOf(w, nodeId)!,
  ) as [WorkflowNode, WorkflowNode];
  if (FIXED_FIRST.has(a.type)) return { reason: REASONS.greetingFirst };
  if (FIXED_LAST.has(b.type)) return { reason: REASONS.endingLast };
  if (BRANCHING.has(a.type) || BRANCHING.has(b.type))
    return { reason: REASONS.branches };
  const intoA = into(w, a.id);
  const afterB = outOf(w, b.id).filter((e) => e.kind === "next");
  const between = w.edges.filter(
    (e) =>
      (e.source === a.id && e.target === b.id) ||
      (e.source === b.id && e.target === a.id),
  );
  if (
    intoA.length !== 1 ||
    intoA[0]!.kind !== "next" ||
    into(w, b.id).length !== 1 ||
    between.length !== 1 ||
    afterB.length !== 1
  )
    return { reason: REASONS.chain };

  const [before, after] = [intoA[0]!.id, afterB[0]!.id];
  const swapped = w.edges.map((e): WorkflowEdge => {
    if (e.id === before) return { ...e, target: b.id };
    if (e.id === link.id) return { ...e, source: b.id, target: a.id };
    if (e.id === after) return { ...e, source: a.id };
    return e;
  });
  return checked(spec, { ...w, edges: swapped });
}

/**
 * Leaves a step out: whatever led to it goes straight to its next step, and the step is removed.
 * Only for a step whose one way out is its next step; never the call start, the only greeting or the
 * only call ending.
 */
function leaveOut(spec: AgentSpec, id: string): Edit {
  const w = spec.workflow;
  const step = stepOf(w, id);
  if (!step) return { reason: REASONS.chain };
  if (step.type === "call_start") return { reason: REASONS.start };
  const only = (type: NodeType) =>
    step.type === type && w.nodes.filter((n) => n.type === type).length === 1;
  if (only("greeting")) return { reason: REASONS.only("greeting") };
  if (only("call_ending")) return { reason: REASONS.only("call ending") };
  const out = outOf(w, id);
  if (out.length === 0) return { reason: REASONS.stops(nameOf(w, id)) };
  if (out.length !== 1 || out[0]!.kind !== "next")
    return { reason: REASONS.waysOut(nameOf(w, id)) };
  const next = out[0]!.target;
  const repointed = w.edges.map((e) =>
    e.target === id ? { ...e, target: next } : e,
  );
  return checked(spec, removeNode({ ...w, edges: repointed }, id));
}

/**
 * Turns a phase off by leaving out each of its steps (see leaveOut). This removes steps, so without
 * `confirmed` it only says exactly what would change: the steps removed, the tools they run, and the
 * connections that would skip them.
 */
export function disablePhase(
  spec: AgentSpec,
  phaseId: PhaseId,
  confirmed = false,
): Edit {
  const phase = phasesOf(spec.workflow).find((p) => p.id === phaseId);
  if (!phase) return { reason: "This flow doesn't have that phase." };
  if (!phase.optional) return { reason: REASONS.required };
  let current = spec;
  for (const step of phase.steps) {
    const result = leaveOut(current, step.id);
    if (!("workflow" in result)) return result;
    current = { ...current, workflow: result.workflow };
  }
  const result = checked(spec, current.workflow);
  if (!("workflow" in result) || confirmed) return result;

  // Described against the final flow (connections keep their ids), so no sentence contradicts another.
  const w = spec.workflow;
  const removed = new Set(phase.steps.map((s) => s.id));
  const what = (step: WorkflowNode) =>
    USES_TOOL.has(step.type) && step.tool
      ? ` (runs the tool ${step.tool})`
      : step.fields?.length
        ? ` (collects ${step.fields.map((f) => f.name).join(", ")})`
        : "";
  const changes = [
    ...phase.steps.map(
      (step) => `${nameOf(w, step.id)}${what(step)} is removed.`,
    ),
    ...w.edges
      .filter((e) => removed.has(e.target) && !removed.has(e.source))
      .map((e) => {
        const to = result.workflow.edges.find((f) => f.id === e.id)?.target;
        return `${EDGE_KIND_LABELS[e.kind]} from ${nameOf(w, e.source)}${e.condition ? ` (“${e.condition}”)` : ""} will go straight to ${to ? nameOf(w, to) : "the next step"}.`;
      }),
  ];
  return {
    confirm: `Turn off “${phase.title}”? ${changes.join(" ")} To get it back, restore an approved version on the agent page or add the steps again in the detailed flow.`,
    steps: phase.steps.map((s) => s.id),
  };
}

/** On a decision step: "If the caller … → go to [step]", as a branch connection. */
export function addCondition(
  spec: AgentSpec,
  id: string,
  condition: string,
  target: string,
): Edit {
  const w = spec.workflow;
  const step = stepOf(w, id);
  if (!step || !BRANCHING.has(step.type))
    return { reason: "Only decision steps can have conditions." };
  if (!condition.trim()) return { reason: "Say when the call goes this way." };
  if (outOf(w, id).some((e) => e.target === target))
    return { reason: `It already goes to ${nameOf(w, target)}.` };
  const added = connect(w, id, target, "branch");
  if (!added.id) return { reason: "Choose another step to go to." };
  return checked(
    spec,
    updateEdge(added.workflow, added.id, { condition: condition.trim() }),
  );
}

/** Removes a branch; it bypasses detailed logic, so it needs `confirmed`. */
export function removeCondition(
  spec: AgentSpec,
  edgeId: string,
  confirmed = false,
): Edit {
  const w = spec.workflow;
  const edge = w.edges.find((e) => e.id === edgeId);
  if (!edge) return { reason: "This condition is already gone." };
  const result = checked(spec, removeEdge(w, edgeId));
  if (!("workflow" in result) || confirmed) return result;
  return {
    confirm: `Remove the condition “${edge.condition ?? EDGE_KIND_LABELS[edge.kind]}”? ${nameOf(w, edge.source)} will no longer go to ${nameOf(w, edge.target)}; the step itself stays.`,
    steps: [edge.source, edge.target],
  };
}

export type Failure =
  { kind: "ask" | "handoff" | "end" } | { kind: "custom"; edge: WorkflowEdge };
export type FailureKind = "ask" | "handoff" | "end";

export const FAILURE_LABELS: Record<FailureKind, string> = {
  ask: "Ask again",
  handoff: "Hand over to a person",
  end: "Close the call",
};
const FAILURE_TARGET = {
  handoff: "human_handoff",
  end: "call_ending",
} as const;
/** Steps where "if it fails" means nothing: the call is starting, ending or already handed over. */
export const NO_FAILURE = new Set<NodeType>([
  "call_start",
  "call_ending",
  "post_call_action",
  "human_handoff",
]);

/** The connection a call takes when the step fails: its fallback, else its escalation (voice/flow.py). */
function failurePath(workflow: Workflow, id: string) {
  const out = outOf(workflow, id);
  const fallbacks = out.filter((e) => e.kind === "fallback");
  return fallbacks.length
    ? fallbacks
    : out.filter((e) => e.kind === "escalation");
}

/**
 * What happens when a step fails, read from its failure path (the runtime takes it when the step can't
 * be completed or runs out of retries). None: the step stays and asks again.
 */
export function failureOf(workflow: Workflow, id: string): Failure {
  const paths = failurePath(workflow, id);
  if (paths.length === 0) return { kind: "ask" };
  const [edge] = paths as [WorkflowEdge];
  const type = stepOf(workflow, edge.target)?.type;
  if (paths.length === 1 && !edge.condition) {
    if (type === "human_handoff") return { kind: "handoff" };
    if (type === "call_ending") return { kind: "end" };
  }
  return { kind: "custom", edge };
}

/**
 * Points the step's fallback at the flow's first hand-over or call ending, or removes its failure path
 * ("ask again"). Replacing an existing failure path (fallback or escalation) needs `confirmed`.
 */
export function setFailure(
  spec: AgentSpec,
  id: string,
  kind: FailureKind,
  confirmed = false,
): Edit {
  const step = stepOf(spec.workflow, id);
  if (!step || NO_FAILURE.has(step.type))
    return { reason: "This step can't fail." };
  const current = failureOf(spec.workflow, id);
  if (current.kind === "custom")
    return {
      reason: `If it fails, it goes to ${nameOf(spec.workflow, current.edge.target)}. Change that in the detailed flow.`,
    };
  if (current.kind === kind) return { workflow: spec.workflow };
  const [old] = failurePath(spec.workflow, id); // one plain path here (failureOf wasn't custom)
  const w = old ? removeEdge(spec.workflow, old.id) : spec.workflow;
  let result: Edit;
  if (kind === "ask") result = checked(spec, w);
  else {
    const type = FAILURE_TARGET[kind];
    const target = flowOrder(w).find(
      (nodeId) => stepOf(w, nodeId)?.type === type,
    );
    if (!target)
      return {
        reason:
          kind === "handoff"
            ? "This flow has no hand-over step. Add one in the detailed flow."
            : "This flow has no call ending. Add one in the detailed flow.",
      };
    if (outOf(w, id).some((e) => e.target === target))
      return { reason: `It already goes to ${nameOf(w, target)}.` };
    const added = connect(w, id, target, "fallback");
    result = added.id
      ? checked(spec, added.workflow)
      : { reason: REASONS.waysOut(nameOf(w, id)) };
  }
  if (!old || !("workflow" in result) || confirmed) return result;
  return {
    confirm: `When ${nameOf(spec.workflow, id)} fails it now goes to ${nameOf(spec.workflow, old.target)}. Change that to “${FAILURE_LABELS[kind]}”?`,
    steps: [id, old.target],
  };
}
