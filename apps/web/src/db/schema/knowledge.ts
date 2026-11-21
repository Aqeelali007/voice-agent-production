import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

import { users } from "./auth";
import { organizationId, orgIsolation } from "./org-scope";

// Business documents and what's learned from them. Files live on disk (DATA_DIR), never in the
// database; the knowledge worker (services/knowledge) fills in text, chunks and facts.

export const DOCUMENT_STATUSES = [
  "queued",
  "processing",
  "ready",
  "failed",
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    fileName: text("file_name").notNull(),
    mediaType: text("media_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(), // path under DATA_DIR, built from ids only
    status: text("status").$type<DocumentStatus>().notNull().default("queued"),
    error: text("error"),
    text: text("text"), // the extracted text, for preview and fact extraction
    pageCount: integer("page_count"),
    ocr: boolean("ocr").notNull().default(false), // whether the text came from OCR
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("documents_org_sha256_unique").on(t.organizationId, t.sha256),
    check(
      "documents_status_known",
      sql`${t.status} in ('queued','processing','ready','failed')`,
    ),
    orgIsolation(),
  ],
);

/** Searchable pieces of a document's text, with their embedding (nomic-embed-text via Ollama, 768 dimensions). */
export const knowledgeChunks = pgTable(
  "knowledge_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    page: integer("page"),
    text: text("text").notNull(),
    embedding: vector("embedding", { dimensions: 768 }),
  },
  (t) => [
    index("knowledge_chunks_document_idx").on(t.documentId),
    orgIsolation(),
  ],
);

/** A business fact found in a document, with the quote it came from. */
export const knowledgeFacts = pgTable(
  "knowledge_facts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // product, price, policy, faq, hours, contact, delivery, other
    subject: text("subject").notNull(), // what it's about, e.g. "19 kg cylinder"
    value: text("value").notNull(), // what the document says, e.g. "₹1,850"
    quote: text("quote").notNull(), // the source sentence, word for word
    page: integer("page"),
    status: text("status")
      .$type<"found" | "confirmed" | "rejected">()
      .notNull()
      .default("found"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("knowledge_facts_org_kind_subject_idx").on(
      t.organizationId,
      t.kind,
      t.subject,
    ),
    check(
      "knowledge_facts_status_known",
      sql`${t.status} in ('found','confirmed','rejected')`,
    ),
    orgIsolation(),
  ],
);

/**
 * Work for the knowledge worker. Deliberately without row-level security: the worker must find
 * work across organizations, so these rows hold ids only, never document content. The worker then
 * processes each document inside its own organization's RLS scope.
 */
export const documentJobs = pgTable(
  "document_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id").notNull(),
    status: text("status")
      .$type<"queued" | "running" | "done" | "failed">()
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("document_jobs_status_idx").on(t.status, t.createdAt)],
);
