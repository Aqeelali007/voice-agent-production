"use client";

import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Closes the announcement bar and remembers it in this browser. */
export function DismissAnnouncement({ storageKey }: { storageKey: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label="Dismiss announcement"
      className="absolute right-2"
      onClick={() => {
        try {
          localStorage.setItem(storageKey, "1");
        } catch {
          // storage blocked: the bar still closes for this page view
        }
        document.documentElement.setAttribute("data-hide-announcement", "");
        // This button is gone now: focus moves to the top bar's first control, the sidebar toggle.
        document
          .querySelector<HTMLElement>('[data-slot="sidebar-trigger"]')
          ?.focus();
      }}
    >
      <XIcon aria-hidden />
    </Button>
  );
}
