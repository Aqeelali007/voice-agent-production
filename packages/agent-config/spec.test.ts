import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentSpec, CallLimit, Conversation, DEFAULT_CONVERSATION, DEFAULT_SPEECH, Handoff, INTEGRATION_ACTION_IDS, Speech, Tool, toolRole, canRecord } from "./spec";
import { validateWorkflow } from "./workflow";

const dir = join(import.meta.dirname, "fixtures", "spec");
const read = (kind: string, file: string) =>
  JSON.parse(readFileSync(join(dir, kind, file), "utf8")) as unknown;
const fixtures = (kind: "valid" | "invalid") =>
  readdirSync(join(dir, kind)).map((file) => [file, read(kind, file)] as const);

describe("agent spec shape", () => {
  it.each(fixtures("valid"))("accepts %s, and its flow has no problems", (_, json) => {
    const spec = AgentSpec.parse(json);
    expect(validateWorkflow(spec)).toEqual([]);
  });

  it.each(fixtures("invalid"))("rejects %s", (_, json) => {
    expect(AgentSpec.safeParse(json).success).toBe(false);
  });

  it("leaves speech out when a spec has none, and its defaults are valid speech settings", () => {
    const json = read("valid", "minimal-receptionist-hindi.json");
    expect(AgentSpec.parse(json)).toEqual(json); // parsing adds no keys: stored specs are hashed
    expect(Speech.parse(DEFAULT_SPEECH)).toEqual(DEFAULT_SPEECH);  });

  it("takes an optional voice polish (true or absent) and refuses non-booleans", () => {
    const json = read("valid", "minimal-receptionist-hindi.json") as AgentSpec;
    expect("polish" in AgentSpec.parse(json).voice).toBe(false);
    const withPolish = (polish: unknown) =>
      AgentSpec.safeParse({ ...json, voice: { ...json.voice, polish } });
    expect(withPolish(true).success).toBe(true);
    for (const bad of ["yes", 1, null]) expect(withPolish(bad).success).toBe(false);
  });

  it("takes an optional voice ambience, adds none, and refuses bad ones", () => {
    const json = read("valid", "minimal-receptionist-hindi.json") as AgentSpec;
    expect("ambience" in AgentSpec.parse(json).voice).toBe(false); // hashed: parsing adds nothing
    const withSound = (ambience: unknown) =>
      AgentSpec.safeParse({ ...json, voice: { ...json.voice, ambience } });
    for (const sound of ["call_center", "general_store", "hotel", "office", "quiet"])
      for (const volume of [0, 0.45, 1])
        expect(withSound({ sound, volume }).success).toBe(true);
    const ok = { sound: "hotel", volume: 0.1 };
    expect(AgentSpec.parse({ ...json, voice: { ...json.voice, ambience: ok } }).voice.ambience).toEqual(ok);
    for (const bad of [
      { sound: "beach", volume: 0.1 },
      { sound: "hotel", volume: 1.01 },
      { sound: "hotel", volume: -0.1 },
      { sound: "hotel" },
      { volume: 0.1 },
      { sound: "hotel", volume: 0.1, extra: 1 },
    ])
      expect(withSound(bad).success).toBe(false);
  });

  it("keeps the call limit and handoff as given; a switched-off handoff needs no destination yet", () => {
    const json = read("valid", "receptionist-call-limit-and-handoff.json") as AgentSpec;
    expect(AgentSpec.parse(json)).toEqual(json);
    const { destination: _, ...rest } = json.handoff!;
    expect(Handoff.safeParse({ ...rest, enabled: false }).success).toBe(true);
    expect(Handoff.safeParse({ ...rest, enabled: true }).success).toBe(false);
    for (const [zone, ok] of [
      ["Asia/Kolkata", true],
      ["Asia/Calcutta", true],
      ["Europe/London", true],
      ["UTC", true],
      ["asia/kolkata", false], // the runtime's zone names are case-sensitive
      ["IST", false],
    ] as const)
      expect(Handoff.safeParse({ ...rest, enabled: false, timezone: zone }).success).toBe(ok);
    expect(CallLimit.safeParse({ max_seconds: 7200, warn_seconds: 0 }).success).toBe(true);
    expect(CallLimit.safeParse({ max_seconds: 7201, warn_seconds: 0 }).success).toBe(false);
  });

  it("keeps conversation as given and adds none to a spec without it", () => {
    const open = read("valid", "conversation-open-end-uninterested.json") as AgentSpec;
    expect(AgentSpec.parse(open).conversation).toEqual({ mode: "open", end_uninterested: true });
    const { conversation: _, ...old } = open;
    expect(AgentSpec.parse(old)).toStrictEqual(old);
    expect(Conversation.parse(DEFAULT_CONVERSATION)).toEqual(DEFAULT_CONVERSATION);
  });

  it("keeps the prompt word for word apart from the space around it, and adds none when a spec has none", () => {
    for (const [, json] of fixtures("valid")) expect(AgentSpec.parse(json)).toStrictEqual(json);
    const longest = read("valid", "prompt-longest.json") as AgentSpec;
    expect(longest.prompt).toHaveLength(12_000);
    expect(AgentSpec.parse({ ...longest, prompt: `\n ${longest.prompt} \n` })).toStrictEqual(longest);
    expect((read("invalid", "prompt-too-long.json") as AgentSpec).prompt).toHaveLength(12_001);
  });

  it("extends native tools without changing legacy tool shapes", () => {
    const legacy = {
      id: "get_price",
      name: "Get price",
      description: "Returns the current price.",
      input_schema: { type: "object" },
      integration_id: null,
    };
    expect(Tool.parse(legacy)).toStrictEqual(legacy);
    const native = {
      ...legacy,
      action_id: "create_event",
      connection_required: true,
      trigger_guidance: "Use after the caller confirms the appointment details.",
      confirmation_mode: "caller_confirmation",
      idempotency_mode: "application_key",
      risk: "medium",
    };
    expect(Tool.parse(native)).toStrictEqual(native);
  });

  it.each([
    ["action_id", "delete_everything"],
    ["action_id", null],
    ["confirmation_mode", "always"],
    ["idempotency_mode", "retry_blindly"],
    ["risk", "critical"],
  ])("rejects an unknown native tool %s", (field, value) => {
    expect(
      Tool.safeParse({
        id: "book",
        name: "Book",
        description: "Books an appointment.",
        input_schema: { type: "object" },
        integration_id: crypto.randomUUID(),
        [field]: value,
      }).success,
    ).toBe(false);
  });

  it.each(["url", "headers", "token", "secret", "method", "body", "unknown"])(
    "rejects provider control or secret field %s",
    (field) => {
      expect(
        Tool.safeParse({
          id: "book",
          name: "Book",
          description: "Books an appointment.",
          input_schema: { type: "object" },
          integration_id: crypto.randomUUID(),
          [field]: "untrusted",
        }).success,
      ).toBe(false);
    },
  );

  it("agent-spec.schema.json matches the zod model", () => {
    const generated = `${JSON.stringify(z.toJSONSchema(AgentSpec), null, 2)}\n`;
    const path = join(import.meta.dirname, "agent-spec.schema.json");
    if (process.env.UPDATE_SCHEMA) writeFileSync(path, generated);
    // After changing spec.ts on purpose, run: UPDATE_SCHEMA=1 npm test
    expect(readFileSync(path, "utf8")).toBe(generated);
  });
});

