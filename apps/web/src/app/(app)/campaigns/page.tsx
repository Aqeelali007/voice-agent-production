import { ListIcon, MegaphoneIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { NotConnectedButton } from "@/components/not-connected";
import { PageBody, PageHeader } from "@/components/page";
import { ListSkeleton } from "@/components/page-skeleton";
import { SampleBadge } from "@/components/sample-badge";
import { SignedIn } from "@/components/signed-in";
import { SAMPLE_CAMPAIGNS } from "@/lib/sample/data";

export const metadata: Metadata = { title: "Campaigns" };

const NEEDS_CALLING =
  "Campaigns call people over the phone, and phone calling isn't connected to your workspace yet.";

export default function CampaignsPage() {
  return (
    <>
      <PageHeader
        title="Campaigns"
        description="Call through a list of contacts with one employee."
        icon={MegaphoneIcon}
      >
        <SampleBadge />
        <NotConnectedButton
          size="sm"
          what="Contact lists arrive with campaigns, which need phone calling."
        >
          <ListIcon data-icon="inline-start" aria-hidden />
          Lists
        </NotConnectedButton>
        <NotConnectedButton size="sm" variant="default" what={NEEDS_CALLING}>
          <PlusIcon data-icon="inline-start" aria-hidden />
          New campaign
        </NotConnectedButton>
      </PageHeader>
      <PageBody>
        <Suspense fallback={<ListSkeleton label="Loading campaigns" />}>
          <SignedIn>
            {SAMPLE_CAMPAIGNS.length === 0 && (
              <EmptyState
                icon={MegaphoneIcon}
                title="No campaigns yet"
                text="Upload a list of contacts and an employee works through it, calling each one for you."
                action={
                  <NotConnectedButton variant="default" what={NEEDS_CALLING}>
                    <PlusIcon data-icon="inline-start" aria-hidden />
                    New campaign
                  </NotConnectedButton>
                }
              />
            )}
          </SignedIn>
        </Suspense>
      </PageBody>
    </>
  );
}
