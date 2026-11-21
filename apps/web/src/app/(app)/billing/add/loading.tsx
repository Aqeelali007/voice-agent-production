import { PlusIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";

import { AddCreditsSkeleton } from "./add-credits-skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Add credits" icon={PlusIcon} />
      <PageBody>
        <AddCreditsSkeleton />
      </PageBody>
    </>
  );
}
