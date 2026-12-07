import { z } from "zod";

// Agent spec v2: what the application AI generates, the flow editor edits and the runtime executes.
// Shape only; the graph's meaning is checked by validateWorkflow (workflow.ts).
// agent-spec.schema.json is generated from this file and checked by spec.test.ts.

const text = z.string().trim().min(1);
/** Ids of nodes, edges and tools, and field names: stable, readable identifiers. */
const key = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/,
    "Use lowercase letters, digits and _ (start with a letter).",
  );
/** A JSON Schema describing an object (tool inputs, call outcome). */
const ObjectSchema = z.looseObject({ type: z.literal("object") });

export const LANGUAGES = ["te-IN", "hi-IN", "en-IN"] as const;
export const AGENT_TYPES = [
  "customer_support",
  "sales",
  "receptionist",
  "personal_assistant",
  "appointment_booking",
  "lead_generation",
  "technical_support",
  "order_management",
  "real_estate",
  "custom",
] as const;
export const NODE_TYPES = [
  "call_start",
  "greeting",
  "customer_identification",
  "user_input",
  "intent_classification",
  "information_collection",
  "condition",
  "decision_branch",
  "knowledge_retrieval",
  "tool_execution",
  "api_request",
  "llm_response",
  "human_handoff",
  "confirmation",
  "error_handling",
  "retry",
  "call_ending",
  "post_call_action",
] as const;
export const EDGE_KINDS = ["next", "branch", "fallback", "escalation"] as const;

export const Language = z.enum(LANGUAGES);

export const Field = z.strictObject({
  name: key,
  description: text,
  type: z.enum(["text", "number", "date", "time", "phone", "email"]),
  required: z.boolean(),
});

export const WorkflowNode = z.strictObject({
  id: key,
  type: z.enum(NODE_TYPES),
  name: text,
  purpose: text.optional(),
  instructions: text.optional(), // what the agent does here
  say: text.optional(), // what the agent says
  expects: text.optional(), // what the caller is expected to say
  fields: z.array(Field).optional(),
  tool: key.optional(),
  timeout_secs: z.number().int().min(1).max(600).optional(),
  max_retries: z.number().int().min(0).max(5).optional(),
  position: z.strictObject({ x: z.number(), y: z.number() }).optional(), // editor layout only
});

export const WorkflowEdge = z.strictObject({
  id: key,
  source: key,
  target: key,
  kind: z.enum(EDGE_KINDS),
  condition: text.optional(),
});

export const INTEGRATION_ACTION_IDS = [
  "execute",
  "check_availability",
  "find_free_slots",
  "create_event",
  "list_events",
  "reschedule_event",
  "cancel_event",
  "append_lead",
  "update_lead",
  "create_lead",
  "send_template",
] as const;

export const Tool = z.strictObject({
  id: key,
  name: text,
  description: text,
  input_schema: ObjectSchema,
  integration_id: z.uuid().nullable(), // null until the user connects an integration
  action_id: z.enum(INTEGRATION_ACTION_IDS).optional(),
  connection_required: z.boolean().optional(),
  trigger_guidance: text.optional(),
  confirmation_mode: z
    .enum(["none", "caller_confirmation", "configured"])
    .optional(),
  idempotency_mode: z
    .enum(["safe_read", "application_key", "method_dependent"])
    .optional(),
  risk: z.enum(["low", "medium", "high"]).optional(),
  // When the agent uses it; absent: toolRole() picks by action_id. Never added by parsing (specs are hashed).
  role: z.enum(["request", "offer", "record"]).optional(),
});

export type ToolRole = "request" | "offer" | "record";
const DEFAULT_ROLE: Record<string, ToolRole> = {
  send_template: "offer",
  append_lead: "record",
  update_lead: "record",
  create_lead: "record",
};
/** The tool's role: its own, else the default for its action (calendar, custom API and unknown: request). */
export const toolRole = (tool: {
  role?: ToolRole;
  action_id?: string;
}): ToolRole =>
  tool.role ??
  (Object.hasOwn(DEFAULT_ROLE, tool.action_id ?? "")
    ? DEFAULT_ROLE[tool.action_id!]
    : "request");

/**
 * Whether a tool may be a "record" action (run after the call, without the caller's yes): the lead family or a
 * custom API, never one that needs the caller's consent, is high risk, or books/messages (calendar, WhatsApp).
 */
export const canRecord = (tool: {
  action_id?: string;
  confirmation_mode?: string;
  risk?: string;
}) =>
  tool.confirmation_mode !== "caller_confirmation" &&
  tool.risk !== "high" &&
  (!tool.action_id ||
    tool.action_id === "execute" ||
    ["append_lead", "update_lead", "create_lead"].includes(tool.action_id));

/** How the agent delivers speech; optional in a spec, and DEFAULT_SPEECH applies when it's absent. */
export const Speech = z.strictObject({
  // Short listening sounds ("mm-hmm") while the caller speaks for a while.
  backchannel: z.strictObject({
    enabled: z.boolean(),
    min_speech_secs: z.number().min(2).max(10),
    cooldown_secs: z.number().min(4).max(60),
  }),
  match_caller_pace: z.boolean(), // speed up or slow down by up to 10% with the caller
  honorific: text.max(40).optional(), // how to address callers, e.g. "అండి", "जी", "sir or madam"
  pronunciations: z
    .array(z.strictObject({ word: text.max(60), say_as: text.max(120) }))
    .max(50),
});

// Ranges said in words: the dashboard shows these fields in its own units (minutes or seconds).
const LONGEST_CALL = "The longest call must be from 1 minute to 2 hours.";
const WARNING =
  "The warning must come from 0 seconds to 10 minutes before the end.";
const MAX_WAIT =
  "The longest wait for someone to answer must be from 10 seconds to 10 minutes.";
/** How long a call may last; absent: no limit. The runtime ends the call at max_seconds, warning the caller
 * warn_seconds before (0: no warning). */
export const CallLimit = z
  .strictObject({
    max_seconds: z
      .number()
      .int(LONGEST_CALL)
      .min(60, LONGEST_CALL)
      .max(7200, LONGEST_CALL), // 1 minute to 2 hours
    warn_seconds: z.number().int(WARNING).min(0, WARNING).max(600, WARNING),
  })
  .refine((l) => l.warn_seconds < l.max_seconds, {
    path: ["warn_seconds"],
    message: "The warning must come before the end of the call.",
  });

export const WEEKDAYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write times like 09:00 or 18:30.");
/**
 * The time zones handoff hours can be in: IANA names exactly as written, case included (the runtime's time zone
 * database is case-sensitive), from this platform's list. The dashboard offers exactly these.
 * shortcut: Node's ICU still lists India as Asia/Calcutta and has no UTC entry, so the builder's Asia/Kolkata
 * and UTC are added; revisit if another renamed zone is needed.
 */
export const TIME_ZONES: readonly string[] = [
  ...new Set([...Intl.supportedValuesOf("timeZone"), "Asia/Kolkata", "UTC"]),
].sort();
const ZONES = new Set(TIME_ZONES);
const timezone = z
  .string()
  .refine(
    (name) => ZONES.has(name),
    "Choose a time zone from the list, like Asia/Kolkata.",
  );

/**
 * Handing a caller to a person: the settings every transfer runs with, whether the agent offers it (the
 * transfer_to_person function), a human_handoff step reaches it, or an escalation rule calls for it. Absent
 * or disabled: the agent never offers a person, and a human_handoff step offers the fallback instead.
 */
export const Handoff = z
  .strictObject({
    enabled: z.boolean(),
    team: text.max(80).optional(), // who takes over, as callers would hear it, e.g. "our billing team"
    destination: z
      .string()
      .trim()
      .min(1, "Say where transfers go.")
      .max(200)
      .optional(), // the number or address a transfer goes to; never in the prompt
    // When the team takes calls; none: any time. Overnight hours close the next day.
    hours: z
      .array(
        z
          .strictObject({
            days: z
              .array(z.enum(WEEKDAYS))
              .min(1, "Choose at least one day for each set of hours.")
              .max(7),
            opens: time,
            closes: time,
          })
          .refine((h) => h.opens !== h.closes, {
            message: "Opening and closing times must differ.",
          })
          .refine((h) => new Set(h.days).size === h.days.length, {
            message: "A day is listed twice.",
          }),
      )
      .max(14),
    timezone,
    max_wait_secs: z
      .number()
      .int(MAX_WAIT)
      .min(10, MAX_WAIT)
      .max(600, MAX_WAIT), // how long a transfer may wait for someone to answer
    fallback: z.enum(["callback", "message", "end"]), // when no one can take the call
    callback_allowed: z.boolean(), // the agent may promise that someone calls back
  })
  .refine((h) => !h.enabled || h.destination, {
    path: ["destination"],
    message: "Say where transfers go.",
  })
  .refine((h) => h.fallback !== "callback" || h.callback_allowed, {
    path: ["fallback"],
    message: "A call back can't be the fallback unless call backs are allowed.",
  });

/**
 * How freely the agent talks: "guided" walks its flow step by step; "open" may answer questions and run any of
 * its actions at any point. end_uninterested: hang up politely when the caller shows no interest. Absent: guided,
 * false (the runtime, voice/spec.py, uses the same).
 */
export const Conversation = z.strictObject({
  mode: z.enum(["guided", "open"]),
  end_uninterested: z.boolean(),
});

