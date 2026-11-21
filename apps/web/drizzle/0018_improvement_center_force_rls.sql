-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "call_analyses" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "recommendations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "call_commitments" FORCE ROW LEVEL SECURITY;
