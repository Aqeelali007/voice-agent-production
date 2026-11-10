import { Skeleton } from "@/components/ui/skeleton";

export function AgentFormSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading agent"
      className="mx-auto grid w-full max-w-2xl gap-5"
    >
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-8 w-full" />
      <div className="grid gap-5 sm:grid-cols-2">
        <Skeleton className="h-8" />
        <Skeleton className="h-8" />
      </div>
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}
