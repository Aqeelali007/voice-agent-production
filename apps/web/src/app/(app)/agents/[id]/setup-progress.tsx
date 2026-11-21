import { Suspense } from "react";

import { SetupProgress } from "@/components/setup-progress";
import { type SetupStepId, setupDone } from "@/lib/setup-progress";
import { getAgent } from "@/server/agents/agents";
import { reviewDraft } from "@/server/agents/approval";
import { getBuilder } from "@/server/builder/builder";
import { blockers } from "@/server/builder/requirements";
import { requireOrg } from "@/server/tenancy";

type Props = { agentId: string; current: SetupStepId };

/** The setup steps for one agent; streamed in, so the page doesn't wait for it. */
export function AgentSetupProgress(props: Props) {
  return (
    <Suspense
      fallback={
        <div aria-hidden className="h-[calc(2.5rem+1px)] shrink-0 border-b" />
      }
    >
      <Progress {...props} />
    </Suspense>
  );
}

/** From the builder conversation and the draft's approval problems (reads shared with the page via cache()). */
async function Progress({ agentId, current }: Props) {
  const scope = await requireOrg();
  const [found, builder] = await Promise.all([
    getAgent(scope, agentId),
    getBuilder(scope, agentId),
  ]);
  if (!found) return null;
  const reviewed = await reviewDraft(scope, found);
  const done = setupDone({
    described: Boolean(builder),
    blockers: builder ? blockers(builder.session.requirements).length : null,
    designed: Boolean(reviewed),
    problemParts: reviewed?.problems.map((p) => p.part) ?? [],
    approved: reviewed?.version.state === "approved",
  });
  return <SetupProgress agentId={agentId} current={current} done={done} />;
}
