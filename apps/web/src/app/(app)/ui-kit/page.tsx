import type { Metadata } from "next";
import { Suspense } from "react";

import { PageBody, PageHeader } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";

import { ProtectedUiKit } from "./protected-ui-kit";

export const metadata: Metadata = {
  title: "UI kit",
  description:
    "Reference implementation for the voice-agent operations interface.",
};

export default function Page() {
  return (
    <>
      <PageHeader
        title="UI kit"
        description="Foundations and reference states for the operations workspace."
      >
        <span className="rounded-lg border bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground">
          Milestone 1
        </span>
      </PageHeader>
      <PageBody>
        <Suspense
          fallback={
            <div
              className="mx-auto flex w-full max-w-6xl flex-col gap-8 pb-6"
              role="status"
              aria-label="Loading UI kit"
            >
              <Skeleton className="h-48 w-full rounded-xl" />
              <Skeleton className="h-64 w-full rounded-xl" />
            </div>
          }
        >
          <ProtectedUiKit />
        </Suspense>
      </PageBody>
    </>
  );
}
