"use client";

import { AGENT_TYPES } from "@voice/agent-config";
import {
  ArrowRightIcon,
  Building2Icon,
  CalendarCheckIcon,
  CheckIcon,
  FlameIcon,
  GraduationCapIcon,
  HeadsetIcon,
  LayoutTemplateIcon,
  type LucideIcon,
  ReceiptTextIcon,
  SparklesIcon,
  TargetIcon,
  UtensilsCrossedIcon,
} from "lucide-react";
import { useActionState, useRef, useState } from "react";

import { startAgentAction } from "@/app/(app)/agents/new/actions";
import {
  type Language,
  LANGUAGES,
  withLanguage,
} from "@/app/(app)/agents/new/language";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_TEMPLATES, type AgentTemplate } from "@/lib/agent-templates";
import { agentTypeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

const EXAMPLE =
  "We supply commercial gas cylinders in Hyderabad. The agent should answer customer calls in Telugu and English, take orders, explain prices and check delivery status.";

const TEMPLATE_ICONS: Record<string, LucideIcon> = {
  real_estate_sales: Building2Icon,
  customer_support: HeadsetIcon,
  commercial_gas_enquiry: FlameIcon,
  appointment_booking: CalendarCheckIcon,
  education_admissions: GraduationCapIcon,
  restaurant_reservation: UtensilsCrossedIcon,
  lead_qualification: TargetIcon,
  payment_reminder: ReceiptTextIcon,
};

/** Step one of the builder: what kind of agent, in the user's own words. */
export function StartForm({ disabled }: { disabled: boolean }) {
  const [type, setType] = useState<string | null>(null);
  const [template, setTemplate] = useState<AgentTemplate | null>(null);
  const [language, setLanguage] = useState<Language | null>(null);
  const [description, setDescription] = useState("");
  const [state, start, pending] = useActionState(startAgentAction, {});
  const textarea = useRef<HTMLTextAreaElement>(null);
  const templates = useRef<HTMLFieldSetElement>(null);
  const off = disabled || pending;

  function choose(t: AgentTemplate) {
    // The language picker's own sentence alone isn't the user's words.
    const ownWords =
      withLanguage(description, null).trim() !== "" &&
      description !== (template ? withLanguage(template.prompt, language) : "");
    if (
      ownWords &&
      !window.confirm("Replace your description with this template's?")
    )
      return;
    setTemplate(t);
    setType(t.type);
    setDescription(withLanguage(t.prompt, language));
    textarea.current?.focus();
  }

  function chooseLanguage(value: string) {
    const next = (LANGUAGES as string[]).includes(value) ? (value as Language) : null;
    setLanguage(next);
    setDescription((d) => withLanguage(d, next));
  }

  return (
    <form action={start} className="flex flex-col gap-8">
      {/* The dark card: a scoped .dark palette, near-black in both themes. */}
      <div className="dark flex flex-col gap-4 rounded-2xl border bg-background p-5 text-foreground shadow-lg sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold tracking-tight">
            What should your AI employee do?
          </h2>
          <div className="flex items-center gap-2">
            <label htmlFor="language" className="text-sm text-muted-foreground">
              Callers speak
            </label>
            <NativeSelect
              id="language"
              size="sm"
              value={language ?? ""}
              onChange={(e) => chooseLanguage(e.target.value)}
              disabled={off}
              aria-describedby="language-hint"
            >
              <NativeSelectOption value="">Not sure yet</NativeSelectOption>
              {LANGUAGES.map((l) => (
                <NativeSelectOption key={l} value={l}>
                  {l}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <span id="language-hint" className="sr-only">
              Adds a sentence about the language to your description.
            </span>
          </div>
        </div>

        <fieldset className="flex flex-col gap-2" disabled={off}>
          <legend className="mb-2 text-sm text-muted-foreground">
            What kind of AI voice agent would you like to create?
          </legend>
          <div className="flex flex-wrap gap-2">
            {AGENT_TYPES.map((t) => (
              <label
                key={t}
                className={cn(
                  "cursor-pointer rounded-full border px-3 py-1 text-sm transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                  type === t
                    ? "border-primary bg-primary text-primary-foreground"
                    : "hover:bg-muted",
                )}
              >
                <input
                  type="radio"
                  name="type"
                  value={t}
                  checked={type === t}
                  onChange={() => setType(t)}
                  className="sr-only"
                />
                {t === "custom" ? "Something else" : agentTypeLabel(t)}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <label htmlFor="description" className="font-medium">
            Describe it in your own words
          </label>
          <p id="description-hint" className="text-muted-foreground">
            Your business, what callers need, and what the agent should do.
            Replace anything in [brackets]. The builder asks about anything it
            still needs, such as prices or opening hours.
          </p>
          <Textarea
            ref={textarea}
            id="description"
            name="description"
            rows={6}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={EXAMPLE}
            aria-describedby={
              state.error ? "description-hint start-error" : "description-hint"
            }
            aria-invalid={Boolean(state.error)}
            disabled={off}
            className="min-h-36 bg-card"
          />
          {state.error && (
            <p id="start-error" role="alert" className="text-destructive">
              {state.error}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={off}
            onClick={() => {
              templates.current?.scrollIntoView({ block: "start" });
              templates.current?.querySelector("button")?.focus();
            }}
          >
            <LayoutTemplateIcon data-icon="inline-start" aria-hidden />
            Templates
          </Button>
          <Button type="submit" size="lg" className="ml-auto" disabled={off}>
            {pending ? "Starting the builder…" : "Continue"}
            {!pending && <ArrowRightIcon data-icon="inline-end" aria-hidden />}
          </Button>
        </div>
      </div>

      <fieldset
        ref={templates}
        className="flex scroll-mt-4 flex-col gap-3"
        disabled={off}
      >
        <legend className="mb-1 text-base font-semibold">
          Start from a template
        </legend>
        <p className="text-muted-foreground">
          It fills in the description above for you to edit. Or skip this and
          write your own.
        </p>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {AGENT_TEMPLATES.map((t) => {
            const Icon = TEMPLATE_ICONS[t.id] ?? SparklesIcon;
            const picked = template?.id === t.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={picked}
                  onClick={() => choose(t)}
                  className={cn(
                    "flex h-full w-full flex-col gap-2 rounded-xl border p-4 text-left shadow-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    picked ? "border-primary ring-1 ring-primary" : "bg-card hover:bg-muted",
                  )}
                >
                  <span className="flex items-center justify-between">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                      <Icon aria-hidden className="size-4" />
                    </span>
                    {picked && <CheckIcon aria-hidden className="size-4" />}
                  </span>
                  <span className="grid gap-0.5">
                    <span className="text-xs text-muted-foreground">
                      {t.industry}
                    </span>
                    <span className="font-medium">{t.name}</span>
                    <span className="text-muted-foreground">
                      {t.explanation}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </fieldset>
    </form>
  );
}
