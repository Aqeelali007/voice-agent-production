ALTER TABLE "phone_numbers" ALTER COLUMN "monthly_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "phone_numbers" ADD COLUMN "assigned_at" timestamp with time zone;