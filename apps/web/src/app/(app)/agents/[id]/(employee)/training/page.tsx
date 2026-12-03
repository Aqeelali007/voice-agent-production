import { FileTextIcon, LightbulbIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { GetOnlineHint } from "@/app/(app)/agents/[id]/_components/get-online-hint";
import { PromptForm } from "@/app/(app)/agents/[id]/training/prompt-form";
import { RulesEditor } from "@/app/(app)/agents/[id]/training/rules-editor";
import { RecommendationActions } from "@/app/(app)/improvements/recommendation-actions";
import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardRows,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ISSUE_KINDS } from "@/lib/improvements";
import { getAgent } from "@/server/agents/agents";
import {
  listImprovements,
  MIN_CALLS,
} from "@/server/improvements/recommendations";
import { listDocuments } from "@/server/knowledge/documents";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Training" };

export default function TrainingPage({
  params,
}: PageProps<"/agents/[id]/training">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading training"
          className="m-4 h-96 rounded-xl md:m-6"
        />
      }
    >
      <Training params={params} />
    </Suspense>
  );
}

export async function Training({
  params,
}: Pick<PageProps<"/agents/[id]/training">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const scope = await requireOrg();
  const [found, improvements, documents] = await Promise.all([
    getAgent(scope, parsed.data),
    listImprovements(scope, parsed.data),
    listDocuments(scope),
  ]);
  if (!found) notFound();
  const { spec } = found;
  const open = improvements.recommendations.filter(
    (r) => r.status === "open" && !r.snoozed,
  );
  const knowledge = (spec?.knowledge_sources ?? []).map(({ document_id }) =>
    documents.find((d) => d.id === document_id),
  );
  const rules = spec?.guardrails ?? [];

  return (
    <PageBody>
      <GetOnlineHint agentId={id} part="knowledge" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="flex min-w-0 flex-col gap-4">
          {spec?.prompt && (
            <Card>
              <CardHeader>
                <CardTitle>Prompt</CardTitle>
                <CardDescription>
                  The exact text the agent follows on calls, along with its call
                  script. Saving makes a draft you approve before callers hear
                  it. Earlier prompts stay in the version history.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <PromptForm agentId={id} prompt={spec.prompt} />
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle>Rules</CardTitle>
              <CardDescription>
                What the agent must always or never do on a call, on top of its{" "}
                {spec?.prompt && "prompt and "}
                built-in rules. Saving makes a draft you approve before callers
                hear it.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {spec ? (
                <RulesEditor agentId={id} rules={rules} />
              ) : (
                <p className="text-muted-foreground">
                  Rules can be written once the employee is designed. They are
                  written when the agent is created.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>What it knows</CardTitle>
              <span className="text-muted-foreground">
                {knowledge.length} document{knowledge.length === 1 ? "" : "s"}
              </span>
              <CardAction>
                <ButtonLink href="/knowledge" variant="ghost" size="sm">
                  Knowledge
                </ButtonLink>
              </CardAction>
            </CardHeader>
            {knowledge.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <FileTextIcon />
                  </EmptyMedia>
                  <EmptyTitle>No documents attached yet</EmptyTitle>
                  <EmptyDescription>
                    Upload documents on the Knowledge page; the builder attaches
                    every ready document when it generates the employee.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <CardRows>
                {knowledge.map((doc, i) => (
                  <li key={doc?.id ?? i} className="flex items-start gap-3">
                    <Badge variant="secondary">Document</Badge>
                    {doc ? (
                      <span className="min-w-0 flex-1 wrap-break-word">
                        <Link
                          href={`/knowledge/${doc.id}`}
                          className="underline-offset-2 hover:underline"
                        >
                          {doc.fileName}
                        </Link>
                        <span className="text-muted-foreground">
                          {" · "}
                          {doc.status === "ready"
                            ? `${doc.facts} fact${doc.facts === 1 ? "" : "s"}`
                            : doc.status}
                        </span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        A deleted document
                      </span>
                    )}
                  </li>
                ))}
              </CardRows>
            )}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Where it struggled on real calls</CardTitle>
              <CardAction>
                <ButtonLink
                  href={`/improvements?agent=${id}`}
                  variant="ghost"
                  size="sm"
                >
                  All improvements
                </ButtonLink>
              </CardAction>
            </CardHeader>
            {open.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <LightbulbIcon />
                  </EmptyMedia>
                  <EmptyTitle>Nothing to fix right now</EmptyTitle>
                  <EmptyDescription>
                    Phone calls are checked after they end. A problem seen in at
                    least {MIN_CALLS} calls shows up here
                    {improvements.earlySignals.length > 0 &&
                      `; ${improvements.earlySignals.length} early signal${improvements.earlySignals.length === 1 ? " is" : "s are"} being watched`}
                    .
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <CardRows>
                {open.map((r) => {
                  const quote = r.evidence.find((e) => e.quote)?.quote;
                  return (
                    <li key={r.id} className="flex flex-col gap-3">
                      <div className="grid gap-1">
                        <h3
                          id={`${r.id}-title`}
                          className="font-medium wrap-break-word"
                        >
                          {r.title}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {ISSUE_KINDS[r.kind]} · seen in {r.evidence.length} of{" "}
                          {r.analysed} analysed calls
                        </p>
                      </div>
                      {quote && (
                        <p className="wrap-break-word">
                          <span className="text-muted-foreground">
                            A caller said:{" "}
                          </span>
                          “{quote}”
                        </p>
                      )}
                      <p className="wrap-break-word text-muted-foreground">
                        {r.why}
                      </p>
                      <blockquote className="border-l-2 pl-3 wrap-break-word">
                        {r.change.after}
                      </blockquote>
                      <RecommendationActions
                        id={r.id}
                        titleId={`${r.id}-title`}
                        agentId={r.agentId}
                        text={r.change.after}
                        textLabel={
                          r.change.kind === "guardrail"
                            ? "The new rule"
                            : "The new text"
                        }
                        approvable={r.evidence.length >= MIN_CALLS}
                      />
                    </li>
                  );
                })}
              </CardRows>
            )}
          </Card>
        </div>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>How to teach it</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-muted-foreground">
              Upload price lists, FAQs or policies on the Knowledge page, and it
              attaches every ready document. Approving a fix above changes the
              script or adds a rule. Each change makes a draft you approve
              before callers hear it.
            </p>
          </CardContent>
        </Card>
      </div>
    </PageBody>
  );
}
