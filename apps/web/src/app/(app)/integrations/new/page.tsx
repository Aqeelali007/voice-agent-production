import type { Metadata } from "next";

import { IntegrationForm } from "@/app/(app)/integrations/integration-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";

export const metadata: Metadata = { title: "Add integration" };

export default function NewIntegrationPage() {
  return (
    <>
      <PageHeader title="Add integration">
        <ButtonLink href="/integrations" variant="outline" size="sm">
          All integrations
        </ButtonLink>
      </PageHeader>
      <PageBody>
        <IntegrationForm id={null} />
      </PageBody>
    </>
  );
}
