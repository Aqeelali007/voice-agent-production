-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "credit_balances" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "credit_orders" FORCE ROW LEVEL SECURITY;
