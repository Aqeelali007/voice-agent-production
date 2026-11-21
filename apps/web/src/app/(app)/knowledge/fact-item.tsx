import {
  confirmFactAction,
  rejectFactAction,
} from "@/app/(app)/knowledge/actions";
import { Button } from "@/components/ui/button";
import type { FactRow } from "@/server/knowledge/facts";

const STATUS = {
  found: "Not checked",
  confirmed: "Confirmed",
  rejected: "Rejected",
};

/** One fact with its source quote, and the buttons to confirm or reject it. */
export function FactItem({
  fact,
  showDocument = false,
  confirmLabel = "Confirm",
}: {
  fact: FactRow;
  showDocument?: boolean;
  confirmLabel?: string;
}) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-xs text-muted-foreground uppercase">
          {fact.kind}
        </span>
        <span className="font-medium">{fact.subject}:</span>
        <span>{fact.value}</span>
        <span className="ml-auto text-xs text-muted-foreground">
          {STATUS[fact.status]}
        </span>
      </div>
      <blockquote className="border-l-2 pl-3 text-muted-foreground">
        “{fact.quote}”{showDocument && ` — ${fact.documentName}`}
        {fact.page ? ` (page ${fact.page})` : ""}
      </blockquote>
      <div className="flex gap-2">
        {fact.status !== "confirmed" && (
          <form action={confirmFactAction.bind(null, fact.id)}>
            <Button
              type="submit"
              variant="outline"
              size="sm"
              aria-label={`${confirmLabel}: ${fact.subject}, ${fact.value}`}
            >
              {confirmLabel}
            </Button>
          </form>
        )}
        {fact.status !== "rejected" && (
          <form action={rejectFactAction.bind(null, fact.id)}>
            <Button
              type="submit"
              variant="ghost"
              size="sm"
              aria-label={`Reject: ${fact.subject}, ${fact.value}`}
            >
              Reject
            </Button>
          </form>
        )}
      </div>
    </li>
  );
}
