import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { SampleBadge } from "@/components/sample-badge";
import { requireOrg } from "@/server/tenancy";

import { AddCredits } from "./add-credits";
import { AddCreditsSkeleton } from "./add-credits-skeleton";

export const metadata: Metadata = { title: "Add credits" };

export default function AddCreditsPage() {
  return (
    <>
      <PageHeader
        title="Add credits"
        description="Top up your balance so your employees keep calling."
        icon={PlusIcon}
      >
        <SampleBadge />
        <ButtonLink href="/billing" variant="outline" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          Billing
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <Suspense fallback={<AddCreditsSkeleton />}>
          <Add />
        </Suspense>
      </PageBody>
    </>
  );
}

/** Sample packs, but only for a signed-in workspace (requireOrg redirects to sign-in). */
async function Add() {
  await requireOrg();
  return <AddCredits />;
}
