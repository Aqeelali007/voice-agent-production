import { createHash } from "node:crypto";

import type { Tool } from "@voice/agent-config";
import { and, eq } from "drizzle-orm";

import {
  agentActionGrants,
  agentVersions,
  calls,
  integrationCredentials,
  integrationExecutions,
  integrations,
  type IntegrationExecutionStatus,
  type NormalizedIntegrationResult,
} from "@/db/schema";
import { canonical as canonicalVersion } from "@/lib/versions";
import {
  getIntegrationAction,
  normalizeLocalTime,
} from "@/server/integrations/catalog";
import type { Confirmation } from "@/server/integrations/confirmation";
import type { EndpointResult } from "@/server/integrations/http";
import {
  executeGoogleCalendarAction,
  type CalendarActionId,
  type GoogleCalendarReference,
} from "@/server/integrations/providers/google-calendar";
import {
  sendWhatsAppTemplate,
  whatsappSettingsAreValid,
  WhatsAppError,
  type WhatsAppInput,
} from "@/server/integrations/providers/whatsapp";
import { executeGoogleSheetsAction } from "@/server/integrations/providers/google-sheets";
import {
  createZohoCrmLead,
  updateZohoCrmLead,
} from "@/server/integrations/providers/zoho-crm";
import { roleIn } from "@/server/organizations";
import type { Session } from "@/server/runtime/session";
import { rehearsalKey } from "@/server/telephony/caller-key";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

type CustomExecutor = (
  scope: OrgScope,
  integrationId: string,
  input: Record<string, unknown>,
) => Promise<EndpointResult>;

type Execution = typeof integrationExecutions.$inferSelect;

type Intent = {
  readonly provider:
    | "custom_api"
    | "google_calendar"
    | "google_sheets"
    | "zoho_crm"
    | "whatsapp";
  readonly actionId: string;
  readonly actionVersion: string;
  readonly idempotencyKey: string;
  readonly payloadHash: string;
  readonly integrationId: string;
  readonly input: Record<string, unknown>;
  /** Keyed hash of the caller's number from the call row (never from the model); Calendar caller binding. */
  readonly callerKey?: string;
  readonly channel?: "phone";
  readonly trustedConfiguration?: Record<string, unknown>;
  /** The signed tool says it only reads; checked again against the API's method when it runs. */
  readonly safeRead?: boolean;
};

type CachedExecution = {
  hash: string;
  promise: Promise<EndpointResult>;
};

type ApprovedVersion = Pick<
  typeof agentVersions.$inferSelect,
  "state" | "spec" | "specHash" | "approvedBy" | "approvedAt"
>;

const activeExecutions = new Map<string, CachedExecution>();
const CACHE_MS = 5 * 60_000;
const RECONCILE_WAIT_MS = 20_000;
const RECONCILE_INTERVAL_MS = 25;
const STALE_CLAIM_MS = 90_000;
const METHOD_CHANGED =
  "This tool was approved as a read-only lookup, but its API no longer uses GET. Approve the agent again.";
const RESULT_MAX_BYTES = 4000;
const ATTEMPT_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SENSITIVE_KEY =
  /(?:^|_)(?:authorization|cookie|headers?|password|secret|token|api_?key|access_?key|credential)(?:_|$)/i;

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function normalizedObjectKey(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "");
}

export function hasIntactApproval(version: ApprovedVersion): boolean {
  if (
    version.state !== "approved" ||
    !version.spec ||
    !version.specHash ||
    !version.approvedBy ||
    !(version.approvedAt instanceof Date) ||
    !Number.isFinite(version.approvedAt.getTime())
  )
    return false;
  return (
    createHash("sha256")
      .update(JSON.stringify(canonicalVersion(version.spec)))
      .digest("hex") === version.specHash
  );
}

/**
 * A browser rehearsal by an owner or admin (the signed session says so, and the role is checked again now) may run
 * native actions on the unapproved DRAFT it was started on. The draft's own tool list is its grant: draft versions
 * have no grant rows. Connection status, scopes, confirmation and idempotency are enforced as for any call; phone
 * calls never rehearse and always need the approved version.
 */
/** The tester's current role, read before a transaction opens (a second connection inside one can deadlock). */
const testerRole = (session: Session) =>
  session.rehearse === true
    ? roleIn(session.org, session.user)
    : Promise.resolve(undefined);

const isRehearsal = (
  session: Session,
  state: string | undefined,
  role: string | undefined,
) =>
  session.rehearse === true &&
  state === "draft" &&
  role !== undefined &&
  canManage({ userId: session.user, organizationId: session.org, role });

const NOT_APPROVED =
  "This action only runs on the approved agent. Approve the agent first, or test it as a workspace owner or admin.";

