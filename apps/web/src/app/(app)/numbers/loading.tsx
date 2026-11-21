import { HashIcon } from "lucide-react";

import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton title="Numbers & channels" icon={HashIcon} aside />;
}
