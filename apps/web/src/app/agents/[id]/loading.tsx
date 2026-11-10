import { AgentFormSkeleton } from "@/app/agents/agent-form-skeleton";
import { PageBody } from "@/components/page";
import { Skeleton } from "@/components/ui/skeleton";

export default function LoadingAgent() {
  return (
    <>
      <div className="flex h-12 items-center border-b px-4 md:px-6">
        <Skeleton className="h-5 w-48" />
      </div>
      <PageBody>
        <AgentFormSkeleton />
      </PageBody>
    </>
  );
}