function payloadHash(
  tool: Tool,
  input: Record<string, unknown>,
  trustedConfiguration?: Record<string, unknown>,
) {
  const payload = {
    toolId: tool.id,
    integrationId: tool.integration_id,
    actionId: tool.action_id ?? "execute",
    input,
    ...(trustedConfiguration ? { trustedConfiguration } : {}),
  };
  return createHash("sha256").update(canonical(payload)).digest("hex");
}

function withConfiguredTargets(
  provider: Intent["provider"],
  settings: Record<string, unknown>,
  input: Record<string, unknown>,
): { ok: true; input: Record<string, unknown> } | { ok: false; error: string } {
  if (provider === "google_calendar") {
    const calendarId = settings.calendarId;
    return typeof calendarId === "string" && calendarId.trim()
      ? {
          ok: true,
          // Normalized so the payload hash is the same with or without a Z/offset the model may add.
          input: {
            ...input,
            ...Object.fromEntries(
              (["startAt", "endAt"] as const).flatMap((key) => {
                const value = input[key];
                return typeof value === "string"
                  ? [[key, normalizeLocalTime(value)]]
                  : [];
              }),
            ),
            calendarId: calendarId.trim(),
          },
        }
      : {
          ok: false,
          error: "The integration provider target is not configured.",
        };
  }
  if (provider === "google_sheets") {
    const spreadsheetId = settings.spreadsheetId;
    const sheetName = settings.sheetName;
    return typeof spreadsheetId === "string" &&
      spreadsheetId.trim() &&
      typeof sheetName === "string" &&
      sheetName.trim()
      ? {
          ok: true,
          input: {
            ...input,
            spreadsheetId: spreadsheetId.trim(),
            sheetName: sheetName.trim(),
          },
        }
      : {
          ok: false,
          error: "The integration provider target is not configured.",
        };
  }
  if (provider === "whatsapp") {
    const { templateName, languageCode } = settings;
    return whatsappSettingsAreValid(settings)
      ? { ok: true, input: { ...input, templateName, languageCode } }
      : {
          ok: false,
          error: "The integration provider target is not configured.",
        };
  }
  return { ok: true, input };
}

function trustedConfiguration(
  provider: Intent["provider"],
  settings: Record<string, unknown>,
): Record<string, unknown> {
  if (provider === "google_calendar")
    return { calendarId: settings.calendarId };
  if (provider === "google_sheets")
    return {
      spreadsheetId: settings.spreadsheetId,
      sheetName: settings.sheetName,
      range: settings.range,
      columnMapping: settings.columnMapping,
      // Only the owner's own columns add it, so older approvals hash exactly as before.
      ...(settings.columnConfig !== undefined && {
        columnConfig: settings.columnConfig,
      }),
    };
  if (provider === "zoho_crm")
    return {
      region: settings.region,
      accountsDomain: settings.accountsDomain,
      apiDomain: settings.apiDomain,
    };
  if (provider === "whatsapp") {
    // Everything that decides what is sent and where, so a change after approval or claim is caught.
    const keys = [
      "backend",
      "templateName",
      "languageCode",
      "phoneNumberId",
      "customUrl",
      "customAuth",
      "customAuthName",
      "customBody",
      "customMessageIdPath",
      "maxPerHour",
      "optInAttested",
    ];
    return Object.fromEntries(keys.map((key) => [key, settings[key] ?? null]));
  }
  return {};
}

const CREDENTIAL_KIND = (provider: Intent["provider"]) =>
  provider === "whatsapp" ? "static_token" : "oauth_tokens";

function rejected(error: string): EndpointResult {
  return { ok: false, ms: 0, error };
}

function executionCacheKey(
  scope: OrgScope,
  session: Session,
  tool: Tool,
  attemptKey: string,
) {
  return [
    scope.organizationId,
    session.sid,
    session.agent,
    session.version,
    tool.id,
    attemptKey,
  ].join(":");
}

function scheduleExpiry(key: string, expected: CachedExecution) {
  const timeout = setTimeout(() => {
    if (activeExecutions.get(key) === expected) activeExecutions.delete(key);
  }, CACHE_MS);
  timeout.unref?.();
}

function providerReference(
  provider: Intent["provider"],
  value: unknown,
): string | null {
  if (provider === "custom_api") return null;
  if (provider === "google_calendar") {
    const reference = value as GoogleCalendarReference | undefined;
    if (reference?.resourceType === "event")
      return `calendar-event:${reference.resourceId}`.slice(0, 1000);
    if (reference?.resourceType === "freebusy")
      return `calendar:${reference.calendarId}`.slice(0, 1000);
  }
  const row = value as
    { kind?: string; range?: string; leadId?: string } | undefined;
  if (row?.kind === "sheet_row" && row.range)
    return `sheet-row:${row.range}`.slice(0, 1000);
  const message = value as { kind?: string; messageId?: string | null };
  if (message?.kind === "whatsapp_message" && message.messageId)
    return `whatsapp:${message.messageId}`.slice(0, 1000);
  if (row?.kind === "crm_lead" && row.leadId)
    return `crm-lead:${row.leadId}`.slice(0, 1000);
  return null;
}

