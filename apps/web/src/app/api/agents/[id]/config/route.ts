import { AgentConfig } from "@voice/agent-config";

import { getAgent } from "@/server/agents";

/** The config the voice service runs for this agent, checked against the contract on the way out. */
export async function GET(
  _request: Request,
  ctx: RouteContext<"/api/agents/[id]/config">,
) {
  const { id } = await ctx.params;
  const agent = await getAgent(id);
  if (!agent) {
    return Response.json({ error: `No agent with id ${id}` }, { status: 404 });
  }

  const config = AgentConfig.safeParse(agent.config);
  if (!config.success) {
    return Response.json(
      { error: "The stored config is invalid", issues: config.error.issues },
      { status: 500 },
    );
  }
  return Response.json(config.data);
}
