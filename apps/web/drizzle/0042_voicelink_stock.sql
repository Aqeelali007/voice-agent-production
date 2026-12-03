-- VoiceLink numbers from our own reseller stock: a flag on those a workspace holds, and the ones given back. The
-- freed table is global (no organization_id, no row-level security) because every workspace may be offered them and
-- it holds nothing of a tenant's: the DID, its number, the old reseller client id and the last price.
CREATE TABLE "voicelink_freed_dids" (
	"did_id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"client_id" text NOT NULL,
	"monthly_paise" bigint NOT NULL,
	"freed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voicelink_freed_dids_priced" CHECK ("voicelink_freed_dids"."monthly_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "voicelink_stock" boolean DEFAULT false NOT NULL;