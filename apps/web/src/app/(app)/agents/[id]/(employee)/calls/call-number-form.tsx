"use client";

import { useActionState, useState } from "react";

import { placeCallAction } from "@/app/(app)/agents/[id]/(employee)/calls/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Has the agent call a number from its own number. `problem` (why it can't now) disables it; the caller confirms
 * they have the person's consent first.
 */
export function CallNumberForm({
  agentId,
  from,
  problem,
}: {
  agentId: string;
  from: string | null;
  problem?: string;
}) {
  const [to, setTo] = useState("");
  const [consent, setConsent] = useState(false);
  const [state, place, pending] = useActionState(
    (
      _: { error?: string; placed?: boolean },
      input: { to: string; consent: boolean },
    ) => placeCallAction(agentId, input),
    {},
  );
  const disabled = Boolean(problem);
  return (
    <form action={() => place({ to, consent })} className="grid gap-3">
      {problem && (
        <p role="note" className="text-muted-foreground">
          {problem}
        </p>
      )}
      <FormField
        id="call-to"
        label="Number to call"
        description={from ? `The call comes from ${from}.` : undefined}
        error={state.error}
      >
        {(control) => (
          <Input
            {...control}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="+91 98480 12345"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            disabled={disabled}
            required
          />
        )}
      </FormField>
      <div className="flex items-start gap-2">
        <Checkbox
          id="call-consent"
          checked={consent}
          onCheckedChange={(checked) => setConsent(checked === true)}
          disabled={disabled}
        />
        <Label htmlFor="call-consent" className="leading-snug">
          I have this person&apos;s consent to be called
        </Label>
      </div>
      <p className="text-xs text-muted-foreground">
        You&apos;re responsible for following calling rules. In India, calls to
        consumers must come from the account&apos;s 140-series numbers and
        respect the Do Not Disturb registry.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          className="w-fit"
          disabled={disabled || pending || !consent || !to.trim()}
        >
          {pending ? "Calling…" : "Call"}
        </Button>
        <p role="status">
          {state.placed && !pending
            ? "Calling. The agent talks once they pick up; the call shows in the log below."
            : ""}
        </p>
      </div>
    </form>
  );
}
