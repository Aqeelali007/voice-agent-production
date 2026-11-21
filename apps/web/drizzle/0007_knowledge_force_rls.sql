-- The app role owns its tables, and owners skip row-level security unless it's forced.
-- document_jobs has no RLS on purpose (ids only; see src/db/schema/knowledge.ts).
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_chunks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "knowledge_facts" FORCE ROW LEVEL SECURITY;
