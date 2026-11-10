import type { AgentConfig } from "@voice/agent-config";

// Labels for the contract's enums; Record<> makes TypeScript flag any value added to the contract.

export const LANGUAGES: Record<AgentConfig["language"], string> = {
  "te-IN": "Telugu",
  "hi-IN": "Hindi",
  "en-IN": "Indian English",
};

export const AGENT_TYPES: Record<AgentConfig["agent_type"], string> = {
  lead_calling: "Lead calling",
  appointment_booking: "Appointment booking",
  customer_support: "Customer support",
};

/** What a new agent starts with. */
export const NEW_AGENT: AgentConfig = {
  config_version: 1,
  name: "",
  language: "te-IN",
  agent_type: "appointment_booking",
  voice: { provider: "sarvam", voice_id: "kavitha_te_conversation" },
  greeting: "",
  system_prompt: "",
  guardrails: [],
  knowledge: "",
  flow: [],
  outcome_schema: { type: "object", properties: {} },
};
