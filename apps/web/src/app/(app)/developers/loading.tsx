import { CodeIcon } from "lucide-react";

import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton title="Developers" icon={CodeIcon} aside />;
}
