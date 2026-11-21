"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ConfirmState = { error?: string };

/**
 * An action that can't be undone, in two steps so one click can't do it: the button opens a short warning
 * with the real button and Cancel. `action` returns an error to show, or redirects/refreshes on success.
 * Deleting is "destructive"; something wanted but final, like approving, is "default".
 */
export function ConfirmButton({
  label,
  warning,
  confirmLabel,
  pendingLabel,
  action,
  variant = "destructive",
  describedBy,
  disabled = false,
}: {
  label: string;
  warning: React.ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  action: () => Promise<ConfirmState>;
  variant?: "destructive" | "default";
  describedBy?: string; // what the button acts on, when the same label repeats on a page
  disabled?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, run, pending] = useActionState(async () => {
    const result = await action();
    if (!result.error) setConfirming(false); // done, and the page stayed: close the warning
    return result;
  }, {});

  if (!confirming) {
    return (
      <Button
        variant={variant}
        className="w-fit"
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        {label}
      </Button>
    );
  }
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-lg border p-4",
        variant === "destructive" && "border-destructive/40",
      )}
    >
      <p>{warning}</p>
      <div className="flex flex-wrap gap-2">
        <form action={run}>
          <Button
            type="submit"
            variant={variant}
            disabled={pending || disabled}
            aria-describedby={describedBy}
          >
            {pending ? pendingLabel : confirmLabel}
          </Button>
        </form>
        <Button
          variant="outline"
          autoFocus
          onClick={() => setConfirming(false)}
          disabled={pending}
        >
          Cancel
        </Button>
      </div>
      {state.error && (
        <p role="alert" className="text-destructive">
          {state.error}
        </p>
      )}
    </div>
  );
}
