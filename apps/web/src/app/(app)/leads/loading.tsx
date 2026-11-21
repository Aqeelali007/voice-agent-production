import { UsersIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";

import { LeadsSkeleton } from "./leads-skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Leads" icon={UsersIcon} />
      <PageBody>
        <LeadsSkeleton />
      </PageBody>
    </>
  );
}
