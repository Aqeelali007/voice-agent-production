-- The daily renewal job (renewDueNumbers, src/server/telephony/numbers.ts) runs before any workspace is known. Like
-- route_phone_number, this answers one question without loosening row-level security: which managed numbers are
-- due (rent unpaid at `due_at`, or waiting to be released), as workspace and row ids only. It sees rows only when its
-- owner bypasses row-level security: infra/postgres/route-phone-number.sql hands it to the superuser.
CREATE FUNCTION "due_managed_numbers"(due_at timestamptz)
RETURNS TABLE (organization_id uuid, phone_number_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  select p.organization_id, p.id from public.phone_numbers p
  where p.managed
    and (p.status = 'releasing' or (p.status in ('active', 'setup_failed') and p.paid_through <= due_at))
  order by p.paid_through
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "due_managed_numbers"(timestamptz) FROM PUBLIC;
