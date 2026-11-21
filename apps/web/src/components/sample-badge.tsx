import { cn } from "@/lib/utils";

/** Marks figures from src/lib/sample, so they are never mistaken for the workspace's real data. */
export function SampleBadge({ className }: { className?: string }) {
  return (
    <span
      title="Sample data: this feature isn't connected to your workspace yet."
      className={cn(
        "inline-flex h-5 w-fit shrink-0 items-center rounded-full border border-dashed border-muted-foreground/40 px-2 text-xs font-medium whitespace-nowrap text-muted-foreground",
        className,
      )}
    >
      Sample data
    </span>
  );
}
