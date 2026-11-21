import { ListChecksIcon } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { z } from "zod";

import { FollowUpItem } from "@/app/(app)/follow-ups/follow-up-item";
import { FormField } from "@/components/form-field";
import { PageBody, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { COMMITMENT_STATUS, NOTHING_AUTOMATIC } from "@/lib/improvements";
import {
  listCommitments,
  workspaceMembers,
} from "@/server/improvements/commitments";
import { requireOrg } from "@/server/tenancy";

// Follow-ups (new_features.md 9.3): what agents promised callers, for the team to carry out and mark.

export const metadata: Metadata = { title: "Follow-ups" };

export default function FollowUpsPage({
  searchParams,
}: PageProps<"/follow-ups">) {
  return (
    <>
      <PageHeader title="Follow-ups" />
      <PageBody>
        <div className="flex max-w-4xl flex-col gap-6">
          <p className="text-muted-foreground">{NOTHING_AUTOMATIC}</p>
          <Suspense
            fallback={
              <Skeleton
                role="status"
                aria-label="Loading follow-ups"
                className="h-40 rounded-xl"
              />
            }
          >
            <FollowUps searchParams={searchParams} />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function FollowUps({
  searchParams,
}: Pick<PageProps<"/follow-ups">, "searchParams">) {
  const { status } = z
    .object({
      status: z.enum(["open", "done", "failed"]).optional().catch(undefined),
    })
    .parse(await searchParams);
  const scope = await requireOrg();
  const [list, members] = await Promise.all([
    listCommitments(scope, { status }),
    workspaceMembers(scope),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <form className="flex flex-wrap items-end gap-3">
        <div className="w-full sm:w-48">
          <FormField id="status" label="Status">
            {(control) => (
              <NativeSelect
                {...control}
                name="status"
                defaultValue={status ?? ""}
                className="w-full"
              >
                <NativeSelectOption value="">All</NativeSelectOption>
                {Object.entries(COMMITMENT_STATUS).map(([key, label]) => (
                  <NativeSelectOption key={key} value={key}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>
      {list.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListChecksIcon />
            </EmptyMedia>
            <EmptyTitle>No follow-ups</EmptyTitle>
            <EmptyDescription>
              When an agent promises a caller something (a quotation, a
              callback, a message on WhatsApp), it appears here after the call
              is analysed.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {list.map((row) => (
            <FollowUpItem
              key={row.commitment.id}
              row={row}
              members={members}
              showCall
            />
          ))}
        </ul>
      )}
    </div>
  );
}