function terminalResult(execution: Execution): EndpointResult {
  if (execution.normalizedResult)
    return execution.status === "unknown"
      ? { ...execution.normalizedResult, retryable: false }
      : execution.normalizedResult;
  const ms = execution.durationMs ?? 0;
  if (execution.status === "success") return { ok: true, ms };
  if (execution.status === "unknown")
    return {
      ok: false,
      retryable: false,
      ms,
      error: "The action result could not be confirmed and was not repeated.",
    };
  return {
    ok: false,
    ms,
    error:
      execution.status === "rejected"
        ? "The action was rejected."
        : "The action could not be completed.",
  };
}

function unknownResult(ms = 0): EndpointResult {
  return {
    ok: false,
    retryable: false,
    ms,
    error: "The action result could not be confirmed and was not repeated.",
  };
}

export function redact(value: string) {
  return value
    .replace(/\bBearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b(api[-_ ]?key|token|secret|password|authorization|cookie)\b\s*([:=])\s*([^\s,;}]+)/gi,
      "$1$2[REDACTED]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[REDACTED]",
    )
    .slice(0, 4000);
}

function sanitizeValue(
  value: unknown,
  seen = new WeakSet<object>(),
  depth = 0,
): unknown {
  if (typeof value === "string") return redact(value);
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return value;
  if (depth >= 6) return "[REDACTED]";
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[REDACTED]";
    seen.add(value);
    return value
      .slice(0, 50)
      .map((item) => sanitizeValue(item, seen, depth + 1));
  }
  if (typeof value === "object") {
    if (seen.has(value)) return "[REDACTED]";
    seen.add(value);
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 50)
        .map(([key, item]) => [
          key.slice(0, 100),
          SENSITIVE_KEY.test(normalizedObjectKey(key))
            ? "[REDACTED]"
            : sanitizeValue(item, seen, depth + 1),
        ]),
    );
  }
  return "[REDACTED]";
}

function normalizeResult(
  result: EndpointResult,
  confirmation?: Confirmation,
): NormalizedIntegrationResult {
  const normalized: NormalizedIntegrationResult = {
    ok: Boolean(result.ok),
    ms: Number.isFinite(result.ms) ? Math.max(0, Math.round(result.ms)) : 0,
  };
  if (result.retryable !== undefined) normalized.retryable = result.retryable;
  if (Number.isInteger(result.status)) normalized.status = result.status;
  if (result.body !== undefined) normalized.body = sanitizeValue(result.body);
  if (result.error) normalized.error = redact(result.error);
  if (confirmation) normalized.confirmation = confirmation; // history: caller confirmed
  let serialized = JSON.stringify(normalized);
  if (Buffer.byteLength(serialized, "utf8") <= RESULT_MAX_BYTES)
    return normalized;
  if (normalized.body && typeof normalized.body === "object") {
    for (let pass = 0; pass < 3; pass++) {
      const excess = Buffer.byteLength(serialized, "utf8") - RESULT_MAX_BYTES;
      if (!shrinkLargestString(normalized.body, excess + 8)) break;
      serialized = JSON.stringify(normalized);
      if (Buffer.byteLength(serialized, "utf8") <= RESULT_MAX_BYTES)
        return normalized;
    }
  }
  normalized.body = "[Provider result omitted: it exceeded 4 KB.]";
  return normalized;
}

function shrinkLargestString(value: unknown, excess: number): boolean {
  const strings: {
    owner: Record<string, unknown>;
    key: string;
    value: string;
  }[] = [];
  const visit = (current: unknown) => {
    if (current === null || typeof current !== "object") return;
    for (const [key, item] of Object.entries(
      current as Record<string, unknown>,
    )) {
      if (typeof item === "string")
        strings.push({
          owner: current as Record<string, unknown>,
          key,
          value: item,
        });
      else if (typeof item === "object") visit(item);
    }
  };
  visit(value);
  const largest = strings.sort(
    (left, right) => right.value.length - left.value.length,
  )[0];
  if (!largest || largest.value.length <= excess) return false;
  largest.owner[largest.key] = largest.value.slice(0, -excess);
  return true;
}

