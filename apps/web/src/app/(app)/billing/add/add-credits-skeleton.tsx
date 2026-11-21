import { Skeleton } from "@/components/ui/skeleton";

export function AddCreditsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading credit packs"
      className="grid max-w-5xl gap-4 lg:grid-cols-[1fr_20rem]"
    >
      <Skeleton className="h-96 rounded-xl" />
      <Skeleton className="h-72 rounded-xl" />
    </div>
  );
}
