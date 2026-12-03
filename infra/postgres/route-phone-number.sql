-- One-time setup for incoming phone calls (telephony, migration 0021) and the daily job for platform-supplied
-- numbers (migrations 0026, 0028, 0030), run as the database superuser AFTER all migrations:
--   docker compose exec -T db psql -U postgres -d voice_agents -f - < infra/postgres/route-phone-number.sql
-- route_phone_number(text), due_managed_numbers(timestamptz) and stale_managed_calls(timestamptz) are SECURITY DEFINER: they find a workspace's rows
-- before any workspace is known, so their owner must bypass row-level security. The migration role `app` doesn't
-- (and shouldn't), so the superuser takes the functions over; `app` may still call them. Safe to run again.
ALTER FUNCTION route_phone_number(text) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION route_phone_number(text) TO app;
ALTER FUNCTION due_managed_numbers(timestamptz) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION due_managed_numbers(timestamptz) TO app;
ALTER FUNCTION stale_managed_calls(timestamptz) OWNER TO postgres;
GRANT EXECUTE ON FUNCTION stale_managed_calls(timestamptz) TO app;