/** The background sounds a voice can have under it; the dashboard plays the files of the same names. */
export const AMBIENCE_SOUNDS = [
  "call_center",
  "general_store",
  "hotel",
  "office",
  "quiet",
] as const;
export type AmbienceSound = (typeof AMBIENCE_SOUNDS)[number];

export const AgentSpec = z.strictObject({
  spec_version: z.literal(2),
  agent: z.strictObject({
    name: text.max(80),
    type: z.enum(AGENT_TYPES),
    description: text,
    purpose: text,
  }),
  personality: z.strictObject({
    tone: text,
    style: text,
    formality: z.enum(["casual", "neutral", "formal"]),
  }),
  // What the agent is told, word for word, in place of the role built from `agent`, `personality` and
  // `objectives`; no default: stored specs are hashed, so parsing must not add keys.
  prompt: text.max(12_000).optional(),
  languages: z
    .strictObject({
      primary: Language,
      secondary: z.array(Language),
      auto_detect: z.boolean(),
      allow_switching: z.boolean(),
      keep_english_terms: z.boolean(),
    })
    .refine((l) => !l.secondary.includes(l.primary), {
      path: ["secondary"],
      message: "The primary language can't also be a secondary language.",
    }),
  // Speed for every voice; pitch (Sarvam bulbul:v4-flash) and expressiveness (Sarvam bulbul:v3's
  // "temperature") only where the voice supports them: the dashboard checks which voice takes what.
  voice: z.strictObject({
    provider: z.enum(["sarvam", "cartesia"]),
    voice_id: text,
    speed: z.number().min(0.5).max(2),
    pitch: z.number().min(-0.75).max(0.75).optional(),
    expressiveness: z.number().min(0.01).max(1).optional(),
    // Background sound under the voice; absent = none (no default: stored specs are hashed). Runtime: voice/spec.py.
    ambience: z
      .strictObject({
        sound: z.enum(AMBIENCE_SOUNDS),
        volume: z.number().min(0).max(1),
      })
      .optional(),
    // Voice filter (cleans the voice for phone calls); absent = off (no default: stored specs are hashed). Runtime: voice/spec.py.
    polish: z.boolean().optional(),
  }),
  speech: Speech.optional(), // no default: stored specs are hashed, so parsing must not add keys
  call_limit: CallLimit.optional(),
  handoff: Handoff.optional(),
  conversation: Conversation.optional(), // no default (hashed); absent: guided, calls continue
  objectives: z.array(text),
  workflow: z.strictObject({
    nodes: z.array(WorkflowNode).min(1),
    edges: z.array(WorkflowEdge),
  }),
  knowledge_sources: z.array(z.strictObject({ document_id: z.uuid() })),
  tools: z.array(Tool),
  guardrails: z.array(text),
  escalation_rules: z.array(
    z.strictObject({
      when: text,
      action: z.enum(["transfer", "callback", "ticket"]),
      target: text.optional(),
    }),
  ),
  post_call_actions: z.array(
    z.strictObject({
      type: z.enum(["summary", "webhook", "tool"]),
      description: text,
      tool: key.optional(),
    }),
  ),
  outcome_schema: ObjectSchema,
  test_scenarios: z.array(
    z.strictObject({ name: text, caller: text, expect: text }),
  ),
});

export type Language = z.infer<typeof Language>;
export type Field = z.infer<typeof Field>;
export type WorkflowNode = z.infer<typeof WorkflowNode>;
export type WorkflowEdge = z.infer<typeof WorkflowEdge>;
export type Tool = z.infer<typeof Tool>;
export type AgentSpec = z.infer<typeof AgentSpec>;
export type Speech = z.infer<typeof Speech>;
export type CallLimit = z.infer<typeof CallLimit>;
export type Handoff = z.infer<typeof Handoff>;
export type Conversation = z.infer<typeof Conversation>;

/** What the dashboard shows for a spec without `conversation`. */
export const DEFAULT_CONVERSATION: Conversation = {
  mode: "guided",
  end_uninterested: false,
};

/** What the dashboard shows for a spec without `handoff`: off, any time, nothing offered instead. */
export const DEFAULT_HANDOFF: Handoff = {
  enabled: false,
  hours: [],
  timezone: "Asia/Kolkata",
  max_wait_secs: 60,
  fallback: "end",
  callback_allowed: false,
};

/** The speech settings of a spec without `speech`; the runtime (voice/spec.py) uses the same. */
export const DEFAULT_SPEECH: Speech = {
  backchannel: { enabled: false, min_speech_secs: 3, cooldown_secs: 8 },
  match_caller_pace: true,
  pronunciations: [],
};
export type NodeType = (typeof NODE_TYPES)[number];
