ALTER TABLE "integration_credentials" DROP CONSTRAINT "integration_credentials_kind_known";--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_kind_known" CHECK ("integration_credentials"."credential_kind" in ('custom_api_secret','oauth_tokens','static_token'));
