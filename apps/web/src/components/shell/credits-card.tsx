import { PlusIcon } from "lucide-react";
import { Suspense, use } from "react";

import { ButtonLink } from "@/components/button-link";
import type { ShellData } from "@/components/shell/load-shell";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCredits, formatPaise } from "@/lib/credits";
import { cn } from "@/lib/utils";

/** The workspace's credit balance as a compact row pinned to the bottom of the sidebar. */
export function CreditsCard({ shell }: { shell: Promise<ShellData | null> }) {
  return (
    <section
      aria-label="Credits"
      className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-2 shadow-xs group-data-[collapsible=icon]:hidden"
    >
      <div className="grid min-w-0 flex-1 gap-0.5">
        <Suspense fallback={<Skeleton className="h-8 w-full" />}>
          <Balance shell={shell} />
        </Suspense>
      </div>
      <ButtonLink
        href="/billing/add"
        size="icon-sm"
        variant="outline"
        aria-label="Add credits"
        title="Add credits"
      >
        <PlusIcon aria-hidden />
      </ButtonLink>
    </section>
  );
}

function Balance({ shell }: { shell: Promise<ShellData | null> }) {
  const paise = use(shell)?.creditPaise;
  if (paise === undefined)
    return <p className="text-[0.8125rem] text-muted-foreground">Credits</p>;
  return (
    <>
      <p className="flex items-center gap-1.5 text-[0.8125rem] leading-tight">
        <span
          className={cn("font-semibold tabular-nums", !paise && "text-warning")}
        >
          {formatCredits(paise)}
        </span>
        <span className="text-muted-foreground">credits</span>
      </p>
      <p className="truncate text-[0.6875rem] text-muted-foreground">
        {formatPaise(paise)} prepaid
      </p>
    </>
  );
}
