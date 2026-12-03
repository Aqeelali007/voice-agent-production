import { PlusIcon, WalletIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { creditOverview } from "@/server/billing/credits";
import { callPricing } from "@/server/telephony/call-minutes";
import { requireOrg } from "@/server/tenancy";

import { BillingSkeleton } from "./billing-skeleton";
import { BillingView } from "./billing-view";

export const metadata: Metadata = { title: "Credits & billing" };

export default function BillingPage() {
  return (
    <>
      <PageHeader
        title="Credits & billing"
        description="Your balance, what calls cost, and your statements."
        icon={WalletIcon}
      >
        <ButtonLink href="/billing/add" size="sm">
          <PlusIcon data-icon="inline-start" aria-hidden />
          Add credits
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <Suspense fallback={<BillingSkeleton />}>
          <Billing />
        </Suspense>
      </PageBody>
    </>
  );
}

async function Billing() {
  return (
    <BillingView
      credits={await creditOverview(await requireOrg())}
      pricing={callPricing() ?? null}
    />
  );
}
