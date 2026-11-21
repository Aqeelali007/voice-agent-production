import { SearchXIcon } from "lucide-react";

import { ButtonLink } from "@/components/button-link";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";

export default function NotFound() {
  return (
    <main className="grid min-h-svh place-items-center bg-background p-4">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchXIcon />
          </EmptyMedia>
          <h1 className="text-lg font-medium">This page doesn&apos;t exist</h1>
          <EmptyDescription>
            It may have been deleted, or the link is wrong.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <ButtonLink href="/dashboard" variant="outline">
            Go to your dashboard
          </ButtonLink>
        </EmptyContent>
      </Empty>
    </main>
  );
}
