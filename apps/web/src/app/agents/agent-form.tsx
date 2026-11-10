"use client";

import type { AgentConfig } from "@voice/agent-config";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";

import Link from "next/link";

import type { SaveState } from "@/app/agents/actions";
import { type Draft, toConfig, toDraft } from "@/app/agents/draft";
import { FlowEditor } from "@/app/agents/flow-editor";
import { AGENT_TYPES, LANGUAGES } from "@/app/agents/options";
import { VoicePicker } from "@/app/agents/voice-picker";
import { FormField } from "@/components/form-field";
import { Section } from "@/components/section";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { LibraryVoice } from "@/lib/voices";

const IDLE: SaveState = { status: "idle" };

/** The agent editor: one page, one save. `save` is the saveAgent server action, bound to this agent. */
export function AgentForm({
  initial,
  voices,
  save,
  submitLabel,
}: {
  initial: AgentConfig;
  /** The voice library: Sarvam's stock voices and your Cartesia voices. */
  voices: LibraryVoice[];
  save: (previous: SaveState, input: unknown) => Promise<SaveState>;
  submitLabel: string;
}) {
  const [draft, setDraft] = useState(() => toDraft(initial));
  const [dirty, setDirty] = useState(false);
  const [outcomeError, setOutcomeError] = useState<string>();
  // Fields changed since the last save attempt: their old errors no longer apply.
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  const [state, dispatch, pending] = useActionState(save, IDLE);
  const form = useRef<HTMLFormElement>(null);
  const errors = Object.fromEntries(
    Object.entries(state.status === "invalid" ? state.errors : {}).filter(
      ([path]) => !edited.has(path.split(".")[0]),
    ),
  );
  if (outcomeError && !edited.has("outcome_schema"))
    errors.outcome_schema = outcomeError;

  // After a rejected save, take keyboard and screen reader users to the first field to fix.
  useEffect(() => {
    if (state.status === "invalid")
      form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [state]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
    setEdited((fields) => new Set(fields).add(key));
    setDirty(true);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const config = toConfig(draft);
    if (!config) {
      setOutcomeError('Enter a JSON object, such as {"type": "object"}.');
      setEdited((fields) => {
        const rest = new Set(fields);
        rest.delete("outcome_schema");
        return rest;
      });
      return document.getElementById("outcome_schema")?.focus();
    }
    setOutcomeError(undefined);
    setEdited(new Set());
    setDirty(false);
    startTransition(() => dispatch(config));
  }

  return (
    <form
      ref={form}
      onSubmit={submit}
      className="mx-auto grid w-full max-w-2xl gap-8"
    >
      <Section title="Basics" description="Who the agent is and how it sounds.">
        <FormField id="name" label="Name" error={errors.name}>
          {(control) => (
            <Input
              {...control}
              value={draft.name}
              autoComplete="off"
              placeholder="Spice Garden receptionist"
              onChange={(e) => update("name", e.target.value)}
            />
          )}
        </FormField>
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField id="language" label="Language">
            {(control) => (
              <OptionsSelect
                {...control}
                options={LANGUAGES}
                value={draft.language}
                onChange={(language) => update("language", language)}
              />
            )}
          </FormField>
          <FormField id="agent_type" label="Agent type">
            {(control) => (
              <OptionsSelect
                {...control}
                options={AGENT_TYPES}
                value={draft.agent_type}
                onChange={(type) => update("agent_type", type)}
              />
            )}
          </FormField>
        </div>
        <FormField
          id="voice"
          label="Voice"
          description={
            <>
              Voices made for the agent&apos;s language come first. Add your
              Cartesia voices on the <Link href="/voices">Voices</Link> page.
            </>
          }
          error={errors.voice ?? errors["voice.voice_id"]}
        >
          {(control) => (
            <VoicePicker
              {...control}
              voices={voices}
              language={draft.language}
              value={draft.voice}
              onChange={(voice) => update("voice", voice)}
            />
          )}
        </FormField>
      </Section>

      <Section
        title="Prompt"
        description="What the agent says first, and what it should do on the call."
      >
        <FormField
          id="greeting"
          label="Greeting"
          description="Spoken word for word as soon as the call connects."
          error={errors.greeting}
        >
          {(control) => (
            <Textarea
              {...control}
              rows={2}
              value={draft.greeting}
              onChange={(e) => update("greeting", e.target.value)}
            />
          )}
        </FormField>
        <FormField
          id="system_prompt"
          label="Instructions"
          description="The agent's role and goal in plain words. Rules for natural speech, AI disclosure and no invented facts are added for you."
          error={errors.system_prompt}
        >
          {(control) => (
            <Textarea
              {...control}
              rows={6}
              value={draft.system_prompt}
              placeholder="You are Priya, the receptionist at Spice Garden. Book tables and answer questions about the menu and timings."
              onChange={(e) => update("system_prompt", e.target.value)}
            />
          )}
        </FormField>
      </Section>

      <Section
        title="Guardrails"
        description="Rules the agent must never break."
      >
        <FormField
          id="guardrails"
          label="Rules"
          description="One rule per line."
        >
          {(control) => (
            <Textarea
              {...control}
              rows={4}
              value={draft.guardrails}
              placeholder="Never quote a price that isn't in the knowledge."
              onChange={(e) => update("guardrails", e.target.value)}
            />
          )}
        </FormField>
      </Section>

      <Section
        title="Call flow"
        description="What the agent needs to find out, in order. It skips anything the caller already said."
      >
        <FlowEditor
          rows={draft.flow}
          errors={errors}
          onChange={(rows) => update("flow", rows)}
        />
      </Section>

      <Section
        title="Outcome"
        description="What to capture from each call. The call summary is checked against it."
      >
        <FormField
          id="outcome_schema"
          label="Outcome schema"
          description="JSON Schema, such as a booked flag and the party size."
          error={errors.outcome_schema}
        >
          {(control) => (
            <Textarea
              {...control}
              rows={8}
              spellCheck={false}
              className="font-mono"
              value={draft.outcome_schema}
              onChange={(e) => update("outcome_schema", e.target.value)}
            />
          )}
        </FormField>
      </Section>

      <div className="sticky bottom-0 flex items-center justify-end gap-3 border-t bg-background py-3">
        <SaveStatus state={state} pending={pending} dirty={dirty} />
        <Button type="submit" disabled={pending}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function SaveStatus({
  state,
  pending,
  dirty,
}: {
  state: SaveState;
  pending: boolean;
  dirty: boolean;
}) {
  let text = "";
  let problem = false;
  if (pending) text = "Saving…";
  else if (dirty) text = "Unsaved changes";
  else if (state.status === "invalid") {
    text = "Fix the highlighted fields, then save again.";
    problem = true;
  } else if (state.status === "failed") {
    text = state.message;
    problem = true;
  } else if (state.status === "saved") text = "All changes saved";

  return (
    <p
      role="status"
      className={problem ? "text-destructive" : "text-muted-foreground"}
    >
      {text}
    </p>
  );
}
