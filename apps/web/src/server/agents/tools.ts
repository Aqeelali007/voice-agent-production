import { z } from "zod";

import { saveDraft } from "@/server/agents/agents";
import { listIntegrations } from "@/server/integrations/integrations";
import type { OrgScope } from "@/server/tenancy";

const Connections = z.record(z.string(), z.uuid().nullable()); // tool id → integration id, or null

/** Connects the agent's tools to the workspace's own integrations, in its draft. */
export async function connectTools(
  scope: OrgScope,
  id: string,
  input: unknown,
) {
  const parsed = Connections.safeParse(input);
  if (!parsed.success)
    return { error: "Not saved: choose an integration for each tool." };
  const ours = new Set((await listIntegrations(scope)).map((i) => i.id));
  if (
    Object.values(parsed.data).some(
      (integration) => integration && !ours.has(integration),
    )
  )
    return { error: "Not saved: that integration doesn't exist." };
  return saveDraft(
    scope,
    id,
    (draft) => ({
      tools: draft.tools.map((tool) =>
        tool.id in parsed.data
          ? { ...tool, integration_id: parsed.data[tool.id] }
          : tool,
      ),
    }),
    "agent.tools_connected",
  );
}
