import type { NodeType, WorkflowEdge, WorkflowNode } from "@voice/agent-config";

import { BRANCHING, uniqueId, USES_TOOL, type Workflow } from "@/lib/flow/ops";

// Fixes a designed call flow in code, so a design needs no second model call. It fixes what
// validateWorkflow (packages/agent-config/workflow.ts) reports, except what only the business can
// decide: a missing greeting or its line, a branch without a condition, and two branches with the same one.

const COLLECTS = new Set<NodeType>([
  "customer_identification",
  "information_collection",
]);
const AFTER_CALL = new Set<NodeType>(["call_ending", "post_call_action"]);
const TERMINAL = new Set<NodeType>([...AFTER_CALL, "human_handoff"]);
/** These run the same as a decision once they branch (services/voice/voice/context.py, step_task). */
const PLAIN = new Set<NodeType>(["user_input", "llm_response"]);
/** The runtime moves on from these by itself, so a caller could never take a fallback out of a loop. */
const AUTOMATIC = new Set<NodeType>([
  "greeting",
  "error_handling",
  ...USES_TOOL,
]);

const NOT_DONE =
  "This step's action isn't set up, so nothing is done or saved here. Never say or suggest that it was. If it matters to the caller, say you can't do it on this call, then carry on.";

/**
 * The flow without its structural problems. It never adds business content, leaves a valid flow as it is,
 * and fixing a fixed flow changes nothing.
 */
