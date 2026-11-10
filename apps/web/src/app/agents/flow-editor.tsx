"use client";

import type { FlowStep } from "@voice/agent-config";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";

import { type FlowRow, newFlowRow } from "@/app/agents/draft";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { FieldErrors } from "@/server/agents";

export function FlowEditor({
  rows,
  errors,
  onChange,
}: {
  rows: FlowRow[];
  errors: FieldErrors;
  onChange: (rows: FlowRow[]) => void;
}) {
  const edit = (index: number, patch: Partial<FlowStep>) =>
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const move = (index: number, by: -1 | 1) => {
    const next = [...rows];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onChange(next);
  };

  return (
    <div className="grid gap-3">
      {rows.length === 0 && (
        <p className="text-muted-foreground">
          No steps yet. Add what the agent should find out, in order.
        </p>
      )}
      <ol className="grid gap-3">
        {rows.map((row, i) => {
          const step = `Step ${i + 1}`;
          return (
            <li
              key={row.key}
              className="grid gap-3 rounded-xl border bg-card p-3"
            >
              <div className="flex items-center gap-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {step}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto"
                  aria-label={`Move ${step.toLowerCase()} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUpIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Move ${step.toLowerCase()} down`}
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${step.toLowerCase()}`}
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                >
                  <Trash2Icon />
                </Button>
              </div>
              <FormField
                id={`flow-${row.key}-name`}
                label={<StepLabel step={step} text="Name" />}
                error={errors[`flow.${i}.name`]}
              >
                {(control) => (
                  <Input
                    {...control}
                    value={row.name}
                    placeholder="party"
                    onChange={(e) => edit(i, { name: e.target.value })}
                  />
                )}
              </FormField>
              <FormField
                id={`flow-${row.key}-instruction`}
                label={<StepLabel step={step} text="Instruction" />}
                error={errors[`flow.${i}.instruction`]}
              >
                {(control) => (
                  <Textarea
                    {...control}
                    rows={2}
                    value={row.instruction}
                    placeholder="Ask how many people are coming."
                    onChange={(e) => edit(i, { instruction: e.target.value })}
                  />
                )}
              </FormField>
            </li>
          );
        })}
      </ol>
      <Button
        type="button"
        variant="outline"
        className="w-fit"
        onClick={() => onChange([...rows, newFlowRow()])}
      >
        <PlusIcon aria-hidden />
        Add step
      </Button>
    </div>
  );
}

/** "Name" on screen, "Step 2 name" for screen readers. */
function StepLabel({ step, text }: { step: string; text: string }) {
  return (
    <>
      <span className="sr-only">{step} </span>
      {text}
    </>
  );
}
