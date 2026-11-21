import { type AgentSpec, DEFAULT_SPEECH } from "@voice/agent-config";

// Comparing agent versions: what changed from one spec to the next, in words for the version list and the
// review page.

/** Keys sorted at every level: Postgres stores JSON with its own key order. */
export const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, canonical(v)]),
        )
      : value;

export const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Added, removed and changed items of a list with ids. */
function itemChanges<T extends { id: string }>(
  label: string,
  before: T[],
  after: T[],
  name: (item: T) => string,
  compared: (item: T) => unknown = (item) => item,
) {
  const was = new Map(before.map((item) => [item.id, item]));
  const is = new Set(after.map((item) => item.id));
  return [
    ...after
      .filter((item) => !was.has(item.id))
      .map((item) => `${label} added: ${name(item)}`),
    ...before
      .filter((item) => !is.has(item.id))
      .map((item) => `${label} removed: ${name(item)}`),
    ...after
      .filter((item) => {
        const old = was.get(item.id);
        return old && !same(compared(old), compared(item));
      })
      .map((item) => `${label} changed: ${name(item)}`),
  ];
}

const textChanges = (label: string, before: string[], after: string[]) => [
  ...after
    .filter((t) => !before.includes(t))
    .map((t) => `${label} added: “${t}”`),
  ...before
    .filter((t) => !after.includes(t))
    .map((t) => `${label} removed: “${t}”`),
];

/** Speech delivery changes; a spec without `speech` has the defaults. */
function speechChanges(before: AgentSpec, after: AgentSpec) {
  const was = before.speech ?? DEFAULT_SPEECH;
  const is = after.speech ?? DEFAULT_SPEECH;
  const toggled = (label: string, on: boolean, now: boolean) =>
    on === now
      ? []
      : [`Speech delivery: ${label} turned ${now ? "on" : "off"}`];
  const words = (s: typeof was) =>
    s.pronunciations.map((p) => ({ id: p.word, ...p }));
  return [
    ...toggled(
      "listening sounds",
      was.backchannel.enabled,
      is.backchannel.enabled,
    ),
    ...(was.backchannel.min_speech_secs === is.backchannel.min_speech_secs &&
    was.backchannel.cooldown_secs === is.backchannel.cooldown_secs
      ? []
      : ["Speech delivery: when listening sounds play changed"]),
    ...toggled(
      "matching the caller's pace",
      was.match_caller_pace,
      is.match_caller_pace,
    ),
    ...(was.honorific === is.honorific
      ? []
      : ["Speech delivery: how to address callers changed"]),
    ...itemChanges(
      "Pronunciation",
      words(was),
      words(is),
      (p) => `“${p.word}”`,
    ),
  ];
}

/** What changed from `before` to `after`, in the review page's order; empty when nothing did. */
export function changesBetween(before: AgentSpec, after: AgentSpec): string[] {
  const section = (part: keyof AgentSpec, label: string) =>
    same(before[part], after[part]) ? [] : [`${label} changed`];
  const steps = new Map(
    [...before.workflow.nodes, ...after.workflow.nodes].map((n) => [
      n.id,
      n.name,
    ]),
  );
  const moved = before.workflow.nodes.some((n) => {
    const now = after.workflow.nodes.find((a) => a.id === n.id);
    return now && !same(n.position, now.position);
  });
  return [
    ...(before.agent.name === after.agent.name
      ? []
      : [`Name: “${before.agent.name}” → “${after.agent.name}”`]),
    ...(["type", "description", "purpose"] as const)
      .filter((field) => before.agent[field] !== after.agent[field])
      .map((field) => `${field[0]!.toUpperCase()}${field.slice(1)} changed`),
    ...section("personality", "Personality"),
    ...section("languages", "Languages"),
    ...section("voice", "Voice"),
    ...speechChanges(before, after),
    ...section("call_limit", "Call time limit"),
    ...section("handoff", "Human handoff"),
    ...textChanges("Objective", before.objectives, after.objectives),
    ...itemChanges(
      "Step",
      before.workflow.nodes,
      after.workflow.nodes,
      (n) => `“${n.name}”`,
      (n) => ({ ...n, position: undefined }), // where a step sits on the canvas isn't a change to it
    ),
    ...itemChanges(
      "Connection",
      before.workflow.edges,
      after.workflow.edges,
      (e) => `“${steps.get(e.source)}” → “${steps.get(e.target)}”`,
    ),
    ...(moved ? ["Steps moved on the canvas"] : []),
    ...section("knowledge_sources", "Knowledge documents"),
    ...itemChanges("Tool", before.tools, after.tools, (t) => `“${t.name}”`),
    ...textChanges("Guardrail", before.guardrails, after.guardrails),
    ...section("escalation_rules", "Escalation rules"),
    ...section("post_call_actions", "After the call"),
    ...section("outcome_schema", "Outcome recorded"),
    ...section("test_scenarios", "Test scenarios"),
  ];
}
