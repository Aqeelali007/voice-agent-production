import { WalletIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";

import { BillingSkeleton } from "./billing-skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Credits & billing" icon={WalletIcon} />
      <PageBody>
        <BillingSkeleton />
      </PageBody>
    </>
  );
}
