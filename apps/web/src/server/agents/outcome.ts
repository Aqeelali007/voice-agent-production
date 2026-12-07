import { OutcomeFields, withOutcomeFields } from "@/lib/outcome-fields";
import { saveDraft } from "@/server/agents/agents";
import type { OrgScope } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

/** Saves what a call records at the end into the draft; the rows are checked again here. */
export async function saveOutcomeFields(
  scope: OrgScope,
  id: string,
  input: unknown,
) {
  if (!canManage(scope))
    return {
      error: "Only the workspace's owners and admins can change this.",
    };
  const parsed = OutcomeFields.safeParse(input);
  if (!parsed.success)
    return { error: `Not saved: ${parsed.error.issues[0]?.message}` };
  return saveDraft(
    scope,
    id,
    (draft) => ({
      outcome_schema: withOutcomeFields(draft.outcome_schema, parsed.data),
    }),
    "agent.outcome_edited",
  );
}