export function fixFlow(workflow: Workflow, toolIds: string[]): Workflow {
  const { nodes: drawn, edges: drawnEdges } = structuredClone(workflow); // edited in place below
  let edges = drawnEdges;

  // One call start, and each id once: the first step with it.
  const ids = new Set<string>();
  const unique = drawn.filter((n) => !ids.has(n.id) && ids.add(n.id));
  const starts = unique.filter((n) => n.type === "call_start");
  let nodes = unique.filter((n) => n.type !== "call_start" || n === starts[0]);

  const add = (type: "call_start" | "call_ending", id: string, name: string) =>
    ({ id: uniqueId({ nodes: drawn, edges }, id), type, name }) as const;
  const link = (source: string, target: string, kind: WorkflowEdge["kind"]) => {
    const id = uniqueId(
      { nodes: drawn, edges },
      `${source}_to_${target}`.slice(0, 60),
    );
    edges.push({ id, source, target, kind });
  };
  const outOf = (id: string) => edges.filter((e) => e.source === id);

  /** Where a call can always be ended: never another path's goodbye, which may say what didn't happen. */
  const ending = () => {
    const all = nodes.filter((n) => n.type === "call_ending");
    const plain = all.find((n) => !n.say) ?? (all.length === 1 && all[0]);
    if (plain) return plain.id;
    const added = add("call_ending", "call_ending", "Call ending");
    nodes.push(added);
    drawn.push(added);
    return added.id;
  };
  if (!nodes.some((n) => n.type === "call_ending")) ending();

  const steps = new Map(nodes.map((n) => [n.id, n]));
  let start = starts[0];
  if (!start) {
    start = add("call_start", "start", "Call start");
    nodes.unshift(start);
    drawn.push(start);
  }
  const fromStart = starts
    .flatMap((s) => outOf(s.id))
    .filter((e) => {
      const to = steps.get(e.target);
      return to && !["call_start", "post_call_action"].includes(to.type);
    });
  const first = fromStart.find((e) => e.kind === "next") ?? fromStart[0];

  // Links that can't stay. A step whose normal way on was removed gets a new one below.
  const lost = new Set<string>();
  edges = edges.flatMap((e) => {
    if (e === first) return [{ ...e, source: start.id, kind: "next" }];
    const from = steps.get(e.source);
    const to = steps.get(e.target);
    if (!from || from.type === "call_start") return [];
    if (
      !to ||
      to === from ||
      to.type === "call_start" ||
      (from.type === "call_ending" && to.type !== "post_call_action")
    ) {
      if (e.kind === "next") lost.add(from.id);
      return [];
    }
    if (to.type === "post_call_action" && !AFTER_CALL.has(from.type))
      return [{ ...e, target: ending() }];
    return [e];
  });
  if (!first)
    link(
      start.id,
      (
        nodes.find((n) => n.type === "greeting") ??
        nodes.find((n) => n !== start && !TERMINAL.has(n.type))
      )?.id ?? ending(),
      "next",
    );

  const tools = new Set(toolIds);
  for (const node of nodes) {
    const plain = PLAIN.has(node.type);
    fixContent(node, tools);
    if (node === start) continue; // its one link is settled
    const { kept, rerouted } = fixExits(node, outOf(node.id), plain);
    edges = edges.filter((e) => e.source !== node.id || kept.has(e));
    if (rerouted) lost.add(node.id);
  }

  // Every step leads on, and every path ends. A greeting that led nowhere carries on with the first step
  // after it that nothing reaches, so a forgotten link doesn't cut the whole call away.
  const reached = () =>
    walk([start.id], (id) => outOf(id).map((e) => e.target));
  const needsNext = (n: WorkflowNode) =>
    !TERMINAL.has(n.type) &&
    !BRANCHING.has(n.type) &&
    !outOf(n.id).some((e) => e.kind === "next");
  const leadOn = (n: WorkflowNode) => {
    const seen = n.type === "greeting" ? reached() : undefined;
    const after = seen
      ? nodes
          .slice(nodes.indexOf(n) + 1)
          .find(
            (s) =>
              !seen.has(s.id) &&
              !TERMINAL.has(s.type) &&
              s.type !== "error_handling",
          )
      : undefined;
    link(n.id, after?.id ?? ending(), "next");
  };
  for (const n of [...nodes]) if (lost.has(n.id) && needsNext(n)) leadOn(n);
  for (;;) {
    const canEnd = walk(
      nodes.filter((n) => TERMINAL.has(n.type)).map((n) => n.id),
      (id) => edges.filter((e) => e.target === id).map((e) => e.source),
    );
    const live = reached();
    const stuck = nodes.filter(
      (n) => n !== start && live.has(n.id) && !canEnd.has(n.id),
    );
    const last = stuck.at(-1);
    if (!last) break;
    const open = stuck.find(needsNext);
    const asks = stuck.findLast((n) => !AUTOMATIC.has(n.type));
    if (open) leadOn(open);
    else if (asks) link(asks.id, ending(), "fallback");
    else outOf(last.id).find((e) => e.kind === "next")!.target = ending();
  }

  // A flow that always hands over still needs its ending; the runtime takes no link out of a handover.
  let live = reached();
  if (!nodes.some((n) => n.type === "call_ending" && live.has(n.id))) {
    link(
      nodes.find((n) => n.type === "human_handoff" && live.has(n.id))!.id,
      ending(),
      "fallback",
    );
    live = reached();
  }
  nodes = nodes.filter((n) => live.has(n.id));
  edges = edges.filter((e) => live.has(e.source));

  const edgeIds = new Set<string>();
  for (const e of edges) {
    if (edgeIds.has(e.id)) e.id = uniqueId({ nodes, edges }, e.id.slice(0, 60));
    edgeIds.add(e.id);
  }
  return { nodes, edges };
}

/** A step's tool and fields, edited in place; without the ones it needs, it's a response that did nothing. */
function fixContent(node: WorkflowNode, tools: Set<string>) {
  if (node.tool && !tools.has(node.tool)) delete node.tool;
  if (node.fields) {
    const names = new Set<string>();
    node.fields = node.fields.filter(
      (f) => !names.has(f.name) && names.add(f.name),
    );
  }
  if (
    (USES_TOOL.has(node.type) && !node.tool) ||
    (COLLECTS.has(node.type) && !node.fields?.length)
  ) {
    node.type = "llm_response";
    node.instructions = NOT_DONE;
    // Everything else was written for the action, and may say it was done.
    delete node.purpose;
    delete node.say;
    delete node.expects;
    delete node.fields;
    delete node.timeout_secs;
    delete node.max_retries;
  }
}

