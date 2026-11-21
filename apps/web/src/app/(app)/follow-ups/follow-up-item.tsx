"use client";

import Link from "next/link";
import { useActionState } from "react";

import {
  assignCommitmentAction,
  updateCommitmentAction,
} from "@/app/(app)/improvements/actions";
import { openDetails } from "@/app/(app)/improvements/recommendation-actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/format";
import { COMMITMENT_STATUS, COMMITMENT_TYPES } from "@/lib/improvements";
import type { CommitmentRow } from "@/server/improvements/commitments";

/** One promise an agent made: what, by when, its status, who sees to it, and the buttons a person uses. */
export function FollowUpItem({
  row: { commitment: c, agent, callStartedAt, responsible },
  members,
  showCall = false,
}: {
  row: CommitmentRow;
  members: { id: string; name: string }[];
  showCall?: boolean;
}) {
  const update = updateCommitmentAction.bind(null, c.id);
  const [updated, setStatus, updating] = useActionState(update, {});
  const [assigned, assign, assigning] = useActionState(
    assignCommitmentAction.bind(null, c.id),
    {},
  );
  const error = updated.error ?? assigned.error;
  const titleId = `${c.id}-title`; // the buttons repeat on every follow-up: each is described by its own

  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{COMMITMENT_TYPES[c.type]}</span>
        <span
          className={`ml-auto text-xs ${c.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {COMMITMENT_STATUS[c.status]}
        </span>
      </div>
      <p id={titleId} className="wrap-break-word">
        {c.description}
        {c.due && ` By: ${c.due}.`}
      </p>
      <p className="text-xs text-muted-foreground">
        {showCall && (
          <>
            <Link
              href={`/calls/${c.callId}`}
              className="underline underline-offset-4"
            >
              {agent} · {formatDateTime(callStartedAt)}
            </Link>{" "}
            ·{" "}
          </>
        )}
        {responsible ? `${responsible} sees to it` : "Nobody assigned"}
      </p>
      {c.status === "failed" && (
        <p className="wrap-break-word">
          Failed: {c.failureReason}
          {c.retryEligible ? " Worth trying again." : ""}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {c.status !== "done" && (
          <form action={setStatus}>
            <input type="hidden" name="status" value="done" />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={updating}
              aria-describedby={titleId}
            >
              Mark done
            </Button>
          </form>
        )}
        {c.status !== "open" && (
          <form action={setStatus}>
            <input type="hidden" name="status" value="open" />
            <Button
              type="submit"
              variant="ghost"
              size="sm"
              disabled={updating}
              aria-describedby={titleId}
            >
              Mark to do
            </Button>
          </form>
        )}
      </div>
      {c.status !== "failed" && (
        <details className="group">
          <summary className="w-fit cursor-pointer text-sm font-medium">
            Mark failed
          </summary>
          <form action={setStatus} className="flex flex-col gap-3 pt-3">
            <input type="hidden" name="status" value="failed" />
            <FormField id={`${c.id}-reason`} label="Why it failed">
              {(control) => (
                <Textarea
                  {...control}
                  name="failure_reason"
                  rows={2}
                  maxLength={500}
                  required
                  onInvalid={openDetails}
                />
              )}
            </FormField>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="retry_eligible"
                className="accent-primary"
              />
              Worth trying again
            </label>
            <Button
              type="submit"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={updating}
              aria-describedby={titleId}
            >
              Mark failed
            </Button>
          </form>
        </details>
      )}
      <form action={assign} className="flex flex-wrap items-end gap-2">
        <div className="w-full sm:w-56">
          <FormField id={`${c.id}-user`} label="Who sees to it">
            {(control) => (
              <NativeSelect
                {...control}
                name="user"
                defaultValue={c.responsibleUserId ?? ""}
                className="w-full"
              >
                <NativeSelectOption value="">Nobody</NativeSelectOption>
                {members.map((m) => (
                  <NativeSelectOption key={m.id} value={m.id}>
                    {m.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={assigning}
          aria-describedby={titleId}
        >
          Save
        </Button>
      </form>
      <p role="status" className={error ? "text-destructive" : ""}>
        {error ?? ""}
      </p>
    </li>
  );
}
