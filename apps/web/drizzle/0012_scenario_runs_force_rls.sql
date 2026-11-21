-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "scenario_runs" FORCE ROW LEVEL SECURITY;
