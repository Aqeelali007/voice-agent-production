import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { deleteDocumentAction } from "@/app/(app)/knowledge/actions";
import { AutoRefresh } from "@/app/(app)/knowledge/auto-refresh";
import {
  DocumentStatusBadge,
  formatBytes,
} from "@/app/(app)/knowledge/document-status";
import { FactItem } from "@/app/(app)/knowledge/fact-item";
import { ConfirmButton } from "@/components/confirm-button";
import { PageBody, PageHeader } from "@/components/page";
import { Section } from "@/components/section";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime } from "@/lib/format";
import { getDocument } from "@/server/knowledge/documents";
import { requireOrg } from "@/server/tenancy";

export const metadata: Metadata = { title: "Document" };

const PREVIEW_CHARS = 6000;

export default function DocumentPage({ params }: PageProps<"/knowledge/[id]">) {
  return (
    <Suspense
      fallback={
        <Skeleton
          role="status"
          aria-label="Loading document"
          className="m-4 h-96 rounded-xl md:m-6"
        />
      }
    >
      <Document params={params} />
    </Suspense>
  );
}

async function Document({
  params,
}: Pick<PageProps<"/knowledge/[id]">, "params">) {
  const { id } = await params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) notFound();
  const found = await getDocument(await requireOrg(), parsed.data);
  if (!found) notFound();
  const { document: d, facts, chunks } = found;
  const text = d.text ?? "";

  return (
    <>
      <AutoRefresh
        active={d.status === "queued" || d.status === "processing"}
      />
      <PageHeader title={d.fileName}>
        <DocumentStatusBadge status={d.status} />
      </PageHeader>
      <PageBody>
        <div className="flex max-w-4xl flex-col gap-8">
          <p className="text-muted-foreground">
            {formatBytes(d.sizeBytes)} · uploaded {formatDateTime(d.createdAt)}
            {d.pageCount ? ` · ${d.pageCount} pages` : ""}
            {d.ocr ? " · read from scanned pages" : ""}
            {d.status === "ready" ? ` · ${chunks} searchable passages` : ""}
          </p>
          {d.status === "failed" && (
            <p role="alert" className="text-destructive">
              {d.error}
            </p>
          )}

          <Section
            title="Facts found"
            description="What the agent may say, each with the sentence it came from."
          >
            {facts.length === 0 ? (
              <p className="text-muted-foreground">
                {d.status === "ready"
                  ? "No business facts were found in this document."
                  : "Facts appear once the document has been read."}
              </p>
            ) : (
              <ul className="divide-y rounded-xl border bg-card">
                {facts.map((f) => (
                  <FactItem
                    key={f.id}
                    fact={{ ...f, documentId: d.id, documentName: d.fileName }}
                  />
                ))}
              </ul>
            )}
          </Section>

          <Section title="Text" description="What was read from the document.">
            {text ? (
              <pre className="max-h-[32rem] overflow-auto rounded-xl border bg-card p-4 font-sans whitespace-pre-wrap">
                {text.slice(0, PREVIEW_CHARS)}
                {text.length > PREVIEW_CHARS &&
                  `\n\n… ${text.length - PREVIEW_CHARS} more characters`}
              </pre>
            ) : (
              <p className="text-muted-foreground">Not read yet.</p>
            )}
          </Section>

          <Section
            title="Delete document"
            description="Removes the file, its text and its facts."
          >
            <ConfirmButton
              label="Delete document…"
              warning={`Delete “${d.fileName}”? Agents stop using what it says. This can't be undone.`}
              confirmLabel="Delete document"
              pendingLabel="Deleting…"
              action={deleteDocumentAction.bind(null, d.id)}
            />
          </Section>
        </div>
      </PageBody>
    </>
  );
}
