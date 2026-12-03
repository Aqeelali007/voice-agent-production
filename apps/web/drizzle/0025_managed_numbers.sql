ALTER TABLE "phone_numbers" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "monthly_paise" integer;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "paid_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "managed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "kyc_status" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "kyc_session_id" text;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "vobiz_app_id" text;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD CONSTRAINT "phone_numbers_status_known" CHECK ("phone_numbers"."status" in ('active', 'pending', 'setup_failed', 'releasing'));--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD CONSTRAINT "telephony_accounts_kyc_status_known" CHECK ("telephony_accounts"."kyc_status" in ('none', 'pending', 'completed', 'failed'));