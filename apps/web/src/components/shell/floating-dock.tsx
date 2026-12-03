"use client";

import { LifeBuoyIcon, MailIcon, PhoneIcon } from "lucide-react";
import { useState } from "react";

import { SampleBadge } from "@/components/sample-badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SAMPLE_SUPPORT } from "@/lib/sample";
import { cn } from "@/lib/utils";

import { AssistantDrawer } from "./assistant-drawer";

/** Bottom-right: support and feedback, and the assistant. */
export function FloatingDock() {
  return (
    <div className="fixed right-4 bottom-4 z-40 flex items-center gap-2">
      <Support />
      <AssistantDrawer />
    </div>
  );
}

const RATINGS = [
  { emoji: "😞", label: "Very bad" },
  { emoji: "🙁", label: "Bad" },
  { emoji: "😐", label: "Okay" },
  { emoji: "🙂", label: "Good" },
  { emoji: "😍", label: "Great" },
];

/** Feedback and contact details. Ratings stay in this browser tab; nothing is sent. */
function Support() {
  const [rating, setRating] = useState<number>();
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            size="icon-lg"
            className="size-10 rounded-full shadow-md"
            aria-label="Support and feedback"
          />
        }
      >
        <LifeBuoyIcon aria-hidden />
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="grid gap-4">
        <div className="grid gap-1">
          <PopoverTitle>How is it going?</PopoverTitle>
          <PopoverDescription>
            {rating === undefined
              ? "Tell us how the dashboard feels so far."
              : "Thanks for telling us. Feedback isn't sent anywhere yet."}
          </PopoverDescription>
        </div>
        <div
          role="group"
          aria-label="Rate your experience"
          className="flex justify-between"
        >
          {RATINGS.map(({ emoji, label }, i) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              aria-pressed={rating === i}
              onClick={() => setRating(i)}
              className={cn(
                "flex size-10 items-center justify-center rounded-lg border border-transparent text-xl outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                rating === i && "border-primary bg-muted",
              )}
            >
              <span aria-hidden>{emoji}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-2 border-t pt-3">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-muted-foreground">
              Contact us
            </p>
            <SampleBadge />
          </div>
          {/* Sample details, so plain text: nothing to email or call yet. */}
          <p className="flex items-center gap-2">
            <MailIcon aria-hidden className="size-4 text-muted-foreground" />
            <span className="font-mono text-xs">{SAMPLE_SUPPORT.email}</span>
          </p>
          <p className="flex items-center gap-2">
            <PhoneIcon aria-hidden className="size-4 text-muted-foreground" />
            <span className="font-mono text-xs">{SAMPLE_SUPPORT.phone}</span>
          </p>
          <p className="text-xs text-muted-foreground">
            {SAMPLE_SUPPORT.hours}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
