"use client";

import { useActionState, useState } from "react";

import { assignPhoneNumberAction } from "@/app/(app)/agents/[id]/(employee)/calls/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export type NumberChoice = {
  id: string;
  number: string;
  agent: string | null; // the agent on it, when it isn't this one
  provider?: "vobiz" | "voicelink"; // labelled when it isn't Vobiz
};

/**
 * Picks which of the workspace's numbers this agent answers ("No number" takes it off); a number another agent
 * answers can't be picked.
 */
export function PhoneNumberForm({
  agentId,
  assigned,
  numbers,
  problem,
  transfers,
}: {
  agentId: string;
  assigned: string | null;
  numbers: NumberChoice[];
  problem?: string; // why this person can't change it
  transfers?: string; // who the version in use hands calls to
}) {
  const [choice, setChoice] = useState(assigned ?? "");
  const [state, save, pending] = useActionState(
    (_: { error?: string; saved?: boolean }, numberId: string) =>
      assignPhoneNumberAction(agentId, numberId),
    {},
  );
  return (
    <form action={() => save(choice)} className="grid gap-3">
      {problem && (
        <p role="note" className="text-muted-foreground">
          {problem}
        </p>
      )}
      <FormField
        id="agent-number"
        label="Answers calls to"
        description={transfers}
        error={state.error}
      >
        {(control) => (
          <NativeSelect
            {...control}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            disabled={Boolean(problem)}
            className="w-full"
          >
            <NativeSelectOption value="">No number</NativeSelectOption>
            {numbers.map((n) => (
              <NativeSelectOption
                key={n.id}
                value={n.id}
                disabled={n.agent !== null}
              >
                {`${n.number}${n.provider === "voicelink" ? " [VoiceLink]" : ""}${n.agent ? ` (answered by ${n.agent})` : ""}`}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          className="w-fit"
          disabled={Boolean(problem) || pending || choice === (assigned ?? "")}
        >
          {pending ? "Saving…" : "Save"}
        </Button>
        <p role="status">{state.saved && !pending ? "Saved." : ""}</p>
      </div>
    </form>
  );
}
