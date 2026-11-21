-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
