import { ZapIcon } from "lucide-react";

import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton title="Instant leads" icon={ZapIcon} />;
}
