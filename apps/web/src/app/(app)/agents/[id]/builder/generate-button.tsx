"use client";

import { WandSparklesIcon } from "lucide-react";
import { useActionState } from "react";

import { generateAction } from "@/app/(app)/agents/[id]/builder/actions";
import { LIST_FIELDS } from "@/app/(app)/agents/[id]/builder/requirement-fields";
import { Button } from "@/components/ui/button";

/** Designs the agent from what the builder knows; on success its call flow opens. */
export function GenerateButton({
  agentId,
  ready,
  hasDesign,
  hasPrompt,
}: {
  agentId: string;
  ready: boolean;
  hasDesign: boolean;
  hasPrompt: boolean;
}) {
  const [state, generate, pending] = useActionState(
    () => generateAction(agentId),
    {},
  );
  return (
    <form
      action={generate}
      className="flex min-w-0 w-full flex-col gap-2 wrap-break-word"
    >
      <Button
        type="submit"
        className="min-w-0 w-full"
        disabled={pending || !ready}
        aria-describedby="generate-hint"
      >
        <WandSparklesIcon aria-hidden />
        {pending
          ? "Designing your agent…"
          : hasDesign
            ? "Generate again"
            : "Generate the agent"}
      </Button>
      <p
        id="generate-hint"
        aria-live="polite"
        className="min-w-0 wrap-break-word text-xs text-muted-foreground"
      >
        {pending
          ? "This takes up to a minute. The builder designs the call flow, tools and tests."
          : ready
            ? hasPrompt
              ? `Redesigns the call script and adds new rules from “${LIST_FIELDS.restrictions}” and “${LIST_FIELDS.escalation}”. The prompt won't change; edit it in Training. To remove a rule, delete it both here and in Training. Otherwise, the next Generate adds it back.`
              : hasDesign
                ? "Replaces the current draft with a new design from this conversation."
                : "Creates a full draft you can review and edit. You can keep chatting afterwards."
            : "Available once everything under “Needed before generating” and “Check these” is settled."}
      </p>
      {state.error && (
        <p role="alert" className="min-w-0 wrap-break-word text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
