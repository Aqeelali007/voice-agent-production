CREATE FUNCTION "protect_agent_action_grant_assignment"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
    OR NEW."agent_id" IS DISTINCT FROM OLD."agent_id"
    OR NEW."agent_version_id" IS DISTINCT FROM OLD."agent_version_id"
    OR NEW."integration_id" IS DISTINCT FROM OLD."integration_id"
    OR NEW."provider" IS DISTINCT FROM OLD."provider"
    OR NEW."action_id" IS DISTINCT FROM OLD."action_id"
    OR NEW."granted_at" IS DISTINCT FROM OLD."granted_at"
  THEN
    RAISE EXCEPTION 'agent action grant assignment is immutable'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD."enabled" IS DISTINCT FROM true
    OR OLD."revoked_at" IS NOT NULL
    OR NEW."enabled" IS DISTINCT FROM false
    OR NEW."revoked_at" IS NULL
    OR length(trim(coalesce(NEW."revocation_reason", ''))) = 0
  THEN
    RAISE EXCEPTION 'agent action grant can only be revoked once'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER "agent_action_grants_immutable_update"
BEFORE UPDATE ON "agent_action_grants"
FOR EACH ROW EXECUTE FUNCTION "protect_agent_action_grant_assignment"();
--> statement-breakpoint

CREATE FUNCTION "protect_agent_action_grant_delete"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public."organizations" AS organization
    JOIN public."agents" AS agent
      ON agent."organization_id" = organization."id"
    JOIN public."agent_versions" AS version
      ON version."organization_id" = agent."organization_id"
      AND version."agent_id" = agent."id"
    JOIN public."integrations" AS integration
      ON integration."organization_id" = organization."id"
    WHERE organization."id" = OLD."organization_id"
      AND agent."id" = OLD."agent_id"
      AND version."id" = OLD."agent_version_id"
      AND integration."id" = OLD."integration_id"
      AND integration."provider" = OLD."provider"
  ) THEN
    RAISE EXCEPTION 'agent action grants can only be deleted by an owner cascade'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN OLD;
END
$$;--> statement-breakpoint

CREATE TRIGGER "agent_action_grants_immutable_delete"
BEFORE DELETE ON "agent_action_grants"
FOR EACH ROW EXECUTE FUNCTION "protect_agent_action_grant_delete"();
