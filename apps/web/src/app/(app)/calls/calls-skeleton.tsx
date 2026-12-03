import { Skeleton } from "@/components/ui/skeleton";

/** Conversations while they load: compact summary, filters, and responsive rows. */
export function CallsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading calls"
      aria-busy
      className="flex min-w-0 flex-col gap-4 pb-24"
    >
      <div className="grid min-w-0 divide-y overflow-hidden rounded-xl border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid gap-2 p-3">
            <Skeleton className="h-3 w-20 motion-reduce:animate-none" />
            <Skeleton className="h-5 w-16 motion-reduce:animate-none" />
            <Skeleton className="h-3 w-24 motion-reduce:animate-none" />
          </div>
        ))}
      </div>
      <div className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-[repeat(5,minmax(0,9rem))_auto]">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="grid gap-1.5">
            <Skeleton className="h-3 w-14 motion-reduce:animate-none" />
            <Skeleton className="h-8 motion-reduce:animate-none" />
          </div>
        ))}
        <Skeleton className="h-8 self-end motion-reduce:animate-none" />
      </div>
      <div className="flex flex-col gap-3 overflow-hidden rounded-xl border bg-card p-4 md:hidden">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="grid gap-2 border-b pb-4 last:border-0 last:pb-0"
          >
            <Skeleton className="h-4 w-1/2 motion-reduce:animate-none" />
            <Skeleton className="h-3 w-1/3 motion-reduce:animate-none" />
            <Skeleton className="h-7 w-full motion-reduce:animate-none" />
          </div>
        ))}
      </div>
      <div className="hidden flex-col gap-2 rounded-xl border bg-card p-4 md:flex">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-8 motion-reduce:animate-none" />
        ))}
      </div>
      <span className="sr-only">Loading calls</span>
    </div>
  );
}
