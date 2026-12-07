import {
  AGENT_TYPES,
  type AgentSpec,
  EDGE_KINDS,
  LANGUAGES,
  NODE_TYPES,
} from "@voice/agent-config";
import { z } from "zod";

import { LONGEST_ANSWER } from "@/lib/creation";
import {
  COMMITMENT_TYPES,
  type CommitmentType,
  ISSUE_KINDS,
  type IssueKind,
} from "@/lib/improvements";
import { RUBRIC, type RubricItem } from "@/lib/quality";

const TOOL_ROLES = ["request", "offer", "record"] as const;

// What the application AI returns, as structured output. These shapes follow the API's structured
// output rules (every object closed, no open-ended maps), so tool inputs and the call outcome are
// lists of fields here; toAgentSpec() turns them into the agent spec's JSON Schemas.

/** Everything the builder learns about the agent, filled in over the conversation. */
export const Requirements = z.object({
  agent_name: z
    .string()
    .nullable()
    .describe("A short name for the agent, e.g. 'Lakshmi Gas helpline'"),
  business_name: z.string().nullable(),
  business_type: z.string().nullable(),
  agent_type: z.enum(AGENT_TYPES).nullable(),
  purpose: z.string().nullable(),
  target_customers: z.string().nullable(),
  responsibilities: z.array(z.string()),
  primary_language: z.enum(LANGUAGES).nullable(),
  other_languages: z.array(z.enum(LANGUAGES)),
  language_switching: z.boolean().nullable(),
  communication_style: z.string().nullable(),
  workflows: z.array(z.object({ name: z.string(), steps: z.string() })),
  customer_information: z
    .array(z.string())
    .describe("What the agent must collect from callers"),
  external_systems: z
    .array(z.string())
    .describe("Systems it must read or update, e.g. an order system"),
  escalation: z.array(z.string()).describe("When to hand over to a person"),
  restrictions: z.array(z.string()),
  expected_outcomes: z.array(z.string()),
  products_services: z.array(z.string()),
  business_info: z
    .array(z.string())
    .describe(
      "Prices (with currency), policies and other facts, exactly as the user stated them",
    ),
  opening_hours: z
    .array(
      z.object({
        days: z.string().describe("e.g. 'Mon–Sat'"),
        opens: z.string().describe("24-hour HH:MM"),
        closes: z.string().describe("24-hour HH:MM"),
      }),
    )
    .describe("Only as the user stated them"),
  timezone: z
    .string()
    .nullable()
    .describe("IANA name, e.g. 'Asia/Kolkata'; only once the user confirms it"),
  service_area: z.string().nullable(),
  qualification_criteria: z.array(z.string()),
  faqs: z
    .array(z.string())
    .describe("Common questions or objections and how to answer them"),
  follow_up: z
    .array(z.string())
    .describe("What happens after a call, and when"),
  handoff_contact: z
    .string()
    .nullable()
    .describe("Who takes over, how to reach them and when they're available"),
  max_call_minutes: z.number().nullable(),
});
export type Requirements = z.infer<typeof Requirements>;

export const EMPTY_REQUIREMENTS: Requirements = {
  agent_name: null,
  business_name: null,
  business_type: null,
  agent_type: null,
  purpose: null,
  target_customers: null,
  responsibilities: [],
  primary_language: null,
  other_languages: [],
  language_switching: null,
  communication_style: null,
  workflows: [],
  customer_information: [],
  external_systems: [],
  escalation: [],
  restrictions: [],
  expected_outcomes: [],
  products_services: [],
  business_info: [],
  opening_hours: [],
  timezone: null,
  service_area: null,
  qualification_criteria: [],
  faqs: [],
  follow_up: [],
  handoff_contact: null,
  max_call_minutes: null,
};

/** One builder turn: the updated requirements and what the builder says next. */
export const DiscoveryTurn = z.object({
  requirements: Requirements.describe(
    "The complete requirements so far, including earlier answers",
  ),
  missing: z
    .array(z.string())
    .describe("Important things still unknown, in plain words"),
  ready: z
    .boolean()
    .describe("True when a sensible first version can be designed"),
  reply: z.string().describe("Your next message to the user"),
});
export type DiscoveryTurn = z.infer<typeof DiscoveryTurn>;

const Param = z.object({
  name: z.string(),
  type: z.enum(["string", "number", "boolean"]),
  description: z.string(),
  required: z.boolean(),
});

