"use client";

import { TriangleAlertIcon } from "lucide-react";

import { PageBody, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

/** Shown when loading or saving agents throws; the details are in the dashboard's terminal. */
export default function AgentsError({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <>
      <PageHeader title="Agents" />
      <PageBody>
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <TriangleAlertIcon />
            </EmptyMedia>
            <EmptyTitle>Something went wrong</EmptyTitle>
            <EmptyDescription>
              The agents couldn&apos;t be loaded. Try again; if it keeps
              failing, the error is in the dashboard&apos;s terminal.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => retry()}>Try again</Button>
          </EmptyContent>
        </Empty>
      </PageBody>
    </>
  );
}
