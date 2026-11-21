import { cn } from "@/lib/utils";
import { type AgentStatus, STATUS_INFO } from "@/server/agents/lifecycle";

const TONE = {
  muted: "bg-muted-foreground/60",
  good: "bg-success",
  bad: "bg-destructive",
};

/** An agent's status as a word with a coloured dot (the word carries the meaning, not the colour). */
export function StatusBadge({
  status,
  className,
}: {
  status: AgentStatus;
  className?: string;
}) {
  const { label, tone } = STATUS_INFO[status];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", TONE[tone])} />
      {label}
    </span>
  );
}