async function waitForExecution(
  scope: OrgScope,
  idempotencyKey: string,
): Promise<Execution | undefined> {
  const deadline = Date.now() + RECONCILE_WAIT_MS;
  for (;;) {
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationExecutions)
        .where(
          and(
            eq(integrationExecutions.idempotencyKey, idempotencyKey),
            eq(integrationExecutions.organizationId, scope.organizationId),
          ),
        )
        .limit(1),
    );
    if (execution?.status !== "in_progress") return execution;
    if (Date.now() >= deadline) return undefined;
    if (execution.startedAt.getTime() + STALE_CLAIM_MS <= Date.now()) {
      const [reconciled] = await withOrg(scope.organizationId, (tx) =>
        tx
          .update(integrationExecutions)
          .set({
            status: "unknown",
            completedAt: new Date(),
            durationMs: Math.max(0, Date.now() - execution.startedAt.getTime()),
            diagnosticCode: "claim_timed_out",
            diagnosticSummary:
              "The external action outcome was not confirmed and the claim was not repeated.",
            normalizedResult: normalizeResult({
              ok: false,
              retryable: false,
              ms: Math.max(0, Date.now() - execution.startedAt.getTime()),
              error:
                "The action result could not be confirmed and was not repeated.",
            }),
          })
          .where(
            and(
              eq(integrationExecutions.id, execution.id),
              eq(integrationExecutions.status, "in_progress"),
            ),
          )
          .returning(),
      );
      if (reconciled) return reconciled;
      const [current] = await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(integrationExecutions)
          .where(eq(integrationExecutions.id, execution.id))
          .limit(1),
      );
      return current?.status === "in_progress" ? undefined : current;
    }
    await new Promise((resolve) => setTimeout(resolve, RECONCILE_INTERVAL_MS));
  }
}

async function claim(
  scope: OrgScope,
  session: Session,
  tool: Tool,
  input: Record<string, unknown>,
  customInputProblem: string | undefined,
  attemptKey: string,
): Promise<
  | { kind: "claimed"; execution: Execution; intent: Intent }
  | { kind: "existing"; execution: Execution }
  | { kind: "rejected"; error: string }
