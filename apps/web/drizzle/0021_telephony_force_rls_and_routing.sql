-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "telephony_accounts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "telephony_credentials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "phone_numbers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Inbound routing happens before the workspace is known: Vobiz only tells us the dialed number. This function
-- answers exactly one question (which workspace, number row and agent take this number) without loosening the
-- tables' row-level security. It runs as its owner, so it can see the row only when its owner bypasses
-- row-level security (a superuser, or a role with BYPASSRLS); routingReady() in src/server/telephony checks.
CREATE FUNCTION "route_phone_number"(e164 text)
RETURNS TABLE (organization_id uuid, phone_number_id uuid, agent_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  select p.organization_id, p.id, p.agent_id from public.phone_numbers p where p.number = e164
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "route_phone_number"(text) FROM PUBLIC;
