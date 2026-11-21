-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "workspace_settings" FORCE ROW LEVEL SECURITY;
