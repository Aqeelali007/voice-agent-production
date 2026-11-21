"use client";

import type { Field, WorkflowNode } from "@voice/agent-config";
import { PlusIcon, Trash2Icon } from "lucide-react";

import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const FIELD_TYPES: Record<Field["type"], string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  time: "Time",
  phone: "Phone",
  email: "Email",
};

/** The details a collection step asks the caller for. */
export function CollectedFields({
  step,
  onChange,
}: {
  step: WorkflowNode;
  onChange: (fields: Field[]) => void;
}) {
  const fields = step.fields ?? [];
  const update = (i: number, patch: Partial<Field>) =>
    onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 font-medium">What it asks the caller for</legend>
      {fields.map((f, i) => {
        const id = `${step.id}-field-${i}`;
        return (
          <div key={i} className="flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex gap-2">
              <label htmlFor={`${id}-name`} className="sr-only">
                Field name
              </label>
              <Input
                id={`${id}-name`}
                value={f.name}
                placeholder="field_name"
                onChange={(e) => update(i, { name: e.target.value })}
                className="font-mono"
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${f.name || "field"}`}
                onClick={() => onChange(fields.filter((_, j) => j !== i))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </div>
            <label htmlFor={`${id}-description`} className="sr-only">
              What it is
            </label>
            <Input
              id={`${id}-description`}
              value={f.description}
              placeholder="What it is, e.g. Delivery address"
              onChange={(e) => update(i, { description: e.target.value })}
            />
            <div className="flex items-center gap-3">
              <label htmlFor={`${id}-type`} className="sr-only">
                Type
              </label>
              <OptionsSelect
                id={`${id}-type`}
                options={FIELD_TYPES}
                value={f.type}
                onChange={(type) => update(i, { type })}
              />
              <label className="flex shrink-0 items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={f.required}
                  onChange={(e) => update(i, { required: e.target.checked })}
                />
                Required
              </label>
            </div>
          </div>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() =>
          onChange([
            ...fields,
            {
              name: `field_${fields.length + 1}`,
              description: "",
              type: "text",
              required: true,
            },
          ])
        }
      >
        <PlusIcon aria-hidden />
        Add field
      </Button>
    </fieldset>
  );
}
