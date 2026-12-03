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
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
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
