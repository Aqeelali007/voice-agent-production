import type { AgentSpec, NodeType, WorkflowEdge } from "./spec";

// Checks that a spec's call flow can actually run. Every problem is reported (not just the first),
// in words the flow editor can show next to the node or edge it's about. Approval requires none.

export type WorkflowIssue = {
  code: string;
  message: string;
  node?: string;
  edge?: string;
};

const BRANCHING = new Set<NodeType>(["intent_classification", "condition", "decision_branch"]);
const USES_TOOL = new Set<NodeType>(["tool_execution", "api_request"]);
const COLLECTS = new Set<NodeType>(["customer_identification", "information_collection"]);
/** Where a call may stop: the agent hangs up, hands over, or runs after-call work. */
const TERMINAL = new Set<NodeType>(["call_ending", "human_handoff", "post_call_action"]);

export function validateWorkflow(spec: AgentSpec): WorkflowIssue[] {
  const { nodes, edges } = spec.workflow;
  const issues: WorkflowIssue[] = [];
  const add = (code: string, message: string, at: { node?: string; edge?: string } = {}) =>
    issues.push({ code, message, ...at });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const name = (id: string) => `"${nodeById.get(id)?.name ?? id}"`;
  const duplicates = (ids: string[]) => ids.filter((id, i) => ids.indexOf(id) !== i);
  for (const id of new Set(duplicates(nodes.map((n) => n.id))))
    add("duplicate_id", `More than one step has the id "${id}".`, { node: id });
  for (const id of new Set(duplicates(edges.map((e) => e.id))))
    add("duplicate_id", `More than one connection has the id "${id}".`, { edge: id });

  const links: WorkflowEdge[] = [];
  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target))
      add("dangling_edge", "This connection points at a step that doesn't exist.", { edge: e.id });
    else if (e.source === e.target)
      add("self_loop", `${name(e.source)} connects to itself; use a retry step.`, { edge: e.id });
    else links.push(e);
  }
  const outOf = (id: string) => links.filter((e) => e.source === id);
  const into = (id: string) => links.filter((e) => e.target === id);

  const starts = nodes.filter((n) => n.type === "call_start");
  if (starts.length === 0) add("no_start", "The flow needs a call start.");
  for (const extra of starts.slice(1))
    add("extra_start", "A flow has exactly one call start.", { node: extra.id });
  for (const s of starts) {
    if (into(s.id).length > 0)
      add("start_has_incoming", "Nothing can lead back to the call start.", { node: s.id });
    if (outOf(s.id).length !== 1)
      add("start_outgoing", "The call start must lead to exactly one step.", { node: s.id });
  }
  if (!nodes.some((n) => n.type === "call_ending"))
    add("no_ending", "The flow needs a call ending.");

  const toolIds = spec.tools.map((t) => t.id);
  for (const id of new Set(duplicates(toolIds)))
    add("duplicate_tool", `More than one tool has the id "${id}".`);

  for (const n of nodeById.values()) {
    const out = outOf(n.id);
    if (BRANCHING.has(n.type)) {
      const branches = out.filter((e) => e.kind === "branch");
      if (branches.length < 2)
        add("too_few_branches", `${name(n.id)} needs at least two branches.`, { node: n.id });
      for (const b of branches)
        if (!b.condition)
          add("branch_without_condition", "Say when the call takes this branch.", { edge: b.id });
      const conditions = branches.flatMap((b) => b.condition?.toLowerCase() ?? []);
      if (duplicates(conditions).length > 0)
        add("duplicate_condition", `Two branches of ${name(n.id)} have the same condition.`, {
          node: n.id,
        });
      for (const e of out.filter((e) => e.kind === "next"))
        add("next_from_branching", `${name(n.id)} continues only through branches.`, { edge: e.id });
    } else {
      for (const e of out.filter((e) => e.kind === "branch"))
        add("branch_from_non_branching", `Only decision steps can branch; ${name(n.id)} can't.`, {
          edge: e.id,
        });
      if (out.filter((e) => e.kind === "next").length > 1)
        add("multiple_next", `${name(n.id)} can only go to one next step.`, { node: n.id });
    }

    if (USES_TOOL.has(n.type) && !n.tool)
      add("missing_tool", `Choose the tool ${name(n.id)} runs.`, { node: n.id });
    if (n.tool && !toolIds.includes(n.tool))
      add("unknown_tool", `${name(n.id)} uses a tool the agent doesn't have.`, { node: n.id });

    if (COLLECTS.has(n.type)) {
      const fields = (n.fields ?? []).map((f) => f.name);
      if (fields.length === 0)
        add("missing_fields", `Say what ${name(n.id)} collects.`, { node: n.id });
      if (duplicates(fields).length > 0)
        add("duplicate_field", `${name(n.id)} collects the same field twice.`, { node: n.id });
    }
    if (n.type === "greeting" && !n.say)
      add("greeting_without_say", "Write what the agent says when it greets.", { node: n.id });

    if (n.type === "call_ending")
      for (const e of out)
        if (nodeById.get(e.target)?.type !== "post_call_action")
          add("ending_continues", "After the call ends only post-call actions can follow.", {
            edge: e.id,
          });
    if (n.type === "post_call_action") {
      for (const e of into(n.id))
        if (!["call_ending", "post_call_action"].includes(nodeById.get(e.source)?.type ?? ""))
          add("post_call_too_early", "Post-call actions run after the call ending.", { edge: e.id });
    }
  }

  for (const [i, action] of spec.post_call_actions.entries()) {
    if (action.type === "tool" && !action.tool)
      add("missing_tool", `Post-call action ${i + 1} needs a tool.`);
    if (action.tool && !toolIds.includes(action.tool))
      add("unknown_tool", `Post-call action ${i + 1} uses a tool the agent doesn't have.`);
  }

  // Reachability runs on the graph as drawn, so each problem shows on the step it's about.
  const start = starts[0];
  if (start) {
    const reached = walk([start.id], (id) => outOf(id).map((e) => e.target));
    for (const n of nodes)
      if (!reached.has(n.id))
        add("unreachable", `No path from the call start reaches ${name(n.id)}.`, { node: n.id });
  }
  if (nodes.some((n) => n.type === "call_ending")) {
    const ends = nodes.filter((n) => TERMINAL.has(n.type)).map((n) => n.id);
    const canEnd = walk(ends, (id) => into(id).map((e) => e.source));
    for (const n of nodes)
      if (!canEnd.has(n.id))
        add("dead_end", `${name(n.id)} never leads to the end of the call.`, { node: n.id });
  }

  // Only with a prompt: older agents may start without one.
  if (spec.prompt && !nodes.some((n) => n.type === "greeting"))
    add("no_greeting", "The flow needs a greeting.");

  return issues;
}

function walk(from: string[], next: (id: string) => string[]): Set<string> {
  const seen = new Set(from);
  const queue = [...from];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const n of next(id)) {
      if (seen.has(n)) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return seen;
}