/** The gas-company spec with one change applied: each rule below breaks exactly one thing. */
function issuesAfter(change: (spec: AgentSpec) => void) {
  const spec = AgentSpec.parse(read("valid", "gas-support-telugu.json"));
  change(spec);
  return validateWorkflow(spec);
}
const node = (spec: AgentSpec, id: string) => {
  const found = spec.workflow.nodes.find((n) => n.id === id);
  if (!found) throw new Error(`no node ${id}`);
  return found;
};
const edge = (spec: AgentSpec, id: string) => {
  const found = spec.workflow.edges.find((e) => e.id === id);
  if (!found) throw new Error(`no edge ${id}`);
  return found;
};
const without = (spec: AgentSpec, ...edgeIds: string[]) => {
  spec.workflow.edges = spec.workflow.edges.filter((e) => !edgeIds.includes(e.id));
};

type Rule = [string, (spec: AgentSpec) => void, { code: string; node?: string; edge?: string }];

const rules: Rule[] = [
  ["two steps share an id", (s) => s.workflow.nodes.push({ ...node(s, "answer") }), { code: "duplicate_id", node: "answer" }],
  ["two connections share an id", (s) => s.workflow.edges.push({ ...edge(s, "e_tell"), target: "handoff", kind: "fallback" }), { code: "duplicate_id", edge: "e_tell" }],
  ["a connection points nowhere", (s) => s.workflow.edges.push({ id: "lost", source: "answer", target: "nowhere", kind: "fallback" }), { code: "dangling_edge", edge: "lost" }],
  ["a step connects to itself", (s) => s.workflow.edges.push({ id: "loop", source: "confirm", target: "confirm", kind: "fallback" }), { code: "self_loop", edge: "loop" }],
  ["no call start", (s) => { s.workflow.nodes = s.workflow.nodes.filter((n) => n.id !== "start"); without(s, "e_start"); }, { code: "no_start" }],
  ["two call starts", (s) => { s.workflow.nodes.push({ id: "start2", type: "call_start", name: "Second start" }); s.workflow.edges.push({ id: "e_start2", source: "start2", target: "greet", kind: "next" }); }, { code: "extra_start", node: "start2" }],
  ["something leads back to the start", (s) => s.workflow.edges.push({ id: "back", source: "greet", target: "start", kind: "fallback" }), { code: "start_has_incoming", node: "start" }],
  ["the start leads nowhere", (s) => without(s, "e_start"), { code: "start_outgoing", node: "start" }],
  ["no call ending", (s) => { node(s, "closing").type = "llm_response"; }, { code: "no_ending" }],
  ["a decision with one branch", (s) => without(s, "b_order", "b_complaint", "b_general"), { code: "too_few_branches", node: "intent" }],
  ["a branch without a condition", (s) => { delete edge(s, "b_general").condition; }, { code: "branch_without_condition", edge: "b_general" }],
  ["two branches with the same condition", (s) => { edge(s, "b_general").condition = "caller HAS a complaint"; }, { code: "duplicate_condition", node: "intent" }],
  ["a decision with a plain next step", (s) => s.workflow.edges.push({ id: "n_intent", source: "intent", target: "faq", kind: "next" }), { code: "next_from_branching", edge: "n_intent" }],
  ["a non-decision step that branches", (s) => { Object.assign(edge(s, "e_greet"), { kind: "branch", condition: "always" }); }, { code: "branch_from_non_branching", edge: "e_greet" }],
  ["two next steps", (s) => s.workflow.edges.push({ id: "e_tell2", source: "tell_status", target: "handoff", kind: "next" }), { code: "multiple_next", node: "tell_status" }],
  ["a tool step without a tool", (s) => { delete node(s, "fetch_status").tool; }, { code: "missing_tool", node: "fetch_status" }],
  ["a tool step with an unknown tool", (s) => { node(s, "fetch_status").tool = "teleport"; }, { code: "unknown_tool", node: "fetch_status" }],
  ["a collection step with no fields", (s) => { node(s, "identify").fields = []; }, { code: "missing_fields", node: "identify" }],
  ["a field collected twice", (s) => { const fields = node(s, "collect_order").fields ?? []; fields.push({ ...fields[1]! }); }, { code: "duplicate_field", node: "collect_order" }],
  ["a greeting that says nothing", (s) => { delete node(s, "greet").say; }, { code: "greeting_without_say", node: "greet" }],
  ["the call continues after the ending", (s) => s.workflow.edges.push({ id: "again", source: "closing", target: "greet", kind: "fallback" }), { code: "ending_continues", edge: "again" }],
  ["a post-call action during the call", (s) => s.workflow.edges.push({ id: "early", source: "answer", target: "summary", kind: "fallback" }), { code: "post_call_too_early", edge: "early" }],
  ["a post-call tool action without a tool", (s) => s.post_call_actions.push({ type: "tool", description: "Sync" }), { code: "missing_tool" }],
  ["a post-call action with an unknown tool", (s) => s.post_call_actions.push({ type: "webhook", description: "Notify", tool: "nope" }), { code: "unknown_tool" }],
  ["two tools share an id", (s) => s.tools.push({ ...s.tools[1]! }), { code: "duplicate_tool" }],
  ["a step nothing leads to", (s) => { s.workflow.nodes.push({ id: "orphan", type: "llm_response", name: "Orphan" }); s.workflow.edges.push({ id: "e_orphan", source: "orphan", target: "closing", kind: "next" }); }, { code: "unreachable", node: "orphan" }],
  ["a step that never ends the call", (s) => { s.workflow.nodes.push({ id: "stuck", type: "llm_response", name: "Stuck" }); s.workflow.edges.push({ id: "f_tell", source: "tell_status", target: "stuck", kind: "fallback" }); }, { code: "dead_end", node: "stuck" }],
];

