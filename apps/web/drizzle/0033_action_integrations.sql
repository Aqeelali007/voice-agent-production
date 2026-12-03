CREATE TABLE "agent_action_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"action_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"revocation_reason" text,
	CONSTRAINT "agent_action_grants_action_nonempty" CHECK (length(trim("agent_action_grants"."action_id")) > 0),
	CONSTRAINT "agent_action_grants_revocation_complete" CHECK ("agent_action_grants"."revoked_at" is null or ("agent_action_grants"."enabled" = false and "agent_action_grants"."revocation_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "agent_action_grants" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_action_grants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "integration_executions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"action_id" text NOT NULL,
	"action_version" text NOT NULL,
	"agent_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"call_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"duration_ms" integer,
	"retry_count" integer DEFAULT 0 NOT NULL,
	"provider_reference" text,
	"diagnostic_code" text,
	"diagnostic_summary" text,
	CONSTRAINT "integration_executions_status_known" CHECK ("integration_executions"."status" in ('in_progress','success','failed','rejected','unknown')),
	CONSTRAINT "integration_executions_payload_hash_sha256" CHECK ("integration_executions"."payload_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "integration_executions_duration_nonnegative" CHECK ("integration_executions"."duration_ms" is null or "integration_executions"."duration_ms" >= 0),
	CONSTRAINT "integration_executions_retries_nonnegative" CHECK ("integration_executions"."retry_count" >= 0),
	CONSTRAINT "integration_executions_diagnostic_bounded" CHECK ("integration_executions"."diagnostic_summary" is null or length("integration_executions"."diagnostic_summary") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "integration_executions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_executions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD COLUMN "credential_kind" text DEFAULT 'custom_api_secret' NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD COLUMN "credential_state" text DEFAULT 'ready' NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "provider" text DEFAULT 'custom_api' NOT NULL;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "connection_status" text DEFAULT 'connected' NOT NULL;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "provider_account_id" text;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "granted_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "connection_settings" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "last_connection_check_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "connection_error_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_versions_org_agent_id_unique" ON "agent_versions" USING btree ("organization_id","agent_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "agents_org_id_unique" ON "agents" USING btree ("organization_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "integrations_org_id_provider_unique" ON "integrations" USING btree ("organization_id","id","provider");--> statement-breakpoint
ALTER TABLE "agent_action_grants" ADD CONSTRAINT "agent_action_grants_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_grants" ADD CONSTRAINT "agent_action_grants_org_agent_fk" FOREIGN KEY ("organization_id","agent_id") REFERENCES "public"."agents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_grants" ADD CONSTRAINT "agent_action_grants_org_agent_version_fk" FOREIGN KEY ("organization_id","agent_id","agent_version_id") REFERENCES "public"."agent_versions"("organization_id","agent_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_action_grants" ADD CONSTRAINT "agent_action_grants_org_integration_provider_fk" FOREIGN KEY ("organization_id","integration_id","provider") REFERENCES "public"."integrations"("organization_id","id","provider") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integration_executions" ADD CONSTRAINT "integration_executions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_action_grants_assignment_unique" ON "agent_action_grants" USING btree ("organization_id","agent_id","agent_version_id","integration_id","provider","action_id");--> statement-breakpoint
CREATE INDEX "agent_action_grants_agent_version_idx" ON "agent_action_grants" USING btree ("organization_id","agent_id","agent_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_executions_org_idempotency_unique" ON "integration_executions" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "integration_executions_org_started_idx" ON "integration_executions" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE INDEX "integration_executions_connection_idx" ON "integration_executions" USING btree ("organization_id","integration_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "integrations_org_native_provider_unique" ON "integrations" USING btree ("organization_id","provider") WHERE "integrations"."provider" <> 'custom_api';--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_kind_known" CHECK ("integration_credentials"."credential_kind" in ('custom_api_secret','oauth_tokens'));--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_state_known" CHECK ("integration_credentials"."credential_state" in ('ready','missing','expired','revoked','invalid'));--> statement-breakpoint
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_connection_status_known" CHECK ("integrations"."connection_status" in ('connected','disconnected','needs_reconnect','error'));--> statement-breakpoint
CREATE POLICY "org_isolation" ON "agent_action_grants" AS PERMISSIVE FOR ALL TO public USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "org_isolation" ON "integration_executions" AS PERMISSIVE FOR ALL TO public USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint

-- Validate current relationships without foreign keys so execution history survives later deletion.
CREATE FUNCTION "validate_integration_execution_relationships"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "integrations"
    WHERE id = NEW.integration_id
      AND organization_id = NEW.organization_id
      AND provider = NEW.provider
  ) THEN
    RAISE EXCEPTION 'integration % and provider % do not belong to organization %',
      NEW.integration_id, NEW.provider, NEW.organization_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "agent_versions"
    JOIN "agents" ON "agents".id = "agent_versions".agent_id
      AND "agents".organization_id = "agent_versions".organization_id
    WHERE "agent_versions".id = NEW.agent_version_id
      AND "agent_versions".agent_id = NEW.agent_id
      AND "agent_versions".organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'agent version % does not belong to agent % in organization %',
      NEW.agent_version_id, NEW.agent_id, NEW.organization_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "calls"
    WHERE id = NEW.call_id
      AND organization_id = NEW.organization_id
      AND agent_id = NEW.agent_id
      AND version_id = NEW.agent_version_id
  ) THEN
    RAISE EXCEPTION 'call % does not belong to agent version % in organization %',
      NEW.call_id, NEW.agent_version_id, NEW.organization_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END
$$;--> statement-breakpoint

CREATE TRIGGER "integration_executions_validate_relationships_insert"
BEFORE INSERT ON "integration_executions"
FOR EACH ROW EXECUTE FUNCTION "validate_integration_execution_relationships"();--> statement-breakpoint

CREATE TRIGGER "integration_executions_validate_relationships_update"
BEFORE UPDATE ON "integration_executions"
FOR EACH ROW
WHEN (
  NEW."organization_id" IS DISTINCT FROM OLD."organization_id"
  OR NEW."integration_id" IS DISTINCT FROM OLD."integration_id"
  OR NEW."provider" IS DISTINCT FROM OLD."provider"
  OR NEW."agent_id" IS DISTINCT FROM OLD."agent_id"
  OR NEW."agent_version_id" IS DISTINCT FROM OLD."agent_version_id"
  OR NEW."call_id" IS DISTINCT FROM OLD."call_id"
)
EXECUTE FUNCTION "validate_integration_execution_relationships"();