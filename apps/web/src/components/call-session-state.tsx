import { cn } from "@/lib/utils";

export const CALL_SESSION_STATES = [
  "idle",
  "starting",
  "live",
  "ended",
] as const;
export type CallSessionStatus = (typeof CALL_SESSION_STATES)[number];

const STATE_INFO: Record<
  CallSessionStatus,
  { label: string; detail: string; tone: "muted" | "good" | "info" }
> = {
  idle: { label: "Ready to test", detail: "No active session", tone: "muted" },
  starting: {
    label: "Connecting",
    detail: "Opening the test session",
    tone: "info",
  },
  live: { label: "Call live", detail: "Connected to the agent", tone: "good" },
  ended: { label: "Call ended", detail: "Test session closed", tone: "muted" },
};

const TONE = {
  muted: "bg-muted-foreground/50",
  good: "bg-success",
  info: "bg-info",
} as const;

export function CallSessionState({
  state,
  className,
}: {
  state: CallSessionStatus;
  className?: string;
}) {
  const info = STATE_INFO[state];
  return (
    <div
      role="status"
      data-slot="call-session-state"
      data-state={state}
      className={cn(
        "inline-flex min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          TONE[info.tone],
          (state === "starting" || state === "live") &&
            "motion-safe:animate-pulse",
        )}
      />
      <span className="min-w-0">
        <span className="block text-xs font-medium">{info.label}</span>
        <span className="block truncate text-[0.6875rem] text-muted-foreground">
          {info.detail}
        </span>
      </span>
    </div>
  );
}
