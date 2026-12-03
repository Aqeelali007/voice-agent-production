import { HouseIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";

import { HomeSkeleton } from "./home-skeleton";

export default function Loading() {
  return (
    <>
      <PageHeader title="Home" icon={HouseIcon} />
      <PageBody>
        <div className="mx-auto min-w-0 w-full max-w-5xl">
          <HomeSkeleton />
        </div>
      </PageBody>
    </>
  );
}
