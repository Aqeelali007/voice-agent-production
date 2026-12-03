import { CheckIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";

import {
  CREATION_STEPS,
  SETUP_STEPS,
  type SetupStepId,
} from "@/lib/setup-progress";
import { cn } from "@/lib/utils";

/**
 * The setup steps as a row under the page header: a tick (and "done" for screen readers) on finished
 * steps, the current one marked with aria-current. Without an agent yet, they're the steps of making one,
 * and aren't links.
 */
export function SetupProgress({
  agentId,
  current,
  done,
}: {
  agentId?: string;
  current: SetupStepId;
  done?: Partial<Record<SetupStepId, boolean>>;
}) {
  const steps: readonly { id: SetupStepId; label: string; path?: string }[] =
    agentId ? SETUP_STEPS : CREATION_STEPS;
  return (
    <nav
      aria-label="Setup steps"
      className="relative shrink-0 overflow-x-auto border-b px-4 py-1.5 md:px-6"
    >
      <ol className="flex items-center gap-0.5 text-sm whitespace-nowrap">
        {steps.map((step, i) => {
          const isDone = done?.[step.id] ?? false;
          const here = step.id === current;
          const body = (
            <>
              {isDone ? (
                <CheckIcon aria-hidden className="size-4 text-primary" />
              ) : (
                <span
                  aria-hidden
                  className="grid size-4 place-items-center rounded-full border text-[0.625rem] leading-none"
                >
                  {i + 1}
                </span>
              )}
              {step.label}
              <span className="sr-only">{isDone ? ", done" : ", to do"}</span>
            </>
          );
          const classes = cn(
            "inline-flex items-center gap-1.5 rounded-md px-2 py-1",
            here ? "bg-muted font-medium" : "text-muted-foreground",
          );
          return (
            <li key={step.id} className="flex items-center gap-0.5">
              {i > 0 && (
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 text-muted-foreground"
                />
              )}
              {agentId ? (
                <Link
                  href={`/agents/${agentId}/${step.path}`}
                  aria-current={here ? "step" : undefined}
                  className={cn(
                    classes,
                    "hover:bg-muted hover:text-foreground",
                  )}
                >
                  {body}
                </Link>
              ) : (
                <span
                  aria-current={here ? "step" : undefined}
                  className={classes}
                >
                  {body}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
