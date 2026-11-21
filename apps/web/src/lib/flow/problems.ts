import { AgentSpec, validateWorkflow } from "@voice/agent-config";

export type Problem = { message: string; node?: string; edge?: string };

const FIELD_NAMES: Record<string, string> = {
  name: "Name",
  say: "What the agent says",
  instructions: "What the agent does",
  purpose: "Purpose",
  expects: "Expected reply",
  condition: "Condition",
  description: "Field description",
  timeout_secs: "Timeout",
  max_retries: "Retries",
};

/**
 * Everything wrong with a spec, each tied to the step or connection it's about: shape errors first
 * (an empty name), then the call flow's rules. The editor shows these; the server checks the same.
 */
export function listProblems(spec: unknown): Problem[] {
  const parsed = AgentSpec.safeParse(spec);
  if (parsed.success) return validateWorkflow(parsed.data);

  const workflow = (spec as AgentSpec).workflow;
  return parsed.error.issues.map((issue) => {
    const [section, list, index, field] = issue.path;
    const at =
      section === "workflow" && typeof index === "number"
        ? list === "nodes"
          ? { node: workflow?.nodes?.[index]?.id }
          : { edge: workflow?.edges?.[index]?.id }
        : {};
    const label =
      typeof field === "string" ? (FIELD_NAMES[field] ?? field) : "This value";
    const message =
      issue.code === "too_small" && issue.origin === "string"
        ? `${label} can't be empty.`
        : `${label}: ${issue.message}`;
    return { message, ...at };
  });
}
