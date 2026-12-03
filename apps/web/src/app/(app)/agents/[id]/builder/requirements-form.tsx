"use client";

import { AGENT_TYPES, LANGUAGES } from "@voice/agent-config";
import { useState, useTransition } from "react";

import { saveRequirementsAction } from "@/app/(app)/agents/[id]/builder/actions";
import {
  hoursLine,
  LIST_FIELDS,
  OTHER_FIELDS,
  TEXT_FIELDS,
} from "@/app/(app)/agents/[id]/builder/requirement-fields";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { agentTypeLabel, LANGUAGE_NAMES } from "@/lib/format";
import type { Requirements } from "@/server/builder/schemas";

/** Correcting what the builder knows by hand; lists are one item per line. */
export function RequirementsForm({
  agentId,
  requirements: r,
}: {
  agentId: string;
  requirements: Requirements;
}) {
  const [saving, startSaving] = useTransition();
  const [result, setResult] = useState<{ error?: string; saved?: boolean }>({});

  return (
    <form
      className="flex min-w-0 w-full flex-col gap-3"
      // Not a form action: React resets those after every submit, which would lose edits on an error.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startSaving(async () =>
          setResult(await saveRequirementsAction(agentId, data)),
        );
      }}
    >
      {Object.entries(TEXT_FIELDS).map(([key, label]) => (
        <FormField key={key} id={`req-${key}`} label={label}>
          {(c) => (
            <Input
              {...c}
              name={key}
              defaultValue={
                (r[key as keyof typeof TEXT_FIELDS] ?? "") as string
              }
            />
          )}
        </FormField>
      ))}
      <FormField id="req-agent_type" label={OTHER_FIELDS.agent_type}>
        {(c) => (
          <NativeSelect
            {...c}
            name="agent_type"
            className="w-full"
            defaultValue={r.agent_type ?? ""}
          >
            <NativeSelectOption value="">Not set</NativeSelectOption>
            {AGENT_TYPES.map((t) => (
              <NativeSelectOption key={t} value={t}>
                {agentTypeLabel(t)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField
        id="req-primary_language"
        label={OTHER_FIELDS.primary_language}
      >
        {(c) => (
          <NativeSelect
            {...c}
            name="primary_language"
            className="w-full"
            defaultValue={r.primary_language ?? ""}
          >
            <NativeSelectOption value="">Not set</NativeSelectOption>
            {LANGUAGES.map((l) => (
              <NativeSelectOption key={l} value={l}>
                {LANGUAGE_NAMES[l]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <fieldset className="grid min-w-0 gap-1">
        <legend className="mb-1 wrap-break-word font-medium">
          {OTHER_FIELDS.other_languages}
        </legend>
        {LANGUAGES.map((l) => (
          <label
            key={l}
            className="flex min-w-0 items-center gap-2 wrap-break-word"
          >
            <input
              type="checkbox"
              name="other_languages"
              value={l}
              className="accent-primary"
              defaultChecked={r.other_languages.includes(l)}
            />
            {LANGUAGE_NAMES[l]}
          </label>
        ))}
        <label className="mt-1 flex min-w-0 items-center gap-2 wrap-break-word">
          <input
            type="checkbox"
            name="language_switching"
            className="accent-primary"
            defaultChecked={r.language_switching ?? false}
          />
          {OTHER_FIELDS.language_switching}
        </label>
      </fieldset>
      <FormField
        id="req-opening_hours"
        label={OTHER_FIELDS.opening_hours}
        description="One line each, like: Mon–Sat 09:00–18:00"
      >
        {(c) => (
          <Textarea
            {...c}
            name="opening_hours"
            rows={2}
            defaultValue={r.opening_hours.map(hoursLine).join("\n")}
          />
        )}
      </FormField>
      <FormField
        id="req-max_call_minutes"
        label={OTHER_FIELDS.max_call_minutes}
      >
        {(c) => (
          <Input
            {...c}
            name="max_call_minutes"
            type="number"
            min={1}
            max={60}
            defaultValue={r.max_call_minutes ?? ""}
          />
        )}
      </FormField>
      {Object.entries(LIST_FIELDS).map(([key, label]) => (
        <FormField
          key={key}
          id={`req-${key}`}
          label={label}
          description="One per line."
        >
          {(c) => (
            <Textarea
              {...c}
              name={key}
              rows={2}
              defaultValue={r[key as keyof typeof LIST_FIELDS].join("\n")}
            />
          )}
        </FormField>
      ))}
      {r.workflows.length > 0 && (
        <p className="min-w-0 wrap-break-word text-muted-foreground">
          The call types it knows about change through the conversation.
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        className="w-full sm:w-fit"
        disabled={saving}
      >
        {saving ? "Saving…" : "Save changes"}
      </Button>
      <p
        role="status"
        className={
          result.error
            ? "min-w-0 wrap-break-word text-destructive"
            : "min-w-0 wrap-break-word text-muted-foreground"
        }
      >
        {result.error ?? (result.saved && !saving ? "Saved." : "")}
      </p>
    </form>
  );
}