describe("validateWorkflow", () => {
  it.each(rules)("reports %s", (_, change, expected) => {
    const issues = issuesAfter(change);
    expect(issues).toContainEqual(expect.objectContaining(expected));
    for (const issue of issues) expect(issue.message).not.toBe("");
  });

  it("reports a missing greeting only for an agent with a prompt", () => {
    const noGreeting = (s: AgentSpec) => {
      Object.assign(node(s, "greet"), { type: "llm_response" });
    };
    expect(issuesAfter(noGreeting)).toEqual([]);
    const missing = { code: "no_greeting", message: "The flow needs a greeting." };
    const prompt = "## Role\nYou answer for Lakshmi Gas.";
    expect(issuesAfter((s) => { noGreeting(s); s.prompt = prompt; })).toEqual([missing]);
    expect(issuesAfter((s) => { noGreeting(s); s.prompt = "x".repeat(12_001); })).toEqual([missing]);
    expect(issuesAfter((s) => { s.prompt = prompt; })).toEqual([]);
  });

  it("allows loops back to an earlier step", () => {
    // The fixture's confirm → collect_order fallback is a loop; it's valid.
    expect(issuesAfter(() => {})).toEqual([]);
  });

  it("reports only unreachable, not also dead end, for an orphan that ends the call", () => {
    const codes = issuesAfter((s) => {
      s.workflow.nodes.push({ id: "orphan", type: "llm_response", name: "Orphan" });
      s.workflow.edges.push({ id: "e_orphan", source: "orphan", target: "closing", kind: "next" });
    }).map((i) => i.code);
    expect(codes).toEqual(["unreachable"]);
  });
});

