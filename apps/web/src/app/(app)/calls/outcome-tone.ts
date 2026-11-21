import type { Outcome } from "@/server/calls/filters";

// How each outcome is marked: the status colour (chip variant, chart fill). The word always goes with it.

export const OUTCOME_BADGE = {
  ended: "success",
  handoff: "info",
  time_limit: "warning",
  left: "secondary",
  failed: "destructive",
  in_progress: "outline",
} as const satisfies Record<Outcome, string>;

export const OUTCOME_FILL: Record<Outcome, string> = {
  ended: "var(--success)",
  handoff: "var(--info)",
  time_limit: "var(--warning)",
  left: "var(--text-muted)",
  failed: "var(--danger)",
  in_progress: "var(--ring)",
};