> {
  if (!ATTEMPT_KEY.test(attemptKey) || attemptKey.length !== 36)
    return {
      kind: "rejected",
      error: "The tool attempt key is invalid.",
    };
  if (scope.organizationId !== session.org || scope.userId !== session.user)
    return {
      kind: "rejected",
      error: "The execution session does not match this workspace.",
    };
  if (!tool.integration_id)
    return {
      kind: "rejected",
      error: `"${tool.name}" isn't connected to an integration.`,
    };

  const role = await testerRole(session);
  return withOrg(scope.organizationId, async (tx) => {
    const [version] = await tx
      .select({
        spec: agentVersions.spec,
        state: agentVersions.state,
        specHash: agentVersions.specHash,
        approvedBy: agentVersions.approvedBy,
        approvedAt: agentVersions.approvedAt,
      })
      .from(agentVersions)
      .where(
        and(
          eq(agentVersions.id, session.version),
          eq(agentVersions.agentId, session.agent),
        ),
      );
    const signedTool = version?.spec?.tools.find(
      (candidate) => candidate.id === tool.id,
    );
    if (!signedTool || canonical(signedTool) !== canonical(tool))
      return {
        kind: "rejected" as const,
        error: "The tool does not belong to this signed agent version.",
      };

    const [call] = await tx
      .select({ id: calls.id, callerKey: calls.callerKey })
      .from(calls)
      .where(
        and(
          eq(calls.id, session.sid),
          eq(calls.agentId, session.agent),
          eq(calls.versionId, session.version),
          eq(calls.organizationId, scope.organizationId),
        ),
      );
    if (!call)
      return {
        kind: "rejected" as const,
        error: "The signed session has no matching call.",
      };

    const [connection] = await tx
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.id, tool.integration_id!),
          eq(integrations.organizationId, scope.organizationId),
        ),
      );
    if (!connection)
      return {
        kind: "rejected" as const,
        error: "This integration doesn't exist.",
      };

    const provider = connection.provider as Intent["provider"];
    // A safe_read tool was approved on a GET API; the API's method may have changed since.
    if (
      provider === "custom_api" &&
      tool.idempotency_mode === "safe_read" &&
      connection.method !== "GET"
    )
      return { kind: "rejected" as const, error: METHOD_CHANGED };
    const actionId =
      provider === "custom_api" ? "execute" : (tool.action_id ?? "");
    const rehearsing = isRehearsal(session, version?.state, role);
    if (
      provider !== "custom_api" &&
      !rehearsing &&
      (!version || !hasIntactApproval(version))
    )
      return { kind: "rejected" as const, error: NOT_APPROVED };
    let action;
    try {
      action = getIntegrationAction(provider, actionId);
    } catch {
      return {
        kind: "rejected" as const,
        error: "The signed tool requests an unknown integration action.",
      };
    }
    const configured = withConfiguredTargets(
      provider,
      connection.connectionSettings,
      input,
    );
    if (!configured.ok)
      return { kind: "rejected" as const, error: configured.error };
    const idempotencyKey = attemptKey;
    const configuration =
      provider === "custom_api"
        ? undefined
        : trustedConfiguration(provider, connection.connectionSettings);
    const hashedConfiguration =
      provider === "google_sheets" ||
      provider === "zoho_crm" ||
      provider === "whatsapp"
        ? configuration
        : undefined;
    const hashedPayload = payloadHash(
      tool,
      configured.input,
      hashedConfiguration,
    );
    const intent: Intent = {
      provider,
      actionId,
      actionVersion: action.inputSchema.id,
      integrationId: connection.id,
      idempotencyKey,
      payloadHash: hashedPayload,
      input: configured.input,
      // A rehearsal's caller is the tester (never the model's say-so); a phone call's is its number's key.
      callerKey: session.rehearse
        ? rehearsalKey(scope.organizationId, session.user)
        : (call.callerKey ?? undefined),
      channel: session.channel,
      trustedConfiguration: configuration,
      safeRead: tool.idempotency_mode === "safe_read",
    };
    const matchesBinding = (execution: Execution) =>
      execution.callId === session.sid &&
      execution.agentId === session.agent &&
      execution.agentVersionId === session.version &&
      execution.integrationId === intent.integrationId &&
      execution.provider === intent.provider &&
      execution.actionId === intent.actionId &&
      execution.actionVersion === intent.actionVersion;
    const [previous] = await tx
      .select()
      .from(integrationExecutions)
      .where(
        and(
          eq(integrationExecutions.idempotencyKey, idempotencyKey),
          eq(integrationExecutions.organizationId, scope.organizationId),
        ),
      )
      .limit(1);
    if (previous) {
      if (!matchesBinding(previous))
        return {
          kind: "rejected" as const,
          error:
            "This idempotency key is already bound to a different session or tool.",
        };
      if (previous.payloadHash !== intent.payloadHash)
        return {
          kind: "rejected" as const,
          error: "This idempotency key was already used with different input.",
        };
      if (provider === "custom_api")
        return { kind: "existing" as const, execution: previous };
    }

    if (connection.connectionStatus !== "connected")
      return {
        kind: "rejected" as const,
        error: "The integration must be connected before this action can run.",
      };

    if (action.implementationState !== "implemented")
      return {
        kind: "rejected" as const,
        error: "The integration action is not available.",
      };
    if (
      provider !== "custom_api" &&
      (tool.connection_required !== true ||
        tool.confirmation_mode !== action.confirmationPolicy ||
        tool.idempotency_mode !== action.idempotency)
    )
      return {
        kind: "rejected" as const,
        error: "The signed action policy is invalid.",
      };
    const parsedInput = action.inputSchema.schema.safeParse(configured.input);
    if (
      !parsedInput.success ||
      (provider === "custom_api" && customInputProblem !== undefined) ||
      (provider === "custom_api" &&
        tool.action_id !== undefined &&
        tool.action_id !== "execute")
    )
      return {
        kind: "rejected" as const,
        error: "The action input is invalid.",
      };

    const [credential] = await tx
      .select()
      .from(integrationCredentials)
      .where(eq(integrationCredentials.integrationId, connection.id));
    if (provider === "custom_api") {
      if (
        connection.auth !== "none" &&
        (!credential ||
          credential.credentialKind !== "custom_api_secret" ||
          credential.credentialState !== "ready")
      )
        return {
          kind: "rejected" as const,
          error: "The integration credential is not ready.",
        };
    } else {
      if (
        !connection.providerAccountId ||
        !credential ||
        credential.credentialKind !== CREDENTIAL_KIND(provider) ||
        credential.credentialState !== "ready"
      )
        return {
          kind: "rejected" as const,
          error: "The integration connection must be reconnected.",
        };
      if (
        action.requiredScopes.some(
          (required) => !connection.grantedScopes.includes(required),
        )
      )
        return {
          kind: "rejected" as const,
          error: "The integration connection is missing a required permission.",
        };
      const [grant] = await tx
        .select()
        .from(agentActionGrants)
        .where(
          and(
            eq(agentActionGrants.agentId, session.agent),
            eq(agentActionGrants.agentVersionId, session.version),
            eq(agentActionGrants.integrationId, connection.id),
            eq(agentActionGrants.provider, provider),
            eq(agentActionGrants.actionId, actionId),
            eq(agentActionGrants.organizationId, scope.organizationId),
          ),
        )
        .limit(1)
        .for("update");
      if (!rehearsing && (!grant?.enabled || grant.revokedAt))
        return {
          kind: "rejected" as const,
          error: "This action is not enabled for the signed agent version.",
        };
    }

    if (previous) return { kind: "existing" as const, execution: previous };

    const [created] = await tx
      .insert(integrationExecutions)
      .values({
        organizationId: scope.organizationId,
        integrationId: intent.integrationId,
        provider: intent.provider,
        actionId: intent.actionId,
        actionVersion: intent.actionVersion,
        agentId: session.agent,
        agentVersionId: session.version,
        callId: session.sid,
        idempotencyKey: intent.idempotencyKey,
        payloadHash: intent.payloadHash,
      })
      .onConflictDoNothing()
      .returning();
    if (created)
      return { kind: "claimed" as const, execution: created, intent };

    const [existing] = await tx
      .select()
      .from(integrationExecutions)
      .where(
        and(
          eq(integrationExecutions.idempotencyKey, intent.idempotencyKey),
          eq(integrationExecutions.organizationId, scope.organizationId),
        ),
      )
      .limit(1);
    if (!existing || !matchesBinding(existing))
      return {
        kind: "rejected" as const,
        error:
          "This idempotency key is already bound to a different session or tool.",
      };
    if (existing.payloadHash !== intent.payloadHash)
      return {
        kind: "rejected" as const,
        error: "This idempotency key was already used with different input.",
      };
    return { kind: "existing" as const, execution: existing };
  });
}

