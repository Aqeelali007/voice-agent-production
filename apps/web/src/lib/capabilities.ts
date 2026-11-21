import {
  type AgentSpec,
  LANGUAGES,
  validateWorkflow,
} from "@voice/agent-config";

import { LANGUAGE_NAMES } from "@/lib/format";

// "What this agent can and cannot do", read straight from the draft spec and the workspace's
// integrations and documents. No model call: every line is a fact about the configuration.

type Integration = { id: string; auth: string; hasSecret: boolean };
type Document = { id: string; fileName: string; status: string };

const join = (items: string[], word = "and") =>
  items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} ${word} ${items.at(-1)}`;

export function capabilities(
  spec: AgentSpec,
  {
    integrations,
    documents,
  }: { integrations: Integration[]; documents: Document[] },
) {
  const can: string[] = [];
  const cannot: string[] = [];
  const { nodes, edges } = spec.workflow;

  const speaks = [spec.languages.primary, ...spec.languages.secondary];
  can.push(`Speaks ${join(speaks.map((l) => LANGUAGE_NAMES[l]))}.`);
  const other = LANGUAGES.filter((l) => !speaks.includes(l));
  if (other.length)
    cannot.push(
      `Doesn't speak ${join(
        other.map((l) => LANGUAGE_NAMES[l]),
        "or",
      )}.`,
    );

  const handles = edges.flatMap((e) =>
    e.kind === "branch" && e.condition ? [e.condition] : [],
  );
  if (handles.length) can.push(`Handles calls where: ${handles.join("; ")}.`);

  for (const tool of spec.tools) {
    const to = integrations.find((i) => i.id === tool.integration_id);
    if (to && (to.auth === "none" || to.hasSecret))
      can.push(`${tool.name}: ${tool.description}`);
    else
      cannot.push(
        `${tool.name}: not connected to your systems yet, so it can't do this on calls.`,
      );
  }

  const ready = spec.knowledge_sources.flatMap(({ document_id }) => {
    const doc = documents.find((d) => d.id === document_id);
    return doc?.status === "ready" ? [doc.fileName] : [];
  });
  if (ready.length) can.push(`Answers from your documents: ${join(ready)}.`);
  else
    cannot.push(
      "Answer from your documents: it has none, so it knows only what its design says.",
    );

  const handoffStep = nodes.some((n) => n.type === "human_handoff");
  const transfers = spec.escalation_rules.filter(
    (r) => r.action === "transfer",
  );
  if (spec.handoff?.enabled) {
    can.push(
      `Offers to hand the call to ${spec.handoff.team ?? "a person"}${transfers.length ? `, also when: ${transfers.map((r) => r.when).join("; ")}` : ""}.`,
    );
    // shortcut: no telephony provider yet, so every transfer fails honestly; drop this once one is connected.
    cannot.push(
      "Transfer a call yet: there's no phone line, so the caller is told it didn't work and offered the fallback.",
    );
  } else
    cannot.push(
      handoffStep || transfers.length
        ? "Hand a call to a person: human handoff is off, so callers are told no one is available."
        : "Hand a call to a person: human handoff is off.",
    );

  for (const issue of validateWorkflow(spec))
    if (issue.code === "unreachable" || issue.code === "dead_end")
      cannot.push(issue.message);

  for (const action of spec.post_call_actions)
    can.push(`After the call: ${action.description}`);

  return { can, cannot };
}
