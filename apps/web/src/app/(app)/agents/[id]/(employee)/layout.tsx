import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { restoreVersionAction } from "@/app/(app)/agents/actions";
import { ConfirmDialog } from "@/app/(app)/agents/[id]/_components/confirm-dialog";
import { EmployeeTabs } from "@/app/(app)/agents/[id]/_components/employee-tabs";
import {
  MoreMenu,
  TestCallDialog,
} from "@/app/(app)/agents/[id]/_components/header-actions";
import { ButtonLink } from "@/components/button-link";
import { StatusBadge } from "@/components/status-badge";
import { Avatar } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { changesBetween } from "@/lib/versions";
import { getAgent } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { requireOrg } from "@/server/tenancy";

// The employee (agent) page's frame: its header, the draft banner and the section tabs, around every tab.
// The Test, Review and Builder pages sit outside this group and keep their own headers.

const DOT = {
  muted: "bg-muted-foreground/60",
  good: "bg-success",
  bad: "bg-destructive",
};

export default function EmployeeLayout({
  children,
  params,
}: LayoutProps<"/agents/[id]">) {
  return (
    <div className="flex flex-col lg:h-full">
      <Suspense fallback={<HeaderSkeleton />}>
        <EmployeeHeader params={params} />
      </Suspense>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

async function EmployeeHeader({
  params,
}: Pick<LayoutProps<"/agents/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const found = await getAgent(await requireOrg(), parsed.data);
  if (!found) notFound();
  const { agent, versions, spec, voice, languages } = found;
  const draft = versions.find((v) => v.id === agent.draftVersionId);
  const inUse = versions.find((v) => v.id === agent.deployedVersionId);
  // Unapproved edits on top of the version calls use now.
  const changes =
    draft?.state === "draft" && draft.spec && inUse?.spec && draft !== inUse
      ? changesBetween(inUse.spec, draft.spec)
      : [];
  const meta = [
    spec ? agentTypeLabel(spec.agent.type) : "Not designed yet",
    voice,
    languages.join(", "),
  ].filter(Boolean);

  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-5 md:px-6 md:pt-6">
        <span className="relative shrink-0">
          <Avatar name={agent.name} letters={2} className="size-10 text-sm" />
          <span
            aria-hidden
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-background",
              DOT[STATUS_INFO[agent.status].tone],
            )}
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h1
              title={agent.name}
              className="truncate text-lg leading-snug font-semibold"
            >
              {agent.name}
            </h1>
            <StatusBadge status={agent.status} />
          </div>
          <p className="truncate text-muted-foreground">{meta.join(" · ")}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <ButtonLink href={`/calls?agent=${agent.id}`}>
            View results
          </ButtonLink>
          <ButtonLink href={`/agents/${agent.id}/test`} variant="outline">
            Rehearse
          </ButtonLink>
          <TestCallDialog agentId={agent.id} />
          <MoreMenu agentId={agent.id} />
        </div>
      </header>

      {changes.length > 0 && inUse && (
        <div
          role="region"
          aria-label="Unapproved changes"
          className="mx-4 mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 md:mx-6"
        >
          <p className="min-w-0 flex-1">
            <span className="font-medium">
              {changes.length} change{changes.length === 1 ? "" : "s"} not live
              yet.
            </span>{" "}
            <span className="text-muted-foreground">
              Calls keep using version {inUse.number} until you approve version{" "}
              {draft!.number}.
            </span>
          </p>
          <ButtonLink href={`/agents/${agent.id}/review`} size="sm">
            Apply to live calls
          </ButtonLink>
          <ConfirmDialog
            label="Undo changes"
            title="Undo changes?"
            warning={`The draft goes back to version ${inUse.number}, the one calls use now, and the unapproved changes are dropped.`}
            confirmLabel="Undo changes"
            pendingLabel="Undoing…"
            triggerVariant="outline"
            size="sm"
            action={restoreVersionAction.bind(null, agent.id, inUse.id)}
          />
        </div>
      )}

      <div className="mt-4">
        <EmployeeTabs agentId={agent.id} />
      </div>
    </>
  );
}

function HeaderSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading employee"
      className="flex flex-col gap-4 px-4 pt-5 md:px-6 md:pt-6"
    >
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-md" />
        <div className="grid gap-1.5">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-4 w-72" />
        </div>
      </div>
      <Skeleton className="h-10 w-full" />
    </div>
  );
}
