-- The renewal job also settles purchases left `pending` (a crash, or Vobiz not answering whether it sold the number):
-- after 30 minutes, it asks Vobiz whether our parent account holds the number. Same signature and result, so the
-- function keeps its owner and grants. Replacing needs the function's owner: run every migration (as `app`) before
-- infra/postgres/route-phone-number.sql hands it to the superuser.
CREATE OR REPLACE FUNCTION "due_managed_numbers"(due_at timestamptz)
RETURNS TABLE (organization_id uuid, phone_number_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  select p.organization_id, p.id from public.phone_numbers p
  where p.managed
    and (p.status = 'releasing'
      or (p.status in ('active', 'setup_failed') and p.paid_through <= due_at)
      or (p.status = 'pending' and p.created_at <= due_at - interval '30 minutes'))
  order by p.paid_through nulls first
$$;