/** The designed agent, before it becomes an AgentSpec (see toAgentSpec). */
export const Draft = z.object({
  agent: z.object({
    name: z.string(),
    type: z.enum(AGENT_TYPES),
    description: z.string(),
    purpose: z.string(),
  }),
  personality: z.object({
    tone: z.string(),
    style: z.string(),
    formality: z.enum(["casual", "neutral", "formal"]),
  }),
  languages: z.object({
    primary: z.enum(LANGUAGES),
    secondary: z.array(z.enum(LANGUAGES)),
    auto_detect: z.boolean(),
    allow_switching: z.boolean(),
    keep_english_terms: z.boolean(),
  }),
  objectives: z.array(z.string()),
  nodes: z.array(
    z.object({
      id: z.string(),
      type: z.enum(NODE_TYPES),
      name: z.string(),
      purpose: z.string().nullable(),
      instructions: z.string().nullable(),
      say: z.string().nullable(),
      expects: z.string().nullable(),
      fields: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          type: z.enum(["text", "number", "date", "time", "phone", "email"]),
          required: z.boolean(),
        }),
      ),
      tool: z.string().nullable(),
      timeout_secs: z.number().int().min(1).max(600).nullable(), // the spec's limits
      max_retries: z.number().int().min(0).max(5).nullable(),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string(),
      source: z.string(),
      target: z.string(),
      kind: z.enum(EDGE_KINDS),
      condition: z.string().nullable(),
    }),
  ),
  tools: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      role: z.enum(TOOL_ROLES),
      parameters: z.array(Param),
    }),
  ),
  guardrails: z.array(z.string()),
  escalation_rules: z.array(
    z.object({
      when: z.string(),
      action: z.enum(["transfer", "callback", "ticket"]),
      target: z.string().nullable(),
    }),
  ),
  post_call_actions: z.array(
    z.object({
      type: z.enum(["summary", "webhook", "tool"]),
      description: z.string(),
      tool: z.string().nullable(),
    }),
  ),
  outcome_fields: z.array(Param).describe("What to record about each call"),
});
export type Draft = z.infer<typeof Draft>;

// A new agent's one response (below) is read leniently: its only call isn't spent again over a missing
// value, a capital letter or a stray null. A description goes on the inner schema, and each field is its
// own instance: the SDK turns anything shared into a $ref, which loses the description.
const line = (about?: string) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v.trim() : ""),
    about ? z.string().describe(about) : z.string(),
  );
const flag = () => z.preprocess((v) => v === true || v === "true", z.boolean());
const count = (about: string) =>
  z.preprocess((v) => Number(v) || 0, z.number().describe(about));
const list = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => (Array.isArray(v) ? v : []), z.array(item));
/** One of the values however it's capitalised or punctuated; anything else is `other`, if there is one. */
const read = <T extends string>(values: readonly T[], v: unknown) => {
  const plain = (s: unknown) =>
    String(s)
      .toLowerCase()
      .replace(/[^a-z]/g, "");
  return values.find((value) => plain(value) === plain(v));
};
const oneOf = <T extends string>(values: readonly T[], other?: T) =>
  z.preprocess((v) => read(values, v) ?? other ?? v, z.enum(values));

export const QUESTION_TOPICS = [
  "products",
  "services",
  "policies",
  "order_process",
  "customer_handling",
  "business_rules",
  "responsibilities",
] as const;

/** Part of the prompt: each item, and the one step it depends on ("" for none). */
const items = () => list(z.object({ text: line(), step: line() }));
const params = () =>
  list(
    z.object({
      name: line(),
      type: oneOf(["string", "number", "boolean"], "string"),
      description: line(),
      required: flag(),
    }),
  );

/**
 * Everything the one generation call returns (build-agent.ts makes it an agent). No field is nullable,
 * optional or a union: Claude allows at most 16 unions in a request. Empty values are "", [] or 0. It's
 * stored as JSON, and parsing it again changes nothing.
 */