function statusFor(
  result: EndpointResult,
  integrationMethod: "GET" | "POST",
  outcomeUnknown: boolean,
): IntegrationExecutionStatus {
  if (result.ok) return "success";
  if (
    outcomeUnknown ||
    (integrationMethod === "POST" &&
      (!result.status || result.status === 408 || result.status >= 500))
  )
    return "unknown";
  return "failed";
}

async function finish(
  scope: OrgScope,
  id: string,
  status: IntegrationExecutionStatus,
  startedAt: number,
  providerRef: string | null,
  code: string,
  normalizedResult: NormalizedIntegrationResult,
) {
  const [updated] = await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrationExecutions)
      .set({
        status,
        completedAt: new Date(),
        durationMs: Math.max(0, Date.now() - startedAt),
        providerReference: providerRef,
        diagnosticCode: code,
        diagnosticSummary:
          status === "success"
            ? null
            : status === "unknown"
              ? "The external action outcome was not confirmed."
              : "The external action was not completed.",
        normalizedResult,
      })
      .where(
        and(
          eq(integrationExecutions.id, id),
          eq(integrationExecutions.status, "in_progress"),
        ),
      )
      .returning(),
  );
  return updated;
}

async function dispatch(
  scope: OrgScope,
  intent: Intent,
  custom: CustomExecutor,
): Promise<{
  result: EndpointResult;
  status: IntegrationExecutionStatus;
  reference: string | null;
  code: string;
}> {
  const startedAt = Date.now();
  if (intent.provider === "custom_api") {
    const [connection] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select({ method: integrations.method })
        .from(integrations)
        .where(eq(integrations.id, intent.integrationId)),
    );
    if (intent.safeRead && connection?.method !== "GET")
      return {
        result: rejected(METHOD_CHANGED),
        status: "failed",
        reference: null,
        code: "custom_api_method_changed",
      };
    const result = await custom(scope, intent.integrationId, intent.input);
    return {
      result,
      status: statusFor(result, connection?.method ?? "GET", false),
      reference: null,
      code: result.ok ? "completed" : "custom_api_failed",
    };
  }

  const action = getIntegrationAction(intent.provider, intent.actionId);
  const parsed = action.inputSchema.schema.parse(intent.input);
  const metadata = {
    idempotencyKey: intent.idempotencyKey,
  };
  let value: unknown;
  let reference: unknown;
  try {
    if (intent.provider === "google_calendar") {
      const answer = await executeGoogleCalendarAction({
        scope,
        integrationId: intent.integrationId,
        actionId: intent.actionId as CalendarActionId,
        callerKey: intent.callerKey,
        channel: intent.channel,
        input: parsed,
        metadata,
      });
      if (!answer.ok) {
        const result = rejected(answer.error.message);
        return {
          result: { ...result, ms: Date.now() - startedAt },
          status: answer.outcome === "unknown" ? "unknown" : "failed",
          reference: providerReference(intent.provider, answer.reference),
          code: `google_calendar_${answer.error.code}`,
        };
      }
      value = answer.result;
      reference = answer.reference;
    } else if (intent.provider === "google_sheets") {
      value = await executeGoogleSheetsAction(
        scope,
        intent.integrationId,
        intent.actionId,
        parsed,
        // Same trusted caller identity Calendar gets; Sheets only trusts it on a real phone call.
        { metadata, callerKey: intent.callerKey, channel: intent.channel },
      );
      reference = value;
    } else if (intent.provider === "whatsapp") {
      value = await sendWhatsAppTemplate(
        scope,
        intent.integrationId,
        parsed as WhatsAppInput,
      );
      reference = value;
    } else if (intent.actionId === "create_lead") {
      value = await createZohoCrmLead(scope, intent.integrationId, parsed);
      reference = value;
    } else {
      value = await updateZohoCrmLead(scope, intent.integrationId, parsed);
      reference = value;
    }
    const output = action.outputSchema.schema.safeParse(value);
    if (!output.success) {
      return {
        result: rejected("The provider returned an invalid action result."),
        status: action.access === "write" ? "unknown" : "failed",
        reference: null,
        code: "invalid_provider_result",
      };
    }
    return {
      result: {
        ok: true,
        ms: Date.now() - startedAt,
        body: output.data,
      },
      status: "success",
      reference: providerReference(intent.provider, reference),
      code: "completed",
    };
  } catch (error) {
    const classified =
      error !== null &&
      typeof error === "object" &&
      ("outcomeUnknown" in error || "outcome" in error);
    const unknown = Boolean(
      error &&
      typeof error === "object" &&
      ("outcomeUnknown" in error
        ? error.outcomeUnknown === true
        : "outcome" in error && error.outcome === "unknown"),
    );
    return {
      result: {
        ok: false,
        ms: Date.now() - startedAt,
        ...(error instanceof WhatsAppError && error.retryable
          ? { retryable: true }
          : {}),
        error: unknown
          ? "The action result could not be confirmed and was not repeated."
          : error instanceof WhatsAppError
            ? error.message
            : "The integration action could not be completed.",
      },
      status:
        unknown || (!classified && action.access === "write")
          ? "unknown"
          : "failed",
      reference: null,
      code:
        error && typeof error === "object" && "code" in error
          ? String(error.code).slice(0, 100)
          : "adapter_error",
    };
  }
}

