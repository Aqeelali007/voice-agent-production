import { DEFAULT_HANDOFF } from "@voice/agent-config";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import {
  CallLog,
  type CallLogRow,
} from "@/app/(app)/agents/[id]/_components/call-log";
import { CallNumberForm } from "@/app/(app)/agents/[id]/(employee)/calls/call-number-form";
import { PhoneNumberForm } from "@/app/(app)/agents/[id]/(employee)/calls/phone-number-form";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import { StatTiles } from "@/components/stat-tiles";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatSeconds, languageName } from "@/lib/format";
import { getAgent } from "@/server/agents/agents";
import { STATUS_INFO } from "@/server/agents/lifecycle";
import { callKind, callResult, listCalls } from "@/server/calls/calls";
import { outboundProblem } from "@/server/telephony/outbound";
import { CALL_PRICE_HELP, callPricing } from "@/server/telephony/call-minutes";
import { agentPhoneNumbers } from "@/server/telephony/telephony";
import { requireOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

export const metadata: Metadata = { title: "Answer calls" };

const DAYS = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

export default function AnswerCallsPage({
  params,
}: PageProps<"/agents/[id]/calls">) {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-label="Loading calls"
          className="grid gap-4 p-4 md:p-6"
        >
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      }
    >
      <AnswerCalls params={params} />
    </Suspense>
  );
}