export const GeneratedAgent = z.object({
  questions: list(
    z.object({
      id: line("Unique, in snake_case"),
      topic: oneOf(QUESTION_TOPICS, "business_rules"),
      question: line(),
      detail: line("What's asked about, as a short noun phrase"),
      multiple: flag(),
      options: list(
        z.object({
          label: line(),
          rule: line("What choosing it means for the agent"),
          turns_off: list(line("A step id")),
        }),
      ),
      skip_turns_off: list(line("A step id")),
    }),
  ),
  agent: z.object({
    name: line("At most 80 characters"),
    type: oneOf(AGENT_TYPES, "custom"),
    description: line(),
    purpose: line(),
  }),
  personality: z.object({
    tone: line(),
    style: line(),
    formality: oneOf(["casual", "neutral", "formal"], "neutral"),
  }),
  language: oneOf(LANGUAGES),
  other_languages: z.preprocess(
    (v) => (Array.isArray(v) ? v.flatMap((l) => read(LANGUAGES, l) ?? []) : []),
    z.array(z.enum(LANGUAGES)),
  ),
  // The call start is added in code, so one the model adds anyway is dropped.
  steps: z.preprocess(
    (v) =>
      Array.isArray(v)
        ? v.filter((step) => !read(["call_start"], step?.type))
        : [],
    z.array(
      z.object({
        id: line("Unique, in snake_case"),
        type: oneOf(NODE_TYPES.filter((t) => t !== "call_start")),
        name: line(),
        purpose: line(),
        instructions: line(),
        say: line(),
        expects: line(),
        fields: list(
          z.object({
            name: line(),
            description: line(),
            type: oneOf(
              ["text", "number", "date", "time", "phone", "email"],
              "text",
            ),
            required: flag(),
          }),
        ),
        tool: line("The id of the tool it runs"),
        timeout_secs: count("From 1 to 600, or 0 for the usual"),
        max_retries: count("From 1 to 5, or 0 for the usual"),
        exits: list(
          z.object({
            to: line("The id of the step it leads to"),
            kind: oneOf(EDGE_KINDS),
            condition: line(),
          }),
        ),
      }),
    ),
  ),
  tools: list(
    z.object({
      id: line(),
      name: line(),
      description: line(),
      role: oneOf(TOOL_ROLES, "request"),
      parameters: params(),
    }),
  ),
  role: line(),
  tone_notes: line(),
  goals: items(),
  responsibilities: items(),
  business_details: items(),
  scenarios: items(),
  business_rules: items(),
  handover: items(),
  post_call_actions: list(
    z.object({
      type: oneOf(["summary", "webhook", "tool"], "summary"),
      description: line(),
      tool: line(),
    }),
  ),
  outcome_fields: params(),
});
export type GeneratedAgent = z.infer<typeof GeneratedAgent>;

export { LONGEST_ANSWER };
export const LONGEST_OPTION = 200;
export const MOST_OPTIONS = 20;

/**
 * The owner's answers by question id. A question counts as skipped if it's marked so, isn't here, or has
 * neither a chosen option (by label) nor typed text. Unknown ids and options are ignored.
 */
export const Answers = z
  .record(
    z.string().max(100),
    z.strictObject({
      skipped: z.boolean(),
      options: z.array(z.string().max(LONGEST_OPTION)).max(MOST_OPTIONS),
      text: z.string().max(LONGEST_ANSWER, {
        error: `An answer can have up to ${LONGEST_ANSWER} characters.`,
      }),
    }),
  )
  .refine((answers) => Object.keys(answers).length <= 20, {
    error: "There are too many answers.",
  });
export type Answers = z.infer<typeof Answers>;

/** Ids must be lowercase snake_case; the model mostly complies, and this makes it certain. */
export function toId(raw: string) {
  const id = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (/^[a-z]/.test(id) ? id : `n_${id}`).slice(0, 64) || "step";
}

const text = (value: string | null) =>
  value?.trim() ? value.trim() : undefined;

function objectSchema(params: z.infer<typeof Param>[]) {
  return {
    type: "object" as const,
    properties: Object.fromEntries(
      params.map((p) => [
        toId(p.name),
        { type: p.type, description: p.description },
      ]),
    ),
    required: params.filter((p) => p.required).map((p) => toId(p.name)),
  };
}

/**
 * The draft as an agent spec (not yet validated: the caller runs AgentSpec and validateWorkflow).
 * The voice is a default for the primary language; the user picks the real one later.
 */
