import type { AgentConfig, FlowStep } from "@voice/agent-config";

/** A flow step plus a stable React key, so rows keep their state when reordered. */
export type FlowRow = FlowStep & { key: number };

let nextKey = 0;

export function newFlowRow(
  step: FlowStep = { name: "", instruction: "" },
): FlowRow {
  return { ...step, key: nextKey++ };
}

/** The form's working copy: guardrails and the outcome schema are edited as text, flow steps as keyed rows. */
export type Draft = Omit<
  AgentConfig,
  "guardrails" | "flow" | "outcome_schema"
> & {
  guardrails: string;
  flow: FlowRow[];
  outcome_schema: string;
};

export function toDraft(config: AgentConfig): Draft {
  return {
    ...config,
    guardrails: config.guardrails.join("\n"),
    flow: config.flow.map((step) => newFlowRow(step)),
    outcome_schema: JSON.stringify(config.outcome_schema, null, 2),
  };
}

/** The config to save; undefined when the outcome schema isn't a JSON object. The server validates the rest. */
export function toConfig(draft: Draft): AgentConfig | undefined {
  let outcome: unknown;
  try {
    outcome = JSON.parse(draft.outcome_schema);
  } catch {
    return undefined;
  }
  if (typeof outcome !== "object" || outcome === null || Array.isArray(outcome))
    return undefined;

  return {
    ...draft,
    guardrails: draft.guardrails
      .split("\n")
      .map((rule) => rule.trim())
      .filter(Boolean),
    flow: draft.flow.map(({ name, instruction }) => ({ name, instruction })),
    outcome_schema: outcome as Record<string, unknown>,
  };
}
