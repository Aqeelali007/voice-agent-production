import { z } from "zod";

// Agent spec v2: what the application AI generates, the flow editor edits and the runtime executes.
// Shape only; the graph's meaning is checked by validateWorkflow (workflow.ts).
// agent-spec.schema.json is generated from this file and checked by spec.test.ts.

const text = z.string().trim().min(1);
/** Ids of nodes, edges and tools, and field names: stable, readable identifiers. */
const key = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,63}$/, "Use lowercase letters, digits and _ (start with a letter).");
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

export const Tool = z.strictObject({
  id: key,
  name: text,
  description: text,
  input_schema: ObjectSchema,
  integration_id: z.uuid().nullable(), // null until the user connects an integration
});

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
  voice: z.strictObject({
    provider: z.enum(["sarvam", "cartesia"]),
    voice_id: text,
    speed: z.number().min(0.5).max(2),
  }),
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
  test_scenarios: z.array(z.strictObject({ name: text, caller: text, expect: text })),
});

export type Language = z.infer<typeof Language>;
export type Field = z.infer<typeof Field>;
export type WorkflowNode = z.infer<typeof WorkflowNode>;
export type WorkflowEdge = z.infer<typeof WorkflowEdge>;
export type Tool = z.infer<typeof Tool>;
export type AgentSpec = z.infer<typeof AgentSpec>;
export type NodeType = (typeof NODE_TYPES)[number];