export function toAgentSpec(
  draft: Draft,
  voice: AgentSpec["voice"],
  knowledgeSources: string[] = [],
): unknown {
  return {
    spec_version: 2,
    agent: draft.agent,
    personality: draft.personality,
    languages: {
      ...draft.languages,
      secondary: draft.languages.secondary.filter(
        (l) => l !== draft.languages.primary,
      ),
    },
    voice,
    objectives: draft.objectives,
    workflow: {
      nodes: draft.nodes.map((n) => ({
        id: toId(n.id),
        type: n.type,
        name: n.name,
        purpose: text(n.purpose),
        instructions: text(n.instructions),
        say: text(n.say),
        expects: text(n.expects),
        fields: n.fields.length
          ? n.fields.map((f) => ({ ...f, name: toId(f.name) }))
          : undefined,
        tool: n.tool ? toId(n.tool) : undefined,
        timeout_secs: n.timeout_secs ?? undefined,
        max_retries: n.max_retries ?? undefined,
      })),
      edges: draft.edges.map((e) => ({
        id: toId(e.id),
        source: toId(e.source),
        target: toId(e.target),
        kind: e.kind,
        condition: text(e.condition),
      })),
    },
    knowledge_sources: knowledgeSources.map((document_id) => ({ document_id })),
    tools: draft.tools.map((t) => ({
      id: toId(t.id),
      name: t.name,
      description: t.description,
      input_schema: objectSchema(t.parameters),
      integration_id: null,
      role: t.role,
    })),
    guardrails: draft.guardrails,
    escalation_rules: draft.escalation_rules.map((r) => ({
      ...r,
      target: text(r.target),
    })),
    post_call_actions: draft.post_call_actions.map((a) => ({
      ...a,
      tool: a.tool ? toId(a.tool) : undefined,
    })),
    outcome_schema: objectSchema(draft.outcome_fields),
    test_scenarios: [], // the spec keeps the field; nothing fills or reads it any more
  };
}

/** A call's summary for the business (src/server/calls/). */
export const CallSummary = z.object({
  summary: z.string().describe("Two or three plain sentences in English"),
});

/** The summary plus, when the agent has record actions, the AI's input for each (a JSON string: strict schemas have no open objects). */
export const CallSummaryWithRecords = CallSummary.extend({
  record_inputs: z.array(
    z.object({ tool: z.string(), input_json: z.string() }),
  ),
});

/** One of the AI's quality verdicts on a call (lib/quality.ts), with its evidence. */
const RubricAnswer = z.object({
  item: z.enum(Object.keys(RUBRIC) as [RubricItem, ...RubricItem[]]),
  verdict: z.enum(["pass", "fail", "not_applicable"]),
  evidence: z
    .string()
    .describe("A short exact quote from the call that shows it, or empty"),
});

/** A finished call, checked: how it went, what went wrong, what the agent promised, and the quality rubric. */
export const CallAnalysis = z.object({
  outcome: z
    .enum(["resolved", "partly_resolved", "not_resolved", "handed_over"])
    .describe("Whether the caller got what they called for"),
  outcome_note: z
    .string()
    .describe("One plain sentence in English on how the call went"),
  issues: z.array(
    z.object({
      kind: z.enum(Object.keys(ISSUE_KINDS) as [IssueKind, ...IssueKind[]]),
      step_id: z
        .string()
        .nullable()
        .describe("The id of the flow step where it happened, if known"),
      quote: z
        .string()
        .describe("A short exact quote from the call that shows it"),
      detail: z.string().describe("One plain sentence in English"),
    }),
  ),
  commitments: z.array(
    z.object({
      type: z.enum(
        Object.keys(COMMITMENT_TYPES) as [CommitmentType, ...CommitmentType[]],
      ),
      description: z
        .string()
        .describe("What the agent promised, in one plain English sentence"),
      due: z
        .string()
        .nullable()
        .describe("When, as said in the call ('tomorrow by 5 pm'), or null"),
    }),
  ),
  // Invalid items are dropped and a missing list is empty, so a bad verdict never fails the whole analysis.
  rubric: z.preprocess(
    (items) =>
      Array.isArray(items)
        ? items.filter((i) => RubricAnswer.safeParse(i).success)
        : [],
    z.array(RubricAnswer),
  ),
});
export type CallAnalysis = z.infer<typeof CallAnalysis>;
/** An analysis as stored in call_analyses.result; the rubric is stored apart (evaluation). */
export type StoredAnalysis = Omit<CallAnalysis, "rubric">;

/** The worded proposal for a recurring issue; the change is checked against the draft in code. */
export const Proposal = z.object({
  title: z.string().describe("What to improve, in a few words"),
  why: z.string().describe("Why, in one or two plain sentences"),
  impact: z.string().describe("The expected effect on calls, in one sentence"),
  risks: z.string().describe("What could get worse, in one sentence"),
  change: z.object({
    kind: z.enum(["node_text", "guardrail"]),
    step_id: z
      .string()
      .nullable()
      .describe("For node_text: the id of the step to change"),
    field: z
      .enum(["say", "instructions"])
      .nullable()
      .describe("For node_text: which text of the step"),
    text: z
      .string()
      .describe("The complete new text of that field, or the new rule"),
  }),
});
export type Proposal = z.infer<typeof Proposal>;
