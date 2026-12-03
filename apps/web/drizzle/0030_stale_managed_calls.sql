-- The daily job (renewDueNumbers) also closes phone calls on platform-supplied lines that are still in progress
-- long after Vobiz's own 4-hour limit (their hang-up callback was lost), so their minutes are charged. Like
-- due_managed_numbers, it returns ids only and sees rows only once infra/postgres/route-phone-number.sql has handed
-- it to the superuser (after all migrations: replacing it later needs its owner).
CREATE FUNCTION "stale_managed_calls"(due_at timestamptz)
RETURNS TABLE (organization_id uuid, call_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  select c.organization_id, c.id from public.calls c
  where c.channel = 'phone'
    and c.status = 'in_progress'
    and c.connected_at <= due_at - interval '4 hours 15 minutes'
    and exists (
      select 1 from public.telephony_accounts a
      where a.organization_id = c.organization_id and a.managed
    )
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "stale_managed_calls"(timestamptz) FROM PUBLIC;
