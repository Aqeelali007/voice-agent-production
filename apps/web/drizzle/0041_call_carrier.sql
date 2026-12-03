ALTER TABLE "calls" ADD COLUMN "carrier" text;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_carrier_known" CHECK ("calls"."carrier" is null or "calls"."carrier" = 'voicelink');