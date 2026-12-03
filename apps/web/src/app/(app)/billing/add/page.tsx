import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { PAYMENTS_HELP, paymentsConfigured } from "@/server/billing/topup";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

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

async function Add() {
  const scope = await requireOrg();
  const unavailable = !paymentsConfigured()
    ? PAYMENTS_HELP
    : !canManage(scope)
      ? "Only the workspace's owners and admins can add credits."
      : undefined;
  return <AddCredits unavailable={unavailable} />;
}
