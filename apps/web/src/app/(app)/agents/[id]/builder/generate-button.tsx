"use client";

import { WandSparklesIcon } from "lucide-react";
import { useActionState } from "react";

import { generateAction } from "@/app/(app)/agents/[id]/builder/actions";
import { Button } from "@/components/ui/button";

/** Designs the agent from what the builder knows; on success its call flow opens. */
export function GenerateButton({
  agentId,
  ready,
  hasDesign,
}: {
  agentId: string;
  ready: boolean;
  hasDesign: boolean;
}) {
  const [state, generate, pending] = useActionState(
    () => generateAction(agentId),
    {},
  );
  return (
    <form action={generate} className="flex flex-col gap-2">
      <Button
        type="submit"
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
        className="text-xs text-muted-foreground"
      >
        {pending
          ? "This takes up to a minute. The builder designs the call flow, tools and tests."
          : ready
            ? hasDesign
              ? "Replaces the current draft with a new design from this conversation."
              : "Creates a full draft you can review and edit. You can keep chatting afterwards."
            : "Available once everything under “Needed before generating” and “Check these” is settled."}
      </p>
      {state.error && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
    </form>
  );
}