/**
 * Rechecks native authorization under the grant-row lock, commits, then dispatches with no
 * connection held: adapters open their own transactions (Google/Zoho token refresh), so holding
 * the lock across the provider call would need two connections per call and deadlock a small pool.
 * A revocation committed before the check wins; one racing an in-flight call lets it finish.
 */
export async function dispatchWithGrantLock(
  scope: OrgScope,
  session: Session,
  intent: Intent,
  custom: CustomExecutor,
): ReturnType<typeof dispatch> {
  const role = await testerRole(session);
  const refused = await withOrg(
    scope.organizationId,
    async (tx): Promise<Awaited<ReturnType<typeof dispatch>> | null> => {
      const [state] = await tx
        .select({ state: agentVersions.state })
        .from(agentVersions)
        .where(eq(agentVersions.id, session.version));
      const rehearsing = isRehearsal(session, state?.state, role);
      // FOR UPDATE waits out an in-progress revocation so the check sees its committed result.
      const [grant] = await tx
        .select()
        .from(agentActionGrants)
        .where(
          and(
            eq(agentActionGrants.organizationId, scope.organizationId),
            eq(agentActionGrants.agentId, session.agent),
            eq(agentActionGrants.agentVersionId, session.version),
            eq(agentActionGrants.integrationId, intent.integrationId),
            eq(agentActionGrants.provider, intent.provider),
            eq(agentActionGrants.actionId, intent.actionId),
          ),
        )
        .limit(1)
        .for("update");
      if (!rehearsing && (!grant?.enabled || grant.revokedAt))
        return {
          result: rejected(
            "This action is not enabled for the signed agent version.",
          ),
          status: "rejected",
          reference: null,
          code: "action_not_enabled",
        };

      const [connection] = await tx
        .select()
        .from(integrations)
        .where(
          and(
            eq(integrations.id, intent.integrationId),
            eq(integrations.organizationId, scope.organizationId),
          ),
        )
        .limit(1);
      if (
        !connection ||
        connection.provider !== intent.provider ||
        connection.connectionStatus !== "connected" ||
        !connection.providerAccountId
      )
        return {
          result: rejected(
            "The integration connection must be connected before this action can run.",
          ),
          status: "rejected",
          reference: null,
          code: "connection_unavailable",
        };

      let action;
      try {
        action = getIntegrationAction(intent.provider, intent.actionId);
      } catch {
        return {
          result: rejected("The integration action is not available."),
          status: "rejected",
          reference: null,
          code: "action_unavailable",
        };
      }
      if (
        action.requiredScopes.some(
          (required) => !connection.grantedScopes.includes(required),
        )
      )
        return {
          result: rejected(
            "The integration connection is missing a required permission.",
          ),
          status: "rejected",
          reference: null,
          code: "insufficient_scope",
        };

      if (
        canonical(
          trustedConfiguration(intent.provider, connection.connectionSettings),
        ) !== canonical(intent.trustedConfiguration)
      )
        return {
          result: rejected(
            "The integration provider target changed before this action could run.",
          ),
          status: "rejected",
          reference: null,
          code: "provider_target_changed",
        };

      const [credential] = await tx
        .select({
          credentialKind: integrationCredentials.credentialKind,
          credentialState: integrationCredentials.credentialState,
        })
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, intent.integrationId))
        .limit(1);
      if (
        credential?.credentialKind !== CREDENTIAL_KIND(intent.provider) ||
        credential.credentialState !== "ready"
      )
        return {
          result: rejected(
            "The integration connection must be reconnected before this action can run.",
          ),
          status: "rejected",
          reference: null,
          code: "credential_unavailable",
        };

      return null;
    },
  );
  return refused ?? dispatch(scope, intent, custom);
}

