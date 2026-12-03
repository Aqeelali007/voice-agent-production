"use client";

import { ArrowRightIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { nextStep, TOUR_STEPS, tourPosition } from "./tour";

const GAP = 12; // between the spotlight and the popover
const WIDTH = 320; // the popover's width

/** The step's target if it's on screen (an element in a closed sidebar has no size). */
function targetOf(index: number) {
  const step = TOUR_STEPS[index];
  if (!step) return null;
  for (const el of document.querySelectorAll<HTMLElement>(step.target)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}
const present = (index: number) => targetOf(index) !== null;
const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Mounts the tour in a root of its own; `onClose` runs once it is gone. */
export function mountTour(onClose: () => void) {
  const first = nextStep(-1, 1, present);
  if (first === null) return onClose(); // nothing to point at (say, the sidebar is hidden)
  const host = document.createElement("div");
  // The rest of the app can't be clicked, focused or read while the tour is open.
  const others = [...document.body.children].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && !el.inert,
  );
  for (const el of others) el.inert = true;
  document.body.append(host);
  const root = createRoot(host);
  const returnFocus = document.activeElement as HTMLElement | null;
  root.render(
    <TourOverlay
      first={first}
      onClose={() => {
        root.unmount();
        host.remove();
        for (const el of others) el.inert = false;
        returnFocus?.focus();
        onClose();
      }}
    />,
  );
}

/** Brings step `index`'s target into view and measures it; null when it's gone. */
function show(index: number) {
  const target = targetOf(index);
  target?.scrollIntoView({
    block: "nearest",
    behavior: reducedMotion() ? "auto" : "smooth",
  });
  return target ? { index, rect: target.getBoundingClientRect() } : null;
}

function TourOverlay({
  first,
  onClose,
}: {
  first: number;
  onClose: () => void;
}) {
  const [current, setCurrent] = useState(() => show(first));
  const popover = useRef<HTMLDivElement>(null);
  const index = current?.index ?? first;
  const rect = current?.rect;
  const step = TOUR_STEPS[index]!;
  const back = nextStep(index, -1, present);
  const next = nextStep(index, 1, present);
  const count = tourPosition(index, present);

  const go = useCallback(
    (to: number | null) => {
      const shown = to === null ? null : show(to);
      if (shown) setCurrent(shown);
      else onClose();
    },
    [onClose],
  );

  // Follow the target as the page scrolls or resizes; if it disappears, move on (or end).
  useEffect(() => {
    const measure = () => {
      const target = targetOf(index);
      if (target) setCurrent({ index, rect: target.getBoundingClientRect() });
      else go(nextStep(index, 1, present));
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [index, go]);

  useEffect(() => {
    popover.current?.focus();
  }, [index]);

  // On the document, so they work wherever focus is: Esc skips the tour, Tab stays inside the popover,
  // and Ctrl/⌘K doesn't open the command palette behind it (capture phase, before the shell's listener).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        return onClose();
      }
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        return event.stopPropagation();
      }
      if (event.key !== "Tab" || !popover.current) return;
      const focusable = [
        ...popover.current.querySelectorAll<HTMLElement>(
          "button:not(:disabled)",
        ),
      ];
      const [firstEl, lastEl] = [focusable[0], focusable.at(-1)];
      const active = document.activeElement;
      if (!popover.current.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? lastEl : firstEl)?.focus();
      } else if (
        event.shiftKey &&
        (active === firstEl || active === popover.current)
      ) {
        event.preventDefault();
        lastEl?.focus();
      } else if (!event.shiftKey && active === lastEl) {
        event.preventDefault();
        firstEl?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  if (!rect) return null;
  const pad = 4;
  const fitsRight = rect.right + GAP + WIDTH < window.innerWidth - 8;
  const position = fitsRight
    ? {
        left: rect.right + GAP,
        top: Math.max(8, Math.min(rect.top - 8, window.innerHeight - 280)),
      }
    : {
        left: Math.max(
          8,
          Math.min(rect.right - WIDTH, window.innerWidth - WIDTH - 8),
        ),
        top: rect.bottom + GAP,
      };

  return (
    // A click on the dim page keeps focus in the popover instead of moving it to the body.
    <div
      className="fixed inset-0 z-[100]"
      onMouseDown={(e) => e.preventDefault()}
    >
      {/* The dim page, with a hole over the target. */}
      <div
        aria-hidden
        className="pointer-events-none fixed rounded-lg shadow-[0_0_0_9999px_rgb(0_0_0/0.55)] ring-2 ring-highlight motion-safe:transition-all motion-safe:duration-200"
        style={{
          left: rect.left - pad,
          top: rect.top - pad,
          width: rect.width + pad * 2,
          height: rect.height + pad * 2,
        }}
      />
      <div
        ref={popover}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        tabIndex={-1}
        className="fixed grid gap-3 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none motion-safe:transition-[left,top] motion-safe:duration-200"
        style={{ ...position, width: WIDTH }}
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {count.n} of {count.of}
          </span>
          <ol aria-hidden className="ml-auto flex gap-1">
            {count.shown.map((i) => (
              <li
                key={i}
                className={cn(
                  "h-1 w-3 rounded-full",
                  i <= index ? "bg-primary" : "bg-muted",
                )}
              />
            ))}
          </ol>
        </div>
        <div className="grid gap-1">
          <h2 id="tour-title" className="font-semibold">
            {step.title}
          </h2>
          <p id="tour-body" className="text-muted-foreground">
            {step.body}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Skip tour
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto"
            disabled={back === null}
            onClick={() => go(back)}
          >
            Back
          </Button>
          <Button size="sm" onClick={() => go(next)}>
            {next === null ? "Done" : "Next"}
            {next !== null && (
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
