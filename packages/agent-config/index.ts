// The agent spec (v2): the contract between the dashboard and the voice runtime. spec.ts is the zod model,
// agent-spec.schema.json is generated from it (spec.test.ts checks it), and services/voice/voice/spec.py
// mirrors it in pydantic; both sides run the fixtures in fixtures/spec.
export * from "./spec";
export * from "./workflow";
