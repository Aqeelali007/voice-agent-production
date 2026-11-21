import { TIME_ZONES } from "@voice/agent-config";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { ConfirmDialog } from "@/app/(app)/agents/[id]/_components/confirm-dialog";
import { VoiceForm } from "@/app/(app)/agents/[id]/voice/voice-form";
import {
  deleteAgentAction,
  deployVersionAction,
  restoreVersionAction,
} from "@/app/(app)/agents/actions";
import { ButtonLink } from "@/components/button-link";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody } from "@/components/page";
import { Card, CardHeader, CardRows, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { agentTypeLabel, formatDateTime } from "@/lib/format";
import { changesBetween } from "@/lib/versions";
import { getAgent } from "@/server/agents/agents";
import { live } from "@/server/agents/approval";
import { getBuilder } from "@/server/builder/builder";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage({
  params,
}: PageProps<"/agents/[id]/settings">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading settings"
          className="m-4 h-96 max-w-3xl rounded-xl md:m-6"
        />
      }
    >
      <Settings params={params} />
    </Suspense>
  );
}

async function Settings({
  params,
}: Pick<PageProps<"/agents/[id]/settings">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, builder] = await Promise.all([
    getAgent(scope, parsed.data),
    getBuilder(scope, parsed.data),
  ]);
  if (!found) notFound();
  const { agent, versions, spec } = found;
  const draft = versions.find((v) => v.id === agent.draftVersionId);
  const inUse = versions.find((v) => v.id === agent.deployedVersionId);
  const isLive = live(agent.status);
  const canSwitch = ["OFFLINE", "FAILED", "ONLINE", "DEGRADED"].includes(
    agent.status,
  );

  return (
    <PageBody>
      <div className="flex max-w-3xl flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>General</CardTitle>
          </CardHeader>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 p-4">
            <dt className="text-muted-foreground">Name</dt>
            <dd>{agent.name}</dd>
            <dt className="text-muted-foreground">Role</dt>
            <dd>{spec ? agentTypeLabel(spec.agent.type) : "Not set yet"}</dd>
            <dt className="text-muted-foreground">Employee ID</dt>
            <dd className="font-mono text-xs leading-5 break-all">
              {agent.id}
            </dd>
          </dl>
        </Card>

        {spec && (
          <section aria-labelledby="on-every-call" className="grid gap-3">
            <h2 id="on-every-call" className="font-semibold">
              On every call
            </h2>
            <VoiceForm
              agentId={agent.id}
              part="calls"
              languages={spec.languages}
              voice={spec.voice}
              speech={spec.speech}
              callLimit={spec.call_limit}
              handoff={spec.handoff}
              timeZones={TIME_ZONES}
            />
          </section>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Version history</CardTitle>
            <span className="text-muted-foreground">
              Every change makes a new draft; approved versions never change.
            </span>
          </CardHeader>
          <CardRows>
            {versions.toReversed().map((v) => {
              const previous = versions.find((p) => p.number === v.number - 1);
              const changes =
                previous?.spec && v.spec
                  ? changesBetween(previous.spec, v.spec)
                  : undefined;
              return (
                <li key={v.id} className="flex flex-col gap-2">
                  <p>
                    <span className="font-medium">Version {v.number}</span>
                    <span className="text-muted-foreground">
                      {" · "}
                      {v.approvedAt
                        ? `approved ${formatDateTime(v.approvedAt)}`
                        : `draft, started ${formatDateTime(v.createdAt)}`}
                      {v.id === agent.deployedVersionId && " · in use"}
                    </span>
                  </p>
                  {changes && changes.length === 0 && (
                    <p className="text-muted-foreground">
                      Same as version {previous!.number}.
                    </p>
                  )}
                  {changes && changes.length > 0 && (
                    <details>
                      <summary className="w-fit cursor-pointer text-muted-foreground">
                        {changes.length} change
                        {changes.length === 1 ? "" : "s"} from version{" "}
                        {previous!.number}
                      </summary>
                      <ul className="list-disc pt-1 pl-5">
                        {changes.map((change, i) => (
                          <li key={i}>{change}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <div className="flex flex-wrap items-start gap-2">
                    {v.state === "approved" &&
                      v.id !== inUse?.id &&
                      canSwitch && (
                        <ConfirmButton
                          variant="default"
                          label={`Use version ${v.number}…`}
                          warning={
                            isLive
                              ? `Put version ${v.number} in use? It's checked first; then new calls use it, and calls in progress finish on version ${inUse?.number}.`
                              : `Put version ${v.number} in use? It's checked first, and the agent goes online with it next time.`
                          }
                          confirmLabel={`Use version ${v.number}`}
                          pendingLabel="Checking…"
                          action={deployVersionAction.bind(
                            null,
                            agent.id,
                            v.id,
                          )}
                        />
                      )}
                    {v.state === "approved" && v.id !== draft?.id && (
                      <ConfirmButton
                        variant="default"
                        label={`Restore version ${v.number}…`}
                        warning={`Make version ${v.number} the draft again${draft?.state === "draft" ? `, replacing the unapproved changes in version ${draft.number}` : ""}? Nothing changes for callers until you approve it.`}
                        confirmLabel="Restore"
                        pendingLabel="Restoring…"
                        action={restoreVersionAction.bind(null, agent.id, v.id)}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </CardRows>
        </Card>

        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Danger zone</CardTitle>
          </CardHeader>
          <CardRows>
            {builder && (
              <li className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Rebuild</p>
                  <p className="text-muted-foreground">
                    Change the description in the AI builder and generate a new
                    draft. Calls keep using the approved version.
                  </p>
                </div>
                <ButtonLink
                  href={`/agents/${agent.id}/builder`}
                  variant="outline"
                >
                  Open the builder
                </ButtonLink>
              </li>
            )}
            <li className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium">Archive</p>
                <p className="text-muted-foreground">
                  Removes it from your workspace. Its versions and call records
                  are kept.
                </p>
              </div>
              <ConfirmDialog
                label="Archive…"
                title={`Archive “${agent.name}”?`}
                warning="It disappears from your workspace and can't take calls. Its versions and call records are kept."
                confirmLabel="Archive"
                pendingLabel="Archiving…"
                action={deleteAgentAction.bind(null, agent.id)}
              />
            </li>
          </CardRows>
        </Card>
      </div>
    </PageBody>
  );
}
