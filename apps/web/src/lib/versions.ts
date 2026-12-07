import {
  type AgentSpec,
  DEFAULT_CONVERSATION,
  DEFAULT_SPEECH,
} from "@voice/agent-config";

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

/** A prompt's lines without blank ones or indents, each with the section it's in. */
function promptLines(prompt: string) {
  let section = "";
  return prompt.split("\n").flatMap((raw) => {
    const text = raw.trim();
    const heading = /^#+\s+(.+)/.exec(text)?.[1];
    if (heading) section = "";
    const line = { text, in: section };
    if (heading) section = ` (${heading})`;
    return text ? [line] : [];
  });
}

/** Each line of the prompt removed or added, in order. A changed line is both, and so is a moved one. */
// shortcut: compares every line with every other, fine up to the prompt's 12,000 characters; use a faster
// diff if that limit grows.
function promptChanges(before = "", after = "") {
  if (before === after) return [];
  const a = promptLines(before);
  const b = promptLines(after);
  // common[i][j]: how many lines a from i on and b from j on can share, in order.
  const common = Array.from(
    { length: a.length + 1 },
    () => new Uint16Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i]![j] =
        a[i]!.text === b[j]!.text
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);

  const changes: string[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    const [was, is] = [a[i], b[j]];
    if (was && is && was.text === is.text) {
      i++;
      j++;
    } else if (was && (!is || common[i + 1]![j]! >= common[i]![j + 1]!)) {
      changes.push(`Prompt${was.in} removed: “${was.text}”`);
      i++;
    } else {
      changes.push(`Prompt${is!.in} added: “${is!.text}”`);
      j++;
    }
  }
  return changes.length > 0 ? changes : ["Prompt: only its spacing changed"];
}

/** Speech delivery changes; a spec without `speech` has the defaults. */
function speechChanges(before: AgentSpec, after: AgentSpec) {
  const was = before.speech ?? DEFAULT_SPEECH;
  const is = after.speech ?? DEFAULT_SPEECH;
  const words = (s: typeof was) =>
    s.pronunciations.map((p) => ({ id: p.word, ...p }));
  // Listening sounds and matching the caller's pace aren't named: calls no longer use them.
  return [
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

const ambienceName = (a: AgentSpec["voice"]["ambience"]) =>
  a ? `${a.sound.replace("_", " ")} at ${Math.round(a.volume * 100)}%` : "none";

/** Conversation settings; a spec without `conversation` is guided and keeps calls going. */
function conversationChanges(before: AgentSpec, after: AgentSpec) {
  const was = before.conversation ?? DEFAULT_CONVERSATION;
  const is = after.conversation ?? DEFAULT_CONVERSATION;
  return [
    ...(was.mode === is.mode
      ? []
      : [`Flexible conversation turned ${is.mode === "open" ? "on" : "off"}`]),
    ...(was.end_uninterested === is.end_uninterested
      ? []
      : [
          `Ending calls with no interest turned ${is.end_uninterested ? "on" : "off"}`,
        ]),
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
  // With a prompt, calls don't follow the parts that only describe the agent.
  const summary = after.prompt
    ? " (only a summary: calls follow the prompt)"
    : "";
  return [
    ...(before.agent.name === after.agent.name
      ? []
      : [`Name: “${before.agent.name}” → “${after.agent.name}”`]),
    ...(["type", "description", "purpose"] as const)
      .filter((field) => before.agent[field] !== after.agent[field])
      .map(
        (field) =>
          `${field[0]!.toUpperCase()}${field.slice(1)} changed${field === "type" ? "" : summary}`,
      ),
    ...section("personality", "Personality").map((c) => c + summary),
    ...promptChanges(before.prompt, after.prompt),
    ...section("languages", "Languages"),
    ...(same(before.voice.ambience, after.voice.ambience)
      ? []
      : [
          `Background sound: ${ambienceName(before.voice.ambience)} → ${ambienceName(after.voice.ambience)}`,
        ]),
    ...(!before.voice.polish === !after.voice.polish
      ? []
      : [`Voice filter: ${before.voice.polish ? "on" : "off"} → ${after.voice.polish ? "on" : "off"}`]),
    ...(same(
      { ...before.voice, ambience: undefined, polish: undefined },
      { ...after.voice, ambience: undefined, polish: undefined },
    )
      ? []
      : ["Voice changed"]),
    ...speechChanges(before, after),
    ...section("call_limit", "Call time limit"),
    ...section("handoff", "Human handoff"),
    ...conversationChanges(before, after),
    ...textChanges("Objective", before.objectives, after.objectives).map(
      (c) => c + summary,
    ),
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
  ];
}
