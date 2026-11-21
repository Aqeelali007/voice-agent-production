import { ArrowLeftIcon, UserPlusIcon } from "lucide-react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import { StartForm } from "@/app/(app)/agents/new/start-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import { SetupProgress } from "@/components/setup-progress";
import { Skeleton } from "@/components/ui/skeleton";
import { builderConfigured } from "@/server/builder/model";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Hire an employee" };

export default function NewAgentPage() {
  return (
    <>
      <PageHeader
        title="Hire an employee"
        description="Describe the job. The builder asks about anything else it needs."
        icon={UserPlusIcon}
      >
        <ButtonLink href="/agents" variant="ghost" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All employees
        </ButtonLink>
      </PageHeader>
      <SetupProgress current="describe" />
      <PageBody>
        <div className="mx-auto w-full max-w-4xl">
          <Suspense fallback={<Skeleton className="h-80 w-full rounded-xl" />}>
            <Start />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function Start() {
  await connection(); // the builder's configuration is read per request, not at build time
  await requireOrg();
  const configured = builderConfigured();
  return (
    <div className="flex flex-col gap-4">
      {!configured && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 p-3 text-destructive"
        >
          The agent builder isn&apos;t set up yet: add SARVAM_API_KEY (or
          ANTHROPIC_API_KEY) to the repo&apos;s .env file and restart the
          dashboard.
        </p>
      )}
      <StartForm disabled={!configured} />
    </div>
  );
}
