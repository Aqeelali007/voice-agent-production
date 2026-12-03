CREATE TABLE "telephony_nonces" (
	"organization_id" uuid NOT NULL,
	"nonce" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telephony_nonces_organization_id_nonce_pk" PRIMARY KEY("organization_id","nonce")
);
--> statement-breakpoint
ALTER TABLE "telephony_nonces" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "connected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "telephony_nonces" ADD CONSTRAINT "telephony_nonces_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "telephony_nonces_created_idx" ON "telephony_nonces" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE POLICY "org_isolation" ON "telephony_nonces" AS PERMISSIVE FOR ALL TO public USING (organization_id = nullif(current_setting('app.org_id', true), '')::uuid) WITH CHECK (organization_id = nullif(current_setting('app.org_id', true), '')::uuid);--> statement-breakpoint
-- The app role owns its tables, and owners skip row-level security unless it's forced.
ALTER TABLE "telephony_nonces" FORCE ROW LEVEL SECURITY;