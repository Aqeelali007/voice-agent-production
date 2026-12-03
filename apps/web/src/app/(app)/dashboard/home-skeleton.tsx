import { Skeleton } from "@/components/ui/skeleton";

export function HomeSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading home"
      className="flex min-w-0 w-full flex-col gap-6 pb-16"
    >
      <div className="min-w-0 w-full overflow-hidden rounded-xl border bg-card">
        <div className="grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-4 w-full max-w-xl" />
          </div>
          <Skeleton className="h-10 w-full sm:w-36" />
        </div>
        <div className="space-y-2 border-t px-4 py-3 sm:px-5">
          <div className="flex flex-wrap justify-between gap-3">
            <Skeleton className="h-3 w-32" />
            <Skeleton className="h-3 w-48 max-w-full" />
          </div>
          <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {[0, 1, 2, 3].map((index) => (
              <Skeleton key={index} className="h-9 rounded-md" />
            ))}
          </div>
        </div>
      </div>

      <div className="grid min-w-0 w-full grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Skeleton className="h-48 rounded-xl" />
        <div className="min-w-0 space-y-2">
          <Skeleton className="h-5 w-28" />
          <div className="overflow-hidden rounded-xl border bg-card">
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <Skeleton key={index} className="h-13 rounded-none border-b" />
            ))}
          </div>
        </div>
      </div>

      <div className="min-w-0 w-full space-y-2">
        <Skeleton className="h-5 w-32" />
        <div className="overflow-hidden rounded-xl border bg-card">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-17 rounded-none border-b" />
          ))}
        </div>
      </div>
    </div>
  );
}
