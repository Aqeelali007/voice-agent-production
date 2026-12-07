"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState, useTransition } from "react";

import { saveOutcomeFieldsAction } from "@/app/(app)/agents/[id]/(employee)/outcomes/actions";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { uniqueKey } from "@/lib/flow/fields";
import {
  LONGEST_OUTCOME_DESCRIPTION,
  MOST_OUTCOME_FIELDS,
  OUTCOME_TYPES,
  type OutcomeField,
} from "@/lib/outcome-fields";

/** Edit what a call records at the end. Changes go to the draft when saved. Members see it read-only. */
export function OutcomeFieldsForm({
  agentId,
  initial,
  editable,
}: {
  agentId: string;
  initial: OutcomeField[];
  editable: boolean;
}) {
  const [rows, setRows] = useState(initial);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean }>();
  const [saving, startSaving] = useTransition();

  const change = (next: OutcomeField[]) => {
    setRows(next);
    setDirty(true);
    setMessage(undefined);
  };
  const patch = (i: number, p: Partial<OutcomeField>) =>
    change(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));

  function save() {
    startSaving(async () => {
      const result = await saveOutcomeFieldsAction(agentId, rows);
      if (result.error) return setMessage({ text: result.error, bad: true });
      setDirty(false);
      setMessage({
        text: "Saved to the draft. Approve it to use it on calls.",
      });
    });
  }

  return (
    <fieldset disabled={!editable} className="flex flex-col gap-3 p-4">
      {rows.length === 0 && (
        <p className="text-muted-foreground">Nothing recorded.</p>
      )}
      {rows.map((r, i) => {
        const id = `outcome-${i}`;
        return (
          <div
            key={i}
            className="flex min-w-0 flex-col gap-2 rounded-md border p-2"
          >
            <FormField
              id={`${id}-name`}
              label="Name"
              description={`Saved as ${r.name}`}
            >
              {(c) => (
                <Input
                  {...c}
                  value={typed[i] ?? r.name}
                  onChange={(e) => setTyped({ ...typed, [i]: e.target.value })}
                  onBlur={() => {
                    if (typed[i] === undefined) return;
                    patch(i, {
                      name: uniqueKey(
                        typed[i],
                        rows.filter((_, j) => j !== i).map((x) => x.name),
                      ),
                    });
                    setTyped((t) =>
                      Object.fromEntries(
                        Object.entries(t).filter(([k]) => +k !== i),
                      ),
                    );
                  }}
                />
              )}
            </FormField>
            <FormField
              id={`${id}-description`}
              label="What it is"
              error={r.description.trim() ? undefined : "Describe this field."}
            >
              {(c) => (
                <Input
                  {...c}
                  maxLength={LONGEST_OUTCOME_DESCRIPTION}
                  value={r.description}
                  onChange={(e) => patch(i, { description: e.target.value })}
                />
              )}
            </FormField>
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-32 flex-1">
                <FormField id={`${id}-type`} label="Type">
                  {(c) => (
                    <OptionsSelect
                      {...c}
                      options={OUTCOME_TYPES}
                      value={r.type}
                      onChange={(type) => patch(i, { type })}
                    />
                  )}
                </FormField>
              </div>
              <label className="flex items-center gap-2 py-2">
                <Checkbox
                  checked={r.required}
                  onCheckedChange={(v) => patch(i, { required: v === true })}
                />
                Always filled in
              </label>
              {editable && (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${r.name}`}
                  onClick={() => change(rows.filter((_, j) => j !== i))}
                >
                  <Trash2Icon aria-hidden />
                  Remove
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {editable ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={rows.length >= MOST_OUTCOME_FIELDS}
            onClick={() =>
              change([
                ...rows,
                {
                  name: uniqueKey(
                    "field",
                    rows.map((r) => r.name),
                  ),
                  description: "",
                  type: "string",
                  required: false,
                },
              ])
            }
          >
            <PlusIcon aria-hidden />
            Add field
          </Button>
          <Button size="sm" onClick={save} disabled={!dirty || saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
          <p
            role="status"
            className={`min-w-0 text-sm ${message?.bad ? "text-destructive" : "text-muted-foreground"}`}
          >
            {message?.text ??
              (dirty
                ? "Unsaved changes"
                : "Changes go to the draft; approve to use them on calls.")}
          </p>
        </div>
      ) : (
        <p className="text-muted-foreground">
          Only the workspace&apos;s owners and admins can change this.
        </p>
      )}
    </fieldset>
  );
}
