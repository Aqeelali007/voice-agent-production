// The product tour: 8 coach marks over the sidebar and top bar. This file holds the steps and their logic;
// tour-overlay.tsx draws them. startTour() mounts the overlay into its own root, so the shell needs no wiring.

export type TourStep = {
  /** Where the spotlight goes; a step whose target isn't on screen is skipped. */
  target: string;
  title: string;
  body: string;
};

const nav = (href: string) => `[data-sidebar="sidebar"] a[href="${href}"]`;

export const TOUR_STEPS: TourStep[] = [
  {
    target: nav("/dashboard"),
    title: "Start at Home",
    body: "Your setup steps and how calls are going, all on one page.",
  },
  {
    target: nav("/agents/new"),
    title: "Hire an employee",
    body: "Describe the job in your own words, or start from a template. The builder asks about anything it still needs.",
  },
  {
    target: nav("/agents"),
    title: "Set it up and put it online",
    body: "Each employee has its call flow, voice, tests and review. Put it online once it's approved.",
  },
  {
    target: nav("/calls"),
    title: "Read every conversation",
    body: "Transcripts, summaries and outcomes of each call, test calls included.",
  },
  {
    target: nav("/analytics"),
    title: "See how calls are going",
    body: "Calls, outcomes and quality over time, by employee and language.",
  },
  {
    target: nav("/numbers"),
    title: "Numbers & channels",
    body: "Where you'll pick a phone number for callers to reach your employees.",
  },
  {
    target: nav("/billing"),
    title: "Credits & billing",
    body: "Your balance and what calls cost. Calls use credits by the minute.",
  },
  {
    target: 'header button[aria-label="Help"]',
    title: "Help is always here",
    body: "Keyboard shortcuts live here. Press Ctrl+K (⌘K on a Mac) to jump to any page.",
  },
];

/**
 * The next step to show after `from` going `dir` (1 forward, -1 back) whose target is present,
 * or null when there is none. Start with from = -1.
 */
export function nextStep(
  from: number,
  dir: 1 | -1,
  present: (index: number) => boolean,
  count = TOUR_STEPS.length,
): number | null {
  for (let i = from + dir; i >= 0 && i < count; i += dir) {
    if (present(i)) return i;
  }
  return null;
}

/** Where step `index` sits among the steps that will show: "n of m", counting only present ones. */
export function tourPosition(
  index: number,
  present: (index: number) => boolean,
  count = TOUR_STEPS.length,
) {
  const shown = Array.from({ length: count }, (_, i) => i).filter(present);
  return { n: shown.indexOf(index) + 1, of: shown.length, shown };
}

let running = false;

/** Starts the product tour from "Take the tour". Does nothing while one is already showing. */
export function startTour() {
  if (running || typeof document === "undefined") return;
  running = true;
  import("./tour-overlay")
    .then(({ mountTour }) => mountTour(() => (running = false)))
    .catch((error: unknown) => {
      running = false;
      console.error("the product tour failed to load", error);
    });
}
