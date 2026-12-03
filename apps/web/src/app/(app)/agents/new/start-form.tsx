"use client";

import { AGENT_TYPES, LANGUAGES } from "@voice/agent-config";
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
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_TEMPLATES, type AgentTemplate } from "@/lib/agent-templates";
import { agentTypeLabel, LANGUAGE_NAMES } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CreationInputs } from "@/server/creation/creation";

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

/** Step one: what kind of agent, in the user's own words. */
export function StartForm({
  inputs,
  onChange,
  onGenerate,
  error,
  result,
  pending,
  disabled,
}: {
  inputs: CreationInputs;
  onChange: (inputs: CreationInputs) => void;
  onGenerate: () => void;
  error: string | null;
  result: CreationInputs | null; // the inputs there's already a result for; others would replace it
  pending: boolean;
  disabled: boolean;
}) {
  const { type, description, language } = inputs;
  const [template, setTemplate] = useState<AgentTemplate | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const templates = useRef<HTMLFieldSetElement>(null);
  const off = disabled || pending;

  function choose(t: AgentTemplate) {
    const ownWords =
      description.trim() !== "" &&
      !AGENT_TEMPLATES.some(({ prompt }) => prompt === description);
    if (
      ownWords &&
      !window.confirm("Replace your description with this template's?")
    )
      return;
    setTemplate(t);
    onChange({ ...inputs, type: t.type, description: t.prompt });
    textarea.current?.focus();
  }

  function generate(event: { preventDefault: () => void }) {
    event.preventDefault();
    const changed =
      result &&
      (result.type !== type ||
        result.language !== language ||
        result.description !== description.trim());
    if (
      !changed ||
      window.confirm(
        "Generate the agent again? This replaces your answers and any changes to the prompt.",
      )
    )
      onGenerate();
  }

  return (
    <form
      onSubmit={generate}
      className="flex min-w-0 w-full flex-col gap-6 sm:gap-8"
    >
      {/* The dark card: a scoped .dark palette, near-black in both themes. */}
      <div className="dark relative flex min-w-0 flex-col gap-5 overflow-hidden rounded-xl border border-border/80 bg-background p-4 text-foreground shadow-lg sm:p-6">
        <span
          aria-hidden
          className="absolute inset-x-0 top-0 h-px bg-primary/80"
        />
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h2
            id="creation-step"
            tabIndex={-1}
            className="min-w-0 wrap-break-word text-lg font-semibold tracking-tight outline-none sm:text-xl"
          >
            What should your AI employee do?
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor="language" className="text-sm text-muted-foreground">
              Callers speak
            </label>
            <NativeSelect
              id="language"
              size="sm"
              className="w-full min-w-0 sm:w-auto"
              value={language ?? ""}
              onChange={(e) =>
                onChange({
                  ...inputs,
                  language: LANGUAGES.find((l) => l === e.target.value) ?? null,
                })
              }
              disabled={off}
              aria-describedby="language-hint"
            >
              <NativeSelectOption value="">Not sure yet</NativeSelectOption>
              {LANGUAGES.map((l) => (
                <NativeSelectOption key={l} value={l}>
                  {LANGUAGE_NAMES[l]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <span id="language-hint" className="sr-only">
              The main language your agent speaks on calls.
            </span>
          </div>
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2" disabled={off}>
          <legend className="mb-2 wrap-break-word text-sm text-muted-foreground">
            What kind of AI voice agent would you like to create?
          </legend>
          <div className="flex flex-wrap gap-2">
            {AGENT_TYPES.map((t) => (
              <label
                key={t}
                className={cn(
                  "min-w-0 max-w-full cursor-pointer wrap-break-word rounded-full border px-3 py-1 text-sm transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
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
                  onChange={() => onChange({ ...inputs, type: t })}
                  className="sr-only"
                />
                {t === "custom" ? "Something else" : agentTypeLabel(t)}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex min-w-0 flex-col gap-2">
          <label htmlFor="description" className="wrap-break-word font-medium">
            Describe it in your own words
          </label>
          <p
            id="description-hint"
            className="min-w-0 wrap-break-word text-muted-foreground"
          >
            Your business, what callers need, and what the agent should do.
            Replace anything in [brackets]. Next, you answer a few questions
            about anything that&apos;s missing, such as prices or opening hours.
          </p>
          <Textarea
            ref={textarea}
            id="description"
            name="description"
            rows={6}
            required
            value={description}
            onChange={(e) =>
              onChange({ ...inputs, description: e.target.value })
            }
            placeholder={EXAMPLE}
            aria-describedby={
              error ? "description-hint start-error" : "description-hint"
            }
            aria-invalid={Boolean(error)}
            disabled={off}
            className="min-h-36 min-w-0 w-full wrap-break-word bg-card"
          />
          {error && (
            <p
              id="start-error"
              role="alert"
              className="min-w-0 wrap-break-word text-destructive"
            >
              {error}
            </p>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <Button
            type="button"
            variant="outline"
            className="w-full sm:w-auto"
            disabled={off}
            onClick={() => {
              templates.current?.scrollIntoView({ block: "start" });
              templates.current?.querySelector("button")?.focus();
            }}
          >
            <LayoutTemplateIcon data-icon="inline-start" aria-hidden />
            Templates
          </Button>
          <Button
            type="submit"
            size="lg"
            className="w-full sm:ml-auto sm:w-auto"
            disabled={off}
          >
            {pending ? "Starting…" : error ? "Try again" : "Generate Agent"}
            {!pending && <ArrowRightIcon data-icon="inline-end" aria-hidden />}
          </Button>
        </div>
      </div>

      <fieldset
        ref={templates}
        className="flex min-w-0 scroll-mt-4 flex-col gap-3"
        disabled={off}
      >
        <legend className="mb-1 wrap-break-word text-base font-semibold">
          Start from a template
        </legend>
        <p className="min-w-0 wrap-break-word text-muted-foreground">
          It fills in the description above for you to edit. Or skip this and
          write your own.
        </p>
        <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
                    "flex h-full min-w-0 w-full flex-col gap-2 rounded-xl border p-4 text-left shadow-xs transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    picked
                      ? "border-primary ring-1 ring-primary"
                      : "bg-card hover:bg-muted",
                  )}
                >
                  <span className="flex min-w-0 items-center justify-between gap-2">
                    <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                      <Icon aria-hidden className="size-4" />
                    </span>
                    {picked && <CheckIcon aria-hidden className="size-4" />}
                  </span>
                  <span className="grid min-w-0 gap-0.5 wrap-break-word">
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
