"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";

import { switchToFlexibleAction } from "./actions";

/**
 * For an agent on the older step-by-step mode: one click to flexible conversation. Stays mounted after the
 * switch so the flags to review before approving stay on screen.
 */
export function FlexibleNotice({
  agentId,
  guided,
}: {
  agentId: string;
  guided: boolean;
}) {
  const [result, setResult] = useState<{ error?: string; flags?: string[] }>();
  const [pending, start] = useTransition();
  if (!guided && !result) return null;
  return (
    <div role="note" className="grid gap-2 rounded-lg border p-4">
      {guided ? (
        <>
          <p>
            This agent uses the older step-by-step mode. Switch to flexible
            conversation so callers can ask anything at any time.
          </p>
          <Button
            className="w-fit"
            disabled={pending}
            onClick={() =>
              start(async () =>
                setResult(await switchToFlexibleAction(agentId)),
              )
            }
          >
            {pending ? "Switching…" : "Switch to flexible conversation"}
          </Button>
        </>
      ) : (
        <p>
          Switched in the draft. Review it and approve it for callers to get the
          change.
        </p>
      )}
      {result?.error && <p role="alert">{result.error}</p>}
      {result?.flags?.map((flag) => (
        <p key={flag}>{flag}</p>
      ))}
    </div>
  );
}
