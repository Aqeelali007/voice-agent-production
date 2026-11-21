import { UsersIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { PageBody, PageHeader } from "@/components/page";
import { SampleBadge } from "@/components/sample-badge";
import { requireOrg } from "@/server/tenancy";

import { LeadsSkeleton } from "./leads-skeleton";
import { LeadsView } from "./leads-view";

export const metadata: Metadata = { title: "Leads" };

export default function LeadsPage() {
  return (
    <>
      <PageHeader
        title="Leads"
        description="Everyone your employees spoke to, by how interested they are."
        icon={UsersIcon}
      >
        <SampleBadge />
      </PageHeader>
      <PageBody>
        <Suspense fallback={<LeadsSkeleton />}>
          <Leads />
        </Suspense>
      </PageBody>
    </>
  );
}

/** Sample data, but only for a signed-in workspace (requireOrg redirects to sign-in), as on every (app) page. */
async function Leads() {
  await requireOrg();
  return <LeadsView />;
}
