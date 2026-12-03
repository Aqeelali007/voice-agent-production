"use client";

import type { VariantProps } from "class-variance-authority";
import { PlugZapIcon } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * A button for an action that needs a service this workspace doesn't have yet (payments, telephony,
 * API keys). Pressing it explains that, instead of pretending to work.
 */
export function NotConnectedButton({
  children,
  what = "This needs a service that isn't connected to your workspace yet.",
  variant = "outline",
  size,
  disabled,
  className,
}: {
  children: React.ReactNode;
  what?: string;
  disabled?: boolean;
  className?: string;
} & VariantProps<typeof buttonVariants>) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant={variant}
            size={size}
            disabled={disabled}
            className={className}
          />
        }
      >
        {children}
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-72 gap-1">
        <PopoverTitle className="flex items-center gap-1.5">
          <PlugZapIcon aria-hidden className="size-4" />
          Not connected yet
        </PopoverTitle>
        <PopoverDescription>{what}</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}
