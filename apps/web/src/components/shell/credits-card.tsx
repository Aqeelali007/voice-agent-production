import { PlusIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";
import { SampleBadge } from "@/components/sample-badge";
import {
  creditSummary,
  SAMPLE_AGENT,
  SAMPLE_CALLS,
  SAMPLE_CREDITS,
  talkTimeLeft,
} from "@/lib/sample";
import { cn } from "@/lib/utils";

/** "about 3 min of talk", or "under a minute of talk". */
export function talkTimeLabel(minutes: number) {
  return minutes < 1
    ? "under a minute of talk"
    : `about ${Math.floor(minutes)} min of talk`;
}

/** The credit balance, pinned to the bottom of the sidebar. Sample data until billing exists. */
export function CreditsCard() {
  const { balance, low } = creditSummary(SAMPLE_CALLS, SAMPLE_CREDITS);
  return (
    <section
      aria-label="Credits"
      className="grid gap-1 rounded-xl border bg-card p-3 shadow-xs group-data-[collapsible=icon]:hidden"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">Credits</h2>
        <SampleBadge />
      </div>
      <p
        className={cn(
          "text-2xl leading-tight font-semibold tabular-nums",
          low && "text-warning",
        )}
      >
        {balance}
        {low && <span className="sr-only"> (low balance)</span>}
      </p>
      <p className="text-xs text-muted-foreground">
        {talkTimeLabel(talkTimeLeft(balance, SAMPLE_AGENT.tier))}
      </p>
      <ButtonLink href="/billing/add" size="sm" className="mt-1.5 w-full">
        <PlusIcon aria-hidden />
        Add credits
      </ButtonLink>
    </section>
  );
}
