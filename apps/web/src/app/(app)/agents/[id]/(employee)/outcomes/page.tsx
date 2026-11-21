import { ClipboardListIcon } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { ButtonLink } from "@/components/button-link";
import { PageBody } from "@/components/page";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getAgent } from "@/server/agents/agents";
import { OUTCOMES } from "@/server/calls/filters";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Outcomes" };

const AFTER = { summary: "Summary", webhook: "Webhook", tool: "Action" };

type Property = { type?: string; description?: string };

export default function OutcomesPage({
  params,
}: PageProps<"/agents/[id]/outcomes">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading outcomes"
          className="m-4 h-96 max-w-4xl rounded-xl md:m-6"
        />
      }
    >
      <Outcomes params={params} />
    </Suspense>
  );
}

async function Outcomes({
  params,
}: Pick<PageProps<"/agents/[id]/outcomes">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const found = await getAgent(await requireOrg(), parsed.data);
  if (!found) notFound();
  const { spec } = found;
  const base = `/agents/${id}`;

  if (!spec)
    return (
      <PageBody>
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ClipboardListIcon />
            </EmptyMedia>
            <EmptyTitle>Not designed yet</EmptyTitle>
            <EmptyDescription>
              Generate the employee with the builder first; it decides what each
              call records.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </PageBody>
    );

  const collected = spec.workflow.nodes.flatMap((node) =>
    (node.fields ?? []).map((field) => ({ ...field, step: node.name })),
  );
  const recorded = Object.entries(
    (spec.outcome_schema.properties as Record<string, Property> | undefined) ??
      {},
  );

  return (
    <PageBody>
      <div className="flex max-w-4xl flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>How calls end</CardTitle>
            <span className="text-muted-foreground">
              Every call gets one of these results.
            </span>
          </CardHeader>
          <div className="flex flex-wrap gap-2 p-4">
            {Object.values(OUTCOMES).map((label) => (
              <Badge key={label} variant="outline">
                {label}
              </Badge>
            ))}
          </div>
          <p className="border-t px-4 py-3 text-muted-foreground">
            Your own outcomes, such as Qualified or Callback, are not available
            yet.
          </p>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>What it captures during the call</CardTitle>
            <CardAction>
              <ButtonLink href={`${base}/flow`} variant="ghost" size="sm">
                Edit in the call script
              </ButtonLink>
            </CardAction>
          </CardHeader>
          {collected.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Field</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Asked in</TableHead>
                  <TableHead>Required</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {collected.map((f, i) => (
                  <TableRow key={`${f.step}-${f.name}-${i}`}>
                    <TableCell>
                      <span className="font-mono text-xs">{f.name}</span>
                      <p className="text-xs text-muted-foreground">
                        {f.description}
                      </p>
                    </TableCell>
                    <TableCell>{f.type}</TableCell>
                    <TableCell>{f.step}</TableCell>
                    <TableCell>{f.required ? "Yes" : "No"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="p-4 text-muted-foreground">
              No step asks the caller for details yet.
            </p>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>What it records at the end</CardTitle>
          </CardHeader>
          {recorded.length ? (
            <CardRows>
              {recorded.map(([name, p]) => (
                <li key={name} className="grid gap-0.5">
                  <span>
                    <span className="font-mono text-xs">{name}</span>
                    {p.type && (
                      <span className="text-muted-foreground"> · {p.type}</span>
                    )}
                  </span>
                  {p.description && (
                    <span className="text-muted-foreground">
                      {p.description}
                    </span>
                  )}
                </li>
              ))}
            </CardRows>
          ) : (
            <p className="p-4 text-muted-foreground">Nothing recorded.</p>
          )}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>After the call</CardTitle>
            <CardAction>
              <ButtonLink href={`${base}/tools`} variant="ghost" size="sm">
                Actions
              </ButtonLink>
            </CardAction>
          </CardHeader>
          {spec.post_call_actions.length ? (
            <CardRows>
              {spec.post_call_actions.map((a, i) => (
                <li key={i} className="flex items-start gap-3">
                  <Badge variant="secondary">{AFTER[a.type]}</Badge>
                  <span className="min-w-0 flex-1 wrap-break-word">
                    {a.description}
                  </span>
                </li>
              ))}
            </CardRows>
          ) : (
            <p className="p-4 text-muted-foreground">
              Nothing happens after the call yet.
            </p>
          )}
          <p className="border-t px-4 py-3 text-muted-foreground">
            Adding your own post-call webhooks here is not available yet: the
            builder sets these from your description.
          </p>
        </Card>
      </div>
    </PageBody>
  );
}
