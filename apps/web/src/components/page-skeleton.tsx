import type { LucideIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";

/** What a page shows while it loads: its header, then a tab row and a list in grey. */
export function ListSkeleton({
  label,
  aside,
}: {
  label: string;
  aside?: boolean;
}) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-4">
      <Skeleton className="h-9 w-80" />
      <div
        className={aside ? "grid gap-4 lg:grid-cols-[1fr_20rem]" : "grid gap-4"}
      >
        <div className="flex flex-col gap-2 rounded-xl border p-4">
          <Skeleton className="h-5 w-40" />
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
        {aside && <Skeleton className="h-56 rounded-xl" />}
      </div>
    </div>
  );
}

export function PageSkeleton({
  title,
  icon,
  aside,
}: {
  title: string;
  icon?: LucideIcon;
  aside?: boolean;
}) {
  return (
    <>
      <PageHeader title={title} icon={icon} />
      <PageBody>
        <ListSkeleton label={`Loading ${title.toLowerCase()}`} aside={aside} />
      </PageBody>
    </>
  );
}
