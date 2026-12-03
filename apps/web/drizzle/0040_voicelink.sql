-- VoiceLink as a second telephony provider (accounts, numbers, KYC, billing). On the account: VoiceLink's KYC step
-- label, the email its client was opened with, and the number picked but not bought yet (authId holds the client id).
-- On a number: its provider and VoiceLink's DID and order ids. No KYC data is ever stored.
ALTER TABLE "telephony_accounts" DROP CONSTRAINT "telephony_accounts_provider_known";--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "provider" text DEFAULT 'vobiz' NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "voicelink_did_id" text;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "voicelink_order_id" text;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "kyc_step" text;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "account_email" text;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "picked_did_id" text;--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD COLUMN "picked_number" text;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD CONSTRAINT "phone_numbers_provider_known" CHECK ("phone_numbers"."provider" in ('vobiz', 'voicelink'));--> statement-breakpoint
ALTER TABLE "telephony_accounts" ADD CONSTRAINT "telephony_accounts_provider_known" CHECK ("telephony_accounts"."provider" in ('vobiz', 'voicelink'));
