import type { z } from "zod";

export const INTEGRATION_PROVIDER_IDS = [
  "custom_api",
  "google_calendar",
  "google_sheets",
  "zoho_crm",
  "whatsapp",
] as const;

export const INTEGRATION_CATEGORIES = [
  "Custom API",
  "Calendar and Scheduling",
  "CRM and Lead Management",
  "Messaging",
] as const;

export type IntegrationProviderId = (typeof INTEGRATION_PROVIDER_IDS)[number];
export type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number];
export type IntegrationActionAccess = "read" | "write" | "method_dependent";
export type IntegrationRisk = "low" | "medium" | "high";
export type ConfirmationPolicy = "none" | "caller_confirmation" | "configured";
export type IdempotencyMode =
  "safe_read" | "application_key" | "method_dependent";
export type ImplementationState = "implemented" | "planned";

export interface ActionSchema {
  readonly id: string;
  readonly schema: z.ZodType<unknown>;
}

export interface OfficialSource {
  readonly title: string;
  readonly url: `https://${string}`;
}

export interface IntegrationAction {
  readonly id: string;
  readonly providerId: IntegrationProviderId;
  readonly name: string;
  readonly description: string;
  readonly category: IntegrationCategory;
  readonly inputSchema: ActionSchema;
  readonly outputSchema: ActionSchema;
  readonly requiredScopes: readonly string[];
  readonly normalizedResult: string;
  readonly access: IntegrationActionAccess;
  readonly risk: IntegrationRisk;
  readonly confirmationPolicy: ConfirmationPolicy;
  readonly idempotency: IdempotencyMode;
  readonly implementationState: ImplementationState;
  readonly officialSource: OfficialSource;
}

export interface IntegrationProvider {
  readonly id: IntegrationProviderId;
  readonly name: string;
  readonly description: string;
  readonly category: IntegrationCategory;
  readonly authentication: "custom" | "oauth" | "api_token";
  readonly actions: readonly IntegrationAction[];
}
