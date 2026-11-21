import { MessagesSquareIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";

import { CallsSkeleton } from "./calls-skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Conversations" icon={MessagesSquareIcon} />
      <PageBody>
        <CallsSkeleton />
      </PageBody>
    </>
  );
}
