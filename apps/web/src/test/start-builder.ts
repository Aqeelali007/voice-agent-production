import { builderSessions } from "@/db/schema";
import { createAgent, transition } from "@/server/agents/agents";
import { answer, openingFor } from "@/server/builder/builder";
import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";
import { type OrgScope, withOrg } from "@/server/tenancy";

/** For tests only: an agent that began as an AI builder chat, like older ones, after the chat's first reply. */
export async function startBuilder(
  scope: OrgScope,
  input: { type: string | null; description: string },
) {
  const agentId = await createAgent(scope, "New agent");
  await withOrg(scope.organizationId, async (tx) => {
    await transition(tx, agentId, "DRAFT", "start_configuring");
    await tx.insert(builderSessions).values({
      agentId,
      organizationId: scope.organizationId,
      messages: [{ role: "user", text: openingFor(input) }],
      requirements: EMPTY_REQUIREMENTS,
    });
  });
  return { agentId, error: await answer(scope, agentId) };
}
