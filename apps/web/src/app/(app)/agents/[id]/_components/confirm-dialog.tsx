"use client";

import { useActionState, useState } from "react";

import type { ConfirmState } from "@/components/confirm-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * ConfirmButton's two steps in a modal: the button opens a dialog with the warning, the real button and Cancel.
 * `action` returns an error to show, or redirects/refreshes on success. Esc or Cancel closes it.
 */
export function ConfirmDialog({
  label,
  title,
  warning,
  confirmLabel,
  pendingLabel,
  action,
  variant = "destructive",
  triggerVariant,
  size,
  disabled = false,
}: {
  label: string;
  title: string;
  warning: React.ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  action: () => Promise<ConfirmState>;
  variant?: "destructive" | "default";
  triggerVariant?: "destructive" | "default" | "outline";
  size?: "default" | "sm";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(async () => {
    const result = await action();
    if (!result.error) setOpen(false);
    return result;
  }, {});

  return (
    <>
      <Button
        variant={triggerVariant ?? variant}
        size={size}
        className="w-fit"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{warning}</DialogDescription>
          </DialogHeader>
          {state.error && (
            <p role="alert" className="text-destructive">
              {state.error}
            </p>
          )}
          <DialogFooter>
            <DialogClose
              render={<Button variant="outline" disabled={pending} />}
            >
              Cancel
            </DialogClose>
            <form action={run}>
              <Button type="submit" variant={variant} disabled={pending}>
                {pending ? pendingLabel : confirmLabel}
              </Button>
            </form>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
