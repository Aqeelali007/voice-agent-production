import { FileTextIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { AutoRefresh } from "@/app/(app)/knowledge/auto-refresh";
import {
  DocumentStatusBadge,
  formatBytes,
} from "@/app/(app)/knowledge/document-status";
import { FactItem } from "@/app/(app)/knowledge/fact-item";
import { UploadDocuments } from "@/app/(app)/knowledge/upload-documents";
import { PageBody, PageHeader } from "@/components/page";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate } from "@/lib/format";
import { listDocuments } from "@/server/knowledge/documents";
import { listFacts } from "@/server/knowledge/facts";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Knowledge base" };

export default function KnowledgePage() {
  return (
    <>
      <PageHeader title="Knowledge base" />
      <PageBody>
        <div className="flex max-w-4xl flex-col gap-6">
          <p className="text-muted-foreground">
            Price lists, menus, policies and FAQs your agents answer from. Each
            document is read, and the facts in it (products, prices, policies)
            are listed with the sentence they came from.
          </p>
          <UploadDocuments />
          <Suspense fallback={null}>
            <Conflicts />
          </Suspense>
          <Suspense
            fallback={
              <Skeleton
                role="status"
                aria-label="Loading documents"
                className="h-40 rounded-xl"
              />
            }
          >
            <DocumentList />
          </Suspense>
        </div>
      </PageBody>
    </>
  );
}

async function DocumentList() {
  const documents = await listDocuments(await requireOrg());
  if (documents.length === 0)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>No documents yet</EmptyTitle>
          <EmptyDescription>
            Upload a price list, menu or policy to get started.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const working = documents.some(
    (d) => d.status === "queued" || d.status === "processing",
  );
  return (
    <>
      <AutoRefresh active={working} />
      <ul className="divide-y rounded-xl border bg-card">
        {documents.map((d) => (
          <li
            key={d.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3"
          >
            <div className="min-w-0 flex-1">
              <Link
                href={`/knowledge/${d.id}`}
                className="block truncate rounded-sm font-medium hover:underline"
              >
                {d.fileName}
              </Link>
              <p className="text-xs text-muted-foreground">
                {formatBytes(d.sizeBytes)} · uploaded {formatDate(d.createdAt)}
                {d.status === "ready" &&
                  ` · ${d.facts} facts${d.ocr ? " · read from scans" : ""}`}
              </p>
              {d.status === "failed" && d.error && (
                <p className="text-destructive">{d.error}</p>
              )}
            </div>
            <DocumentStatusBadge status={d.status} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** Facts that disagree across documents; nothing about them is used until one side is chosen. */
async function Conflicts() {
  const { conflicts } = await listFacts(await requireOrg());
  if (conflicts.length === 0) return null;
  return (
    <section aria-labelledby="conflicts" className="flex flex-col gap-3">
      <div>
        <h2 id="conflicts" className="font-semibold text-destructive">
          {conflicts.length === 1
            ? "1 fact disagrees"
            : `${conflicts.length} facts disagree`}{" "}
          between documents
        </h2>
        <p className="text-muted-foreground">
          Your agents won&apos;t use these until you choose which one is right.
        </p>
      </div>
      {conflicts.map((group) => (
        <ul
          key={group[0]!.id}
          className="divide-y rounded-xl border border-destructive/40 bg-card"
        >
          {group.map((fact) => (
            <FactItem
              key={fact.id}
              fact={fact}
              showDocument
              confirmLabel="Use this one"
            />
          ))}
        </ul>
      ))}
    </section>
  );
}
