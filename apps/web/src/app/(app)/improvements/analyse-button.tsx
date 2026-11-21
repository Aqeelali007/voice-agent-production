"use client";

import { useActionState } from "react";

import {
  type ActionState,
  analyseCallAction,
} from "@/app/(app)/improvements/actions";
import { Button } from "@/components/ui/button";

/** Analyses a call now: one that wasn't analysed yet, or whose analysis failed. */
export function AnalyseButton({
  callId,
  label,
}: {
  callId: string;
  label: string;
}) {
  const [state, analyse, pending] = useActionState<ActionState>(
    analyseCallAction.bind(null, callId),
    {},
  );
  return (
    <form action={analyse} className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Analysing…" : label}
      </Button>
      <p role="status" className={state.error ? "text-destructive" : ""}>
        {state.error ?? ""}
      </p>
    </form>
  );
}