async function coordinate(
  scope: OrgScope,
  session: Session,
  tool: Tool,
  input: Record<string, unknown>,
  custom: CustomExecutor,
  customInputProblem: string | undefined,
  cacheKey: string,
  attemptKey: string,
  confirmation?: Confirmation,
) {
  const claimed = await claim(
    scope,
    session,
    tool,
    input,
    customInputProblem,
    attemptKey,
  );
  if (claimed.kind === "rejected") {
    activeExecutions.delete(cacheKey);
    return rejected(
      claimed.error === "The action input is invalid." && customInputProblem
        ? customInputProblem
        : claimed.error,
    );
  }
  if (claimed.kind === "existing") {
    const id = claimed.execution.id;
    if (claimed.execution.status !== "in_progress")
      return { ...terminalResult(claimed.execution), executionId: id };
    const reconciled = await waitForExecution(
      scope,
      claimed.execution.idempotencyKey,
    );
    return {
      ...(reconciled ? terminalResult(reconciled) : unknownResult()),
      executionId: id,
    };
  }

  const startedAt = Date.now();
  const dispatched =
    claimed.intent.provider === "custom_api"
      ? await dispatch(scope, claimed.intent, custom)
      : await dispatchWithGrantLock(scope, session, claimed.intent, custom);
  const normalizedResult = normalizeResult(
    dispatched.status === "unknown"
      ? { ...dispatched.result, retryable: false }
      : dispatched.result,
    confirmation,
  );
  try {
    const finished = await finish(
      scope,
      claimed.execution.id,
      dispatched.status,
      startedAt,
      dispatched.reference,
      dispatched.code,
      normalizedResult,
    );
    if (!finished) {
      const [execution] = await withOrg(scope.organizationId, (tx) =>
        tx
          .select()
          .from(integrationExecutions)
          .where(eq(integrationExecutions.id, claimed.execution.id))
          .limit(1),
      );
      if (execution?.status !== "in_progress")
        return {
          ...(execution ? terminalResult(execution) : unknownResult()),
          executionId: claimed.execution.id,
        };
      return { ...unknownResult(), executionId: claimed.execution.id };
    }
  } catch {
    return {
      executionId: claimed.execution.id,
      ok: false,
      retryable: false,
      ms: Date.now() - startedAt,
      error: "The action result could not be recorded and was not repeated.",
    };
  }
  return { ...normalizedResult, executionId: claimed.execution.id };
}

/** One signed-session execution path for Custom API and every registered native adapter. */
export function executeCoordinatedTool(
  scope: OrgScope,
  session: Session,
  tool: Tool,
  input: Record<string, unknown>,
  custom: CustomExecutor,
  customInputProblem?: string,
  attemptKey?: string,
  confirmation?: Confirmation,
): Promise<EndpointResult> {
  if (!attemptKey || !ATTEMPT_KEY.test(attemptKey) || attemptKey.length !== 36)
    return Promise.resolve(rejected("The tool attempt key is invalid."));
  const canonicalAttemptKey = attemptKey.toLowerCase();
  const key = executionCacheKey(scope, session, tool, canonicalAttemptKey);
  const hash = payloadHash(tool, input);
  const active = activeExecutions.get(key);
  if (active && !tool.action_id)
    return active.hash === hash
      ? active.promise
      : Promise.resolve(
          rejected(
            "This idempotency key was already used with different input.",
          ),
        );

  const promise = coordinate(
    scope,
    session,
    tool,
    input,
    custom,
    customInputProblem,
    key,
    canonicalAttemptKey,
    confirmation,
  );
  const entry = { hash, promise };
  activeExecutions.set(key, entry);
  scheduleExpiry(key, entry);
  return promise;
}
