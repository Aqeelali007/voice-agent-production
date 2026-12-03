import { ArrowLeftIcon, PlugIcon } from "lucide-react";
import type { Metadata } from "next";

import { IntegrationForm } from "@/app/(app)/integrations/integration-form";
import { SettingsCard } from "@/app/(app)/settings/settings-card";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";

export const metadata: Metadata = { title: "Add integration" };

export default function NewIntegrationPage() {
  return (
    <>
      <PageHeader
        title="Add integration"
        icon={PlugIcon}
        description="An API or webhook your agents can call during a call."
      >
        <ButtonLink href="/integrations" variant="outline" size="sm">
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          All integrations
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <div className="min-w-0 max-w-2xl">
          <SettingsCard
            title="Endpoint"
            description="Where it is and how it signs in. You can test it once it's saved."
          >
            <IntegrationForm id={null} />
          </SettingsCard>
        </div>
      </PageBody>
    </>
  );
}
