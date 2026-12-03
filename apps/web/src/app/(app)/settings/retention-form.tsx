"use client";

import { startTransition, useActionState } from "react";

import { saveRetentionAction } from "@/app/(app)/settings/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

const CHOICES = {
  "30": "30 days",
  "90": "90 days",
  "365": "1 year",
  "": "Until deleted",
};

/** How long the workspace keeps call records; saving a shorter time deletes older ones. */
export function RetentionForm({ days }: { days: number | null }) {
  const [state, save, pending] = useActionState(saveRetentionAction, {});
  return (
    <form
      // Not action={save}: React resets a form after its action, which would show the old choice again.
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        startTransition(() => save(form));
      }}
      className="flex flex-col gap-3"
    >
      <div className="w-full max-w-sm">
        <FormField
          id="days"
          label="Keep call records for"
          description="Saving a shorter time deletes older calls right away."
        >
          {(control) => (
            <NativeSelect
              {...control}
              name="days"
              defaultValue={days === null ? "" : String(days)}
              className="w-full"
            >
              {Object.entries(CHOICES).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="w-fit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
        <p role="status" className={state.error ? "text-destructive" : ""}>
          {state.error ?? (state.saved && !pending ? "Saved." : "")}
        </p>
      </div>
    </form>
  );
}
