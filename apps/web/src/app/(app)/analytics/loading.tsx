import { ChartColumnIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Performance" icon={ChartColumnIcon} />
      <PageBody>
        <div
          role="status"
          aria-label="Loading analytics"
          className="flex max-w-6xl flex-col gap-6"
        >
          <Skeleton className="h-8 w-96 max-w-full rounded-full" />
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-xl" />
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-56 rounded-xl" />
            <Skeleton className="h-56 rounded-xl" />
          </div>
        </div>
      </PageBody>
    </>
  );
}
