import { Skeleton } from "@/components/ui/skeleton";

/** Conversations while it loads: the tiles, the filter card and a few table rows. */
export function CallsSkeleton() {
  return (
    <div role="status" aria-label="Loading calls" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-36 rounded-xl" />
      <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-8" />
        ))}
      </div>
    </div>
  );
}
