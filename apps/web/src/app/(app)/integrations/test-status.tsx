import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** An integration's last test as a status: the word carries it, the dot only marks it. */
export function TestStatus({
  ok,
  at,
}: {
  ok: boolean | null;
  at: Date | null;
}) {
  if (!at)
    return (
      <Badge variant="secondary" className="text-muted-foreground">
        <span
          aria-hidden
          className="size-1.5 rounded-full bg-muted-foreground/60"
        />
        Not tested
      </Badge>
    );
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant={ok ? "success" : "destructive"}>
        <span
          aria-hidden
          className={cn(
            "size-1.5 rounded-full",
            ok ? "bg-success" : "bg-destructive",
          )}
        />
        {ok ? "Last test worked" : "Last test failed"}
      </Badge>
      <time
        dateTime={at.toISOString()}
        className="text-xs text-muted-foreground tabular-nums"
      >
        {formatDateTime(at)}
      </time>
    </span>
  );
}
