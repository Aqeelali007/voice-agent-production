import { Skeleton } from "@/components/ui/skeleton";

export function BillingSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading billing"
      className="flex flex-col gap-4"
    >
      <Skeleton className="h-48 rounded-xl lg:h-28" />
      <Skeleton className="h-9 w-80" />
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  );
}
