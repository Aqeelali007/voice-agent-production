-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "agents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- An approved version is what live calls run, so it can never change. Only UPDATE is refused:
-- versions are deleted only together with their agent or organization (account deletion).
CREATE FUNCTION "refuse_approved_version_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'approved' THEN
    RAISE EXCEPTION 'agent version % is approved and can''t be changed', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER "agent_versions_frozen_once_approved"
BEFORE UPDATE ON "agent_versions"
FOR EACH ROW EXECUTE FUNCTION "refuse_approved_version_update"();
