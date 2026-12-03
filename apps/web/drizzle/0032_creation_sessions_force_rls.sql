-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "creation_sessions" FORCE ROW LEVEL SECURITY;