/**
 * A step's links out with the kinds its type allows, edited in place: the ones to keep, and whether a
 * decision became a normal step (`rerouted`). `plain`: it may become a decision if it branches.
 */
function fixExits(node: WorkflowNode, out: WorkflowEdge[], plain: boolean) {
  const ofKind = (kind: WorkflowEdge["kind"]) =>
    out.filter((e) => e.kind === kind);
  const when = (e: WorkflowEdge) => e.condition?.toLowerCase();
  const kept = new Set(out);
  let rerouted = false;

  if (plain && ofKind("branch").length >= 2) node.type = "decision_branch";
  if (BRANCHING.has(node.type)) {
    const taken = new Set(ofKind("branch").map(when));
    for (const e of ofKind("next"))
      if (e.condition && !taken.has(when(e))) {
        e.kind = "branch";
        taken.add(when(e));
      }
    const same = new Set<string>();
    for (const e of ofKind("branch")) {
      const key = JSON.stringify([e.target, when(e)]);
      if (same.has(key)) kept.delete(e);
      same.add(key);
    }
    if (ofKind("branch").filter((e) => kept.has(e)).length >= 2) {
      for (const e of ofKind("next")) e.kind = "fallback"; // where to go when no branch fits
      return { kept, rerouted };
    }
    node.type = "llm_response";
    rerouted = true;
  }

  const nexts = ofKind("next");
  const branches = ofKind("branch").filter((e) => kept.has(e));
  const way = nexts.find((e) => !e.condition) ?? nexts[0] ?? branches[0];
  for (const e of [...nexts, ...branches]) {
    if (e !== way) {
      // A tool step's fallback is where a failed tool leads, so another way on can't be one.
      if (
        e.condition &&
        !USES_TOOL.has(node.type) &&
        !AFTER_CALL.has(node.type)
      )
        e.kind = "fallback";
      else kept.delete(e);
    } else if (e.kind === "branch") {
      e.kind = "next";
      delete e.condition;
    }
  }
  return { kept, rerouted };
}

/**
 * The flow without the given steps, before fixFlow. Branch, fallback and escalation links into them go. A
 * next link follows the removed steps to the first one that stays; if there's none it's left broken, and
 * fixFlow ends the call there.
 */
export function removeSteps(
  { nodes, edges }: Workflow,
  removed: ReadonlySet<string>,
): Workflow {
  const after = (id: string) => {
    const out = edges.filter((e) => e.source === id);
    const next = out.find((e) => e.kind === "next");
    if (next) return next.target;
    // With one branch left, a decision is a normal step, and that branch is its next link.
    const left = new Set(
      out
        .filter((e) => e.kind === "branch" && !removed.has(e.target))
        .map((e) => e.target),
    );
    return left.size === 1 ? [...left][0] : undefined;
  };
  return {
    nodes: nodes.filter((n) => !removed.has(n.id)),
    edges: edges.flatMap((e) => {
      if (removed.has(e.source)) return [];
      if (!removed.has(e.target)) return [e];
      if (e.kind !== "next") return [];
      const passed = new Set<string>();
      let target: string | undefined = e.target;
      while (target && removed.has(target)) {
        if (passed.has(target)) return [e]; // only removed steps, in a loop
        passed.add(target);
        target = after(target);
      }
      return [{ ...e, target: target ?? e.target }];
    }),
  };
}

function walk(from: string[], next: (id: string) => string[]) {
  const seen = new Set(from);
  for (const id of seen) for (const n of next(id)) seen.add(n); // a Set also visits what's added to it
  return seen;
}
