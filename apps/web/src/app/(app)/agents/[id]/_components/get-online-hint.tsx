import { CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { getAgent } from "@/server/agents/agents";
import { type ApprovalPart, live, reviewDraft } from "@/server/agents/approval";
import { requireOrg } from "@/server/tenancy";

type Part = Exclude<ApprovalPart, "design" | "runtime">;
type Props = { agentId: string; part: Part };

/** How each part is fixed on the page that holds it. */
const HOW: Record<Part, string> = {
  flow: "Open the steps below and fill in what's missing.",
  voice: "Choose a voice and settings below, then save.",
  knowledge:
    "Fix or replace the document on the Knowledge page so it can be attached.",
  tools:
    "Connect each action below to an integration, and save a key or token on any integration that needs one.",
};

/** What on this page still keeps the agent from going online, with the way back to its checklist; streamed in. */
export function GetOnlineHint(props: Props) {
  return (
    <Suspense fallback={null}>
      <GetOnlineHintContent {...props} />
    </Suspense>
  );
}

/** Nothing when this part has no problems or the agent is live (reads shared with the page via cache()). */
export async function GetOnlineHintContent({ agentId, part }: Props) {
  const scope = await requireOrg();
  const found = await getAgent(scope, agentId);
  if (!found || live(found.agent.status)) return null;
  const reviewed = await reviewDraft(scope, found);
  const problems = reviewed?.problems.filter((p) => p.part === part) ?? [];
  if (problems.length === 0) return null;

  return (
    <section
      aria-labelledby="get-online-hint"
      className="flex min-w-0 items-start gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3"
    >
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 gap-1">
        <h2 id="get-online-hint" className="font-medium">
          To put this agent online:
        </h2>
        <ul className="list-disc pl-5 wrap-break-word">
          {problems.map((p, i) => (
            <li key={i}>{p.text}</li>
          ))}
        </ul>
        <p className="text-muted-foreground">{HOW[part]}</p>
        <Link
          href={`/agents/${agentId}`}
          className="w-fit underline underline-offset-2"
        >
          Back to the checklist
        </Link>
      </div>
    </section>
  );
}
