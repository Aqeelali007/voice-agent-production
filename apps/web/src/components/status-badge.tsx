import { cn } from "@/lib/utils";
import { type AgentStatus, STATUS_INFO } from "@/server/agents/lifecycle";

const TONE = {
  muted: "bg-muted-foreground/60",
  good: "bg-success",
  bad: "bg-destructive",
} as const;

const TONE_SURFACE = {
  muted: "bg-muted/60 text-muted-foreground",
  good: "bg-success-soft text-success",
  bad: "bg-destructive-soft text-destructive",
} as const;

/** An agent's status as a word with a coloured dot (the word carries the meaning, not the colour). */
export function StatusBadge({
  status,
  className,
  ...props
}: {
  status: AgentStatus;
} & React.ComponentProps<"span">) {
  const { label, tone } = STATUS_INFO[status];
  return (
    <span
      {...props}
      data-slot="status-badge"
      data-tone={tone}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium",
        TONE_SURFACE[tone],
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", TONE[tone])} />
      {label}
    </span>
  );
}
