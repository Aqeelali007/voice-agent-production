import { z } from "zod";

// The contract between the dashboard (agent-builder) and the voice service (voice-runtime).
// agent-config.schema.json is generated from this and checked by config.test.ts;
// services/voice/voice/config.py mirrors it, and both sides run the same fixtures.

const text = z.string().trim().min(1);

export const VoiceRef = z.strictObject({
  provider: z.enum(["sarvam", "cartesia"]),
  voice_id: text,
});

export const FlowStep = z.strictObject({
  name: text,
  instruction: text,
});

export const AgentConfig = z.strictObject({
  config_version: z.literal(1),
  name: text,
  language: z.enum(["te-IN", "hi-IN", "en-IN"]),
  agent_type: z.enum(["lead_calling", "appointment_booking", "customer_support"]),
  voice: VoiceRef,
  greeting: text,
  system_prompt: text,
  guardrails: z.array(text),
  knowledge: z.string(), // extracted document text; empty when no PDF is uploaded
  flow: z.array(FlowStep),
  outcome_schema: z.record(z.string(), z.unknown()), // JSON Schema the post-call outcome must match
});

// Spec v2 (the platform's contract). v1 above is removed once the runtime runs v2 (task 7.3).
export * from "./spec";
export * from "./workflow";

export type VoiceRef = z.infer<typeof VoiceRef>;
export type FlowStep = z.infer<typeof FlowStep>;
export type AgentConfig = z.infer<typeof AgentConfig>;
