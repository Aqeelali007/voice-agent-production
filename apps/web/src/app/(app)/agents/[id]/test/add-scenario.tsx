"use client";

import { PlusIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { addScenarioAction } from "@/app/(app)/agents/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { type Personality, PERSONALITIES, prefill } from "@/lib/personalities";

// A new test scenario for the draft, blank or pre-filled from a customer personality (lib/personalities.ts), to
// edit before adding. Saved through the server, which checks it (server/scenarios/scenarios.ts, addScenario).

const BLANK = { name: "", caller: "", expect: "" };

export function AddScenario({ agentId }: { agentId: string }) {
  const [personality, setPersonality] = useState<Personality | "">("");
  const [scenario, setScenario] = useState(BLANK);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const edit = (part: Partial<typeof BLANK>) => {
    setScenario((current) => ({ ...current, ...part }));
    setMessage(undefined);
  };

  return (
    <details className="rounded-lg border bg-card">
      <summary className="cursor-pointer p-3 font-medium">
        Add a test scenario
      </summary>
      <form
        className="flex flex-col gap-4 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          startSaving(async () => {
            const outcome = await addScenarioAction(agentId, scenario);
            if (outcome.error) setMessage({ text: outcome.error, error: true });
            else {
              setScenario(BLANK);
              setPersonality("");
              setMessage({
                text: "Added to the draft. Run the tests to try it.",
              });
            }
          });
        }}
      >
        <FormField
          id="scenario-personality"
          label="Start from a customer type"
          description="Fills in the empty fields below (what you've typed stays); edit them to fit your business."
        >
          {(control) => (
            <NativeSelect
              {...control}
              className="w-full"
              value={personality}
              onChange={(e) => {
                const key = e.target.value as Personality | "";
                const preset = (k: Personality | "") =>
                  k ? PERSONALITIES[k] : BLANK;
                setPersonality(key);
                edit(prefill(scenario, preset(personality), preset(key)));
              }}
            >
              <NativeSelectOption value="">Blank</NativeSelectOption>
              {Object.entries(PERSONALITIES).map(([key, p]) => (
                <NativeSelectOption key={key} value={key}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField id="scenario-name" label="Name">
          {(control) => (
            <Input
              {...control}
              required
              maxLength={80}
              value={scenario.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          )}
        </FormField>
        <FormField
          id="scenario-caller"
          label="The caller"
          description="Who calls and how they behave; an AI plays them in a typed call, one turn at a time, so talking over the agent isn't tested here."
        >
          {(control) => (
            <Textarea
              {...control}
              required
              maxLength={1000}
              value={scenario.caller}
              onChange={(e) => edit({ caller: e.target.value })}
            />
          )}
        </FormField>
        <FormField
          id="scenario-expect"
          label="What should happen"
          description="What the agent must do; the judge checks the call against it."
        >
          {(control) => (
            <Textarea
              {...control}
              required
              maxLength={1000}
              value={scenario.expect}
              onChange={(e) => edit({ expect: e.target.value })}
            />
          )}
        </FormField>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={saving}>
            <PlusIcon aria-hidden />
            {saving ? "Adding…" : "Add to the draft"}
          </Button>
          <p
            role="status"
            className={
              message?.error ? "text-destructive" : "text-muted-foreground"
            }
          >
            {message?.text}
          </p>
        </div>
      </form>
    </details>
  );
}
