CREATE TABLE "creation_sessions" (
	"organization_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"id" uuid NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"status" text NOT NULL,
	"type" text,
	"description" text NOT NULL,
	"language" text,
	"run_id" uuid NOT NULL,
	"run_started_at" timestamp with time zone NOT NULL,
	"error" text,
	"response" jsonb,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"prompt_edit" text,
	"prompt_base" text,
	"agent_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creation_sessions_organization_id_created_by_id_pk" PRIMARY KEY("organization_id","created_by","id"),
	CONSTRAINT "creation_sessions_status_known" CHECK ("creation_sessions"."status" in ('generating','failed','ready','created')),
	CONSTRAINT "creation_sessions_created_with_agent" CHECK (("creation_sessions"."status" = 'created') = ("creation_sessions"."agent_id" is not null)),
	CONSTRAINT "creation_sessions_response_kept" CHECK (("creation_sessions"."status" in ('ready','created')) = ("creation_sessions"."response" is not null))
);
--> statement-breakpoint
ALTER TABLE "creation_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "creation_sessions" ADD CONSTRAINT "creation_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creation_sessions" ADD CONSTRAINT "creation_sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "org_isolation" ON "creation_sessions" AS PERMISSIVE FOR ALL TO public USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);