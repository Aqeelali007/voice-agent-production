import { SearchXIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";
import { PageBody, PageHeader } from "@/components/page";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

// Inside the signed-in app the layout already provides <main> and the sidebar.
export default function AppNotFound() {
  return (
    <>
      <PageHeader title="Not found" />
      <PageBody>
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SearchXIcon />
            </EmptyMedia>
            <EmptyTitle>This page doesn&apos;t exist</EmptyTitle>
            <EmptyDescription>
              It may have been deleted, or the link is wrong.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <ButtonLink href="/agents" variant="outline">
              Go to your agents
            </ButtonLink>
          </EmptyContent>
        </Empty>
      </PageBody>
    </>
  );
}
