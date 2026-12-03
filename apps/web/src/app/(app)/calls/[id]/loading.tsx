import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading the call"
      className="mx-auto flex min-w-0 w-full max-w-5xl flex-col gap-5 p-4 md:p-6"
    >
      <Skeleton className="h-9 w-72 max-w-full" />
      <Skeleton className="h-48 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