describe("tool roles", () => {
  const cases = JSON.parse(
    readFileSync(join(import.meta.dirname, "fixtures", "tool-roles.json"), "utf8"),
  ) as { action_id: string | null; role: string }[];
  const tool = (extra: object) =>
    Tool.parse({ id: "t", name: "t", description: "t", input_schema: { type: "object" }, integration_id: null, ...extra });

  it.each(cases)("defaults $action_id to $role", ({ action_id, role }) => {
    expect(toolRole(tool(action_id ? { action_id } : {}))).toBe(role);
  });
  it("an explicit role wins, and parsing never adds one", () => {
    expect(toolRole(tool({ action_id: "send_template", role: "record" }))).toBe("record");
    expect("role" in tool({ action_id: "send_template" })).toBe(false);
    expect(Tool.safeParse({ ...tool({}), role: "bogus" }).success).toBe(false);
  });
  it("prototype keys are not roles, and only lead or custom tools without a yes may record", () => {
    expect(toolRole({ action_id: "constructor" })).toBe("request");
    expect(canRecord({ action_id: "append_lead", confirmation_mode: "none", risk: "medium" })).toBe(true);
    expect(canRecord({})).toBe(true);
    for (const t of [
      { action_id: "create_event" },
      { action_id: "send_template" },
      { action_id: "append_lead", confirmation_mode: "caller_confirmation" },
      { action_id: "append_lead", risk: "high" },
    ])
      expect(canRecord(t)).toBe(false);
  });
  it("covers every action id", () => {
    expect(INTEGRATION_ACTION_IDS.every((id) => cases.some((c) => c.action_id === id))).toBe(true);
  });
});