export async function AnswerCalls({
  params,
}: Pick<PageProps<"/agents/[id]/calls">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, calls, phone] = await Promise.all([
    getAgent(scope, parsed.data),
    listCalls(scope, { agent: parsed.data }),
    agentPhoneNumbers(scope, parsed.data),
  ]);
  if (!found) notFound();
  const { spec } = found;
  const base = `/agents/${id}`;

  const rows: CallLogRow[] = calls.map((c) => {
    const seconds = c.endedAt
      ? (c.endedAt.getTime() - c.startedAt.getTime()) / 1000
      : null;
    return {
      id: c.id,
      kind: callKind(c),
      phone: c.channel === "phone",
      result: callResult(c),
      failed: c.status === "failed",
      who: c.channel === "phone" ? null : c.user,
      language: languageName(c.language),
      version: c.version,
      talkTime: seconds === null ? null : formatSeconds(seconds),
      seconds,
      when: formatDateTime(c.startedAt),
      startedAt: c.startedAt.getTime(),
    };
  });
  const total = calls[0]?.matching ?? 0;
  const timed = rows.filter((r) => r.seconds !== null);
  const of = total > calls.length ? `Of the newest ${calls.length}` : undefined;

  const opening = spec?.workflow.nodes.find(
    (n) => (n.type === "greeting" || n.type === "call_start") && n.say,
  )?.say;
  const handoff = spec?.handoff ?? DEFAULT_HANDOFF;
  const inUse = found.versions.find(
    (v) => v.id === found.agent.deployedVersionId,
  );
  const online = STATUS_INFO[found.agent.status].group === "online";

  return (
    <PageBody>
      <StatTiles
        tiles={[
          { label: "Calls", value: total, note: "Phone and test calls" },
          {
            label: "Phone calls",
            value: calls.filter((c) => c.channel === "phone").length,
            note: of,
          },
          {
            label: "Handed to a person",
            value: calls.filter((c) => c.outcome === "handoff").length,
            note: of,
          },
          {
            label: "Average talk time",
            value: timed.length
              ? formatSeconds(
                  timed.reduce((sum, r) => sum + r.seconds!, 0) / timed.length,
                )
              : "–",
            note: of,
          },
        ]}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <Card>
          <CardHeader>
            <CardTitle>When it answers</CardTitle>
          </CardHeader>
          {spec ? (
            <dl className="grid grid-cols-[max-content_1fr_auto] items-start gap-x-6 gap-y-3 p-4">
              <dt className="text-muted-foreground">Greeting</dt>
              <dd className="min-w-0 wrap-break-word">
                {opening ? `“${opening}”` : "Not written yet"}
              </dd>
              <dd>
                <ButtonLink href={`${base}/flow`} variant="ghost" size="sm">
                  Edit
                </ButtonLink>
              </dd>
              <dt className="text-muted-foreground">Hand-off</dt>
              <dd className="min-w-0 wrap-break-word">
                {handoff.enabled ? (
                  <>
                    To {handoff.team ?? "a person"}
                    {handoff.destination && (
                      <span className="font-mono text-xs">
                        {" "}
                        · {handoff.destination}
                      </span>
                    )}
                  </>
                ) : (
                  "Off: it never passes callers to a person"
                )}
              </dd>
              <dd>
                <ButtonLink href={`${base}/settings`} variant="ghost" size="sm">
                  Edit
                </ButtonLink>
              </dd>
              <dt className="text-muted-foreground">Hand-off hours</dt>
              <dd className="min-w-0">
                {handoff.hours.length === 0 ? (
                  "Any time"
                ) : (
                  <ul>
                    {handoff.hours.map((h, i) => (
                      <li key={i}>
                        {h.days.map((d) => DAYS[d]).join(", ")} · {h.opens}–
                        {h.closes}
                      </li>
                    ))}
                    <li className="text-xs text-muted-foreground">
                      {handoff.timezone}
                    </li>
                  </ul>
                )}
              </dd>
            </dl>
          ) : (
            <p className="p-4 text-muted-foreground">
              Design the employee in the builder first.
            </p>
          )}
        </Card>
        <Card className="h-fit">
          <CardHeader>
            <CardTitle>Phone number</CardTitle>
          </CardHeader>
          <div className="grid gap-3 p-4">
            {phone.numbers.length === 0 ? (
              <p className="text-muted-foreground">
                No phone numbers yet. The workspace&apos;s owners and admins can
                get a number on Phone numbers, paid from credits.
              </p>
            ) : (
              <PhoneNumberForm
                agentId={id}
                transfers={
                  phone.inUse
                    ? phone.inUse.transfersTo
                      ? `Version ${phone.inUse.version}, in use, hands calls to a person at ${phone.inUse.transfersTo}.`
                      : `Version ${phone.inUse.version}, in use, doesn't hand calls to a person.`
                    : undefined
                }
                problem={
                  canManage(scope)
                    ? undefined
                    : "Only the workspace's owners and admins can change the agent's number."
                }
                assigned={phone.assigned?.id ?? null}
                numbers={phone.numbers.map((n) => ({
                  id: n.id,
                  number: n.number,
                  provider: n.provider,
                  agent:
                    n.agentId && n.agentId !== id
                      ? (n.agent ?? "another agent")
                      : null,
                }))}
              />
            )}
            <p className="text-xs text-muted-foreground">
              The number answers only while this agent is online, with the
              version in use{inUse ? ` (version ${inUse.number})` : ""}.{" "}
              {online
                ? "It's online now."
                : "It's offline now, so calls to its number are hung up."}
            </p>
            {phone.managed && (
              <p className="text-xs text-muted-foreground">
                {callPricing()?.text ?? CALL_PRICE_HELP}
              </p>
            )}
            {phone.numbers.length === 0 && (
              <ButtonLink
                href="/numbers"
                variant="outline"
                size="sm"
                className="w-fit"
              >
                Open phone numbers
              </ButtonLink>
            )}
          </div>
        </Card>
      </div>

      {phone.numbers.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Call a number</CardTitle>
          </CardHeader>
          <div className="max-w-xl p-4">
            <CallNumberForm
              agentId={id}
              from={phone.assigned?.number ?? null}
              problem={outboundProblem(scope, {
                hasNumber: Boolean(phone.assigned),
                online,
              })}
            />
          </div>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Call log</CardTitle>
        </CardHeader>
        <CallLog rows={rows} />
      </Card>
    </PageBody>
  );
}
