"use client";

import Link from "next/link";
import { startTransition, useActionState } from "react";

import {
  approveRecommendationAction,
  rejectRecommendationAction,
  snoozeRecommendationAction,
} from "@/app/(app)/improvements/actions";
import { ConfirmButton } from "@/components/confirm-button";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

/** A required field inside a closed <details> can't show its error: open it when the form finds it invalid. */
export const openDetails = (e: React.SyntheticEvent<HTMLElement>) =>
  e.currentTarget.closest("details")?.setAttribute("open", "");

/**
 * Approve (with the change editable first), reject or snooze one open recommendation. The buttons repeat on
 * every card, so each is described by its card's title (`titleId`).
 */
export function RecommendationActions({
  id,
  titleId,
  agentId,
  text,
  textLabel,
  approvable,
}: {
  id: string;
  titleId: string;
  agentId: string;
  text: string;
  textLabel: string;
  approvable: boolean;
}) {
  const [approved, approve, approving] = useActionState(
    approveRecommendationAction.bind(null, id),
    {},
  );
  const [snoozed, snooze, snoozing] = useActionState(
    snoozeRecommendationAction.bind(null, id),
    {},
  );
  const error = approved.error ?? snoozed.error;
  const busy = approving || snoozing;

  return (
    <div className="flex flex-col gap-3">
      {approvable && (
        <form
          // Not action={approve}: React resets a form after its action, which would drop an edit on an error.
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            startTransition(() => approve(form));
          }}
          className="flex flex-col gap-3"
        >
          <details className="group">
            <summary className="w-fit cursor-pointer font-medium">
              Edit before approving
            </summary>
            <div className="pt-3">
              <FormField id={`${id}-text`} label={textLabel}>
                {(control) => (
                  <Textarea
                    {...control}
                    name="text"
                    defaultValue={text}
                    rows={4}
                    maxLength={2000}
                    required
                    onInvalid={openDetails}
                  />
                )}
              </FormField>
            </div>
          </details>
          <p className="text-muted-foreground">
            Approving adds the change to a new draft version. Scenario tests
            aren&apos;t run automatically: run them on the Review page before
            approving that version.
          </p>
          <Button
            type="submit"
            className="w-fit"
            disabled={busy}
            aria-describedby={titleId}
          >
            {approving ? "Approving…" : "Approve"}
          </Button>
        </form>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <form action={snooze} className="flex flex-wrap items-end gap-2">
          <div className="w-40">
            <FormField id={`${id}-until`} label="Snooze until">
              {(control) => (
                <Input {...control} type="date" name="until" required />
              )}
            </FormField>
          </div>
          <Button
            type="submit"
            variant="outline"
            disabled={busy}
            aria-describedby={titleId}
          >
            {snoozing ? "Snoozing…" : "Snooze"}
          </Button>
        </form>
      </div>
      <ConfirmButton
        label="Reject"
        warning="Reject this recommendation? The same issue won't be proposed again for this agent."
        confirmLabel="Reject"
        pendingLabel="Rejecting…"
        action={rejectRecommendationAction.bind(null, id)}
        describedBy={titleId}
        disabled={busy}
      />
      <p role="status" className={error ? "text-destructive" : ""}>
        {error ??
          (approved.done && (
            <>
              {approved.done} Scenario tests aren&apos;t run automatically: run
              them and approve it on the{" "}
              <Link
                href={`/agents/${agentId}/review`}
                className="underline underline-offset-4"
              >
                Review page
              </Link>{" "}
              to make it live.
            </>
          ))}
      </p>
    </div>
  );
}
