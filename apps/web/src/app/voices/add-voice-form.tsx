"use client";

import { useActionState } from "react";

import { addVoice, type AddVoiceState } from "@/app/voices/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const START: AddVoiceState = { attempt: 0, values: { voiceId: "", name: "" } };

/** Paste a Cartesia voice ID. After a submit the inputs restart from the state: cleared, or kept on an error. */
export function AddVoiceForm() {
  const [state, formAction, pending] = useActionState(addVoice, START);

  return (
    <form
      action={formAction}
      className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-start"
    >
      <FormField id="voice-id" label="Voice ID" error={state.errors?.voiceId}>
        {(control) => (
          <Input
            {...control}
            key={state.attempt}
            name="voiceId"
            defaultValue={state.values.voiceId}
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        )}
      </FormField>
      <FormField id="voice-name" label="Name" error={state.errors?.name}>
        {(control) => (
          <Input
            {...control}
            key={state.attempt}
            name="name"
            defaultValue={state.values.name}
            autoComplete="off"
            placeholder="My voice"
          />
        )}
      </FormField>
      <div className="grid gap-2 sm:pt-6">
        <Button type="submit" disabled={pending}>
          Add voice
        </Button>
      </div>
      <p role="status" className="text-muted-foreground sm:col-span-3">
        {state.added ? `Added ${state.added}.` : ""}
      </p>
    </form>
  );
}
