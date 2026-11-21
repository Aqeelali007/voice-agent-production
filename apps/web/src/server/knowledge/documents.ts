import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { and, desc, eq, sql } from "drizzle-orm";

import {
  documentJobs,
  documents,
  knowledgeChunks,
  knowledgeFacts,
} from "@/db/schema";
import { DATA_DIR } from "@/env";
import { audit } from "@/server/agents/agents";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Uploading business documents. Files are checked by their bytes (never trusting the name or the
// browser's type), stored on disk under ids only, and queued for the knowledge worker.

export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const starts = (bytes: Uint8Array, magic: number[]) =>
  magic.every((b, i) => bytes[i] === b);

/** The document's real type from its bytes (and, for zip-based and text formats, its name). */
export function detectType(
  bytes: Uint8Array,
  fileName: string,
): string | undefined {
  const ext = path.extname(fileName).toLowerCase();
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "application/pdf"; // %PDF-
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, ZIP) && ext === ".docx")
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (starts(bytes, ZIP) && ext === ".xlsx")
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if ((ext === ".txt" || ext === ".csv") && isUtf8Text(bytes))
    return ext === ".csv" ? "text/csv" : "text/plain";
  return undefined;
}

function isUtf8Text(bytes: Uint8Array) {
  if (bytes.includes(0)) return false; // binary
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export type StoreResult =
  { ok: true; id: string; duplicate: boolean } | { ok: false; error: string };

/** Validates, stores and queues one uploaded file for the workspace. */
export async function storeDocument(
  scope: OrgScope,
  file: { name: string; bytes: Uint8Array },
): Promise<StoreResult> {
  const name = path.basename(file.name).slice(0, 200) || "document";
  if (file.bytes.length === 0) return { ok: false, error: `${name} is empty.` };
  if (file.bytes.length > MAX_DOCUMENT_BYTES)
    return { ok: false, error: `${name} is larger than 20 MB.` };
  const mediaType = detectType(file.bytes, name);
  if (!mediaType)
    return {
      ok: false,
      error: `${name} isn't a supported file. Use PDF, PNG, JPG, TXT, CSV, DOCX or XLSX.`,
    };
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");

  return withOrg(scope.organizationId, async (tx) => {
    const [existing] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.sha256, sha256));
    if (existing)
      return { ok: true as const, id: existing.id, duplicate: true };

    const id = crypto.randomUUID();
    const storageKey = path.posix.join("documents", scope.organizationId, id);
    const target = path.join(DATA_DIR, storageKey);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.bytes);
    try {
      await tx.insert(documents).values({
        id,
        organizationId: scope.organizationId,
        fileName: name,
        mediaType,
        sizeBytes: file.bytes.length,
        sha256,
        storageKey,
        createdBy: scope.userId,
      });
      await tx
        .insert(documentJobs)
        .values({ documentId: id, organizationId: scope.organizationId });
      await audit(tx, scope, "document.uploaded", id, { name }, "document");
    } catch (error) {
      await rm(target, { force: true }); // no orphan file if the rows weren't written
      throw error;
    }
    return { ok: true as const, id, duplicate: false };
  });
}

/** The workspace's documents, newest first, with how many facts each produced. */
export function listDocuments(scope: OrgScope) {
  return withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        id: documents.id,
        fileName: documents.fileName,
        mediaType: documents.mediaType,
        sizeBytes: documents.sizeBytes,
        status: documents.status,
        error: documents.error,
        ocr: documents.ocr,
        createdAt: documents.createdAt,
        // Fully qualified on purpose: inside a select field Drizzle prints ${documents.id} as a bare
        // "id", which the subquery would resolve to knowledge_facts.id.
        facts: sql<number>`(select count(*)::int from knowledge_facts f where f.document_id = documents.id and f.status <> 'rejected')`,
      })
      .from(documents)
      .orderBy(desc(documents.createdAt)),
  );
}

/** One document with its facts and chunk count, or undefined if it isn't in this workspace. */
export function getDocument(scope: OrgScope, id: string) {
  return withOrg(scope.organizationId, async (tx) => {
    const [document] = await tx
      .select()
      .from(documents)
      .where(eq(documents.id, id));
    if (!document) return undefined;
    const facts = await tx
      .select()
      .from(knowledgeFacts)
      .where(eq(knowledgeFacts.documentId, id))
      .orderBy(knowledgeFacts.kind, knowledgeFacts.subject);
    const [{ chunks }] = (await tx
      .select({ chunks: sql<number>`count(*)::int` })
      .from(knowledgeChunks)
      .where(eq(knowledgeChunks.documentId, id))) as [{ chunks: number }];
    return { document, facts, chunks };
  });
}

/** Deletes a document, its chunks and facts (cascade), and its file. */
export async function deleteDocument(scope: OrgScope, id: string) {
  const deleted = await withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .delete(documents)
      .where(and(eq(documents.id, id)))
      .returning({
        storageKey: documents.storageKey,
        fileName: documents.fileName,
      });
    if (row)
      await audit(
        tx,
        scope,
        "document.deleted",
        id,
        { name: row.fileName },
        "document",
      );
    return row;
  });
  if (deleted)
    await rm(path.join(DATA_DIR, deleted.storageKey), { force: true });
  return Boolean(deleted);
}
