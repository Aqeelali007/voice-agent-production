import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div
      role="status"
      aria-label="Loading the call"
      className="flex max-w-3xl flex-col gap-6 p-4 md:p-6"
    >
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-48 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
