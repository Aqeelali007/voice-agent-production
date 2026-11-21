import { PhoneIncomingIcon } from "lucide-react";

import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton title="Incoming calls" icon={PhoneIncomingIcon} />;
}
