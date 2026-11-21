import {
  AGENT_TYPES,
  type AgentSpec,
  EDGE_KINDS,
  LANGUAGES,
  NODE_TYPES,
} from "@voice/agent-config";
import { z } from "zod";

import {
  COMMITMENT_TYPES,
  type CommitmentType,
  ISSUE_KINDS,
  type IssueKind,
} from "@/lib/improvements";
import { RUBRIC, type RubricItem } from "@/lib/quality";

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
  test_scenarios: z.array(
    z.object({ name: z.string(), caller: z.string(), expect: z.string() }),
  ),
});
export type Draft = z.infer<typeof Draft>;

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
    test_scenarios: draft.test_scenarios,
  };
}

/** A call's summary for the business (src/server/calls/). */
export const CallSummary = z.object({
  summary: z.string().describe("Two or three plain sentences in English"),
});

/** The judge's verdict on one scenario test's call (src/server/scenarios/). */
export const Judgement = z.object({
  reason: z
    .string()
    .describe("One or two plain sentences for the business owner"),
  verdict: z.enum(["pass", "fail", "critical"]),
  // Missing or not text: none (a judgement without a suggestion is still a judgement).
  suggestion: z.preprocess(
    (text) => (typeof text === "string" ? text : ""),
    z
      .string()
      .describe(
        "For a fail or critical: what to change in the agent to fix it, in one plain sentence; empty for a pass",
      ),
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
