import { createHash } from "node:crypto";

import type { AgentSpec, Tool } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { cache } from "react";
import { z } from "zod";

import {
  agentActionGrants,
  agents,
  agentVersions,
  integrationCredentials,
  integrations,
  phoneNumbers,
} from "@/db/schema";
import { listProblems } from "@/lib/flow/problems";
import { canonical } from "@/lib/versions";
import { voiceProblem } from "@/lib/voice-settings";
import { audit, getAgent, lockDraft, transition } from "@/server/agents/agents";
import {
  type AgentStatus,
  nextStatus,
  STATUS_INFO,
} from "@/server/agents/lifecycle";
import { getIntegrationAction } from "@/server/integrations/catalog";
import { listIntegrations } from "@/server/integrations/integrations";
import { googleSheetsConnectionSettingsAreValid } from "@/server/integrations/providers/google-sheets";
import { whatsappSettingsAreValid } from "@/server/integrations/providers/whatsapp";
import { zohoRegionSettings } from "@/server/integrations/providers/zoho-regions";
import { listDocuments } from "@/server/knowledge/documents";
import {
  RUNTIME_HELP,
  runtimeConfigured,
  runtimeProblem,
} from "@/server/runtime/session";
import { type OrgScope, type Tx, withOrg } from "@/server/tenancy";
import { ownCartesiaVoices } from "@/server/voice-library/cartesia";
import { canManage } from "@/server/workspace";

// Approval (SPEC-platform.md, "Agent lifecycle"): check every part of the draft → freeze it (hash, approver,
// time) → set the agent up → health check → OFFLINE. Approval never puts an agent online. A later version is
// approved the same way while the agent isn't taking calls, and then becomes the deployed one.

export const PHONE_AGENT_MANAGERS_ONLY =
  "This agent has a phone number, so only the workspace's owners and admins can approve it, put it online or " +
  "change its version: it places and transfers real calls on the workspace's Vobiz account.";

/**
 * Why this person can't approve the agent, put it online or change its version: undefined unless the agent has a
 * phone number and they aren't an owner or admin. (A version's hand-off number is dialled on the workspace's Vobiz
 * account, so what an agent with a number runs is the managers' decision.) The one place this rule lives.
 */
export async function phoneAgentProblem(scope: OrgScope, agentId: string) {
  if (canManage(scope)) return undefined;
  return (await withOrg(scope.organizationId, (tx) => hasNumber(tx, agentId)))
    ? PHONE_AGENT_MANAGERS_ONLY
    : undefined;
}

const hasNumber = (tx: Tx, agentId: string) =>
  tx
    .select({ id: phoneNumbers.id })
    .from(phoneNumbers)
    .where(eq(phoneNumbers.agentId, agentId))
    .then((rows) => rows.length > 0);

/** Where a problem gets fixed; the review page links each problem there. */
export type ApprovalPart =
  "design" | "flow" | "voice" | "knowledge" | "tools" | "runtime";
export type ApprovalProblem = { part: ApprovalPart; text: string };

type Found = NonNullable<Awaited<ReturnType<typeof getAgent>>>;
type ListedIntegration = Awaited<ReturnType<typeof listIntegrations>>[number];
type CredentialState = Pick<
  typeof integrationCredentials.$inferSelect,
  "integrationId" | "credentialKind" | "credentialState"
>;
type ApprovalIntegration = ListedIntegration & {
  credential?: CredentialState;
};
type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
};

/** The hash an approved version is frozen with: stored in agent_versions.spec_hash, so it must never change. */
export const specHash = (spec: AgentSpec) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(spec)))
    .digest("hex");

async function credentialStates(scope: OrgScope) {
  return withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        integrationId: integrationCredentials.integrationId,
        credentialKind: integrationCredentials.credentialKind,
        credentialState: integrationCredentials.credentialState,
      })
      .from(integrationCredentials),
  );
}

function withCredentials(
  connections: ListedIntegration[],
  credentials: CredentialState[],
): ApprovalIntegration[] {
  return connections.map((connection) => ({
    ...connection,
    credential: credentials.find(
      (credential) => credential.integrationId === connection.id,
    ),
  }));
}

function staticInputFields(provider: string) {
  if (provider === "google_calendar") return ["calendarId"] as const;
  if (provider === "google_sheets")
    return ["spreadsheetId", "sheetName"] as const;
  if (provider === "whatsapp") return ["templateName", "languageCode"] as const;
  return [] as const;
}

function requiredInputProblem(
  catalog: JsonSchema,
  caller: JsonSchema,
  fields: readonly string[],
  path: string[] = [],
): string | undefined {
  for (const field of catalog.required ?? []) {
    if (path.length === 0 && fields.includes(field)) continue;
    const child = catalog.properties?.[field];
    const callerChild = caller.properties?.[field];
    if (!caller.required?.includes(field) || !callerChild)
      return [...path, field].join(".");
    const missing: string | undefined =
      child?.type === "object"
        ? requiredInputProblem(child, callerChild, fields, [...path, field])
        : undefined;
    if (missing) return missing;
  }
  return undefined;
}

function nativeToolProblem(
  tool: Tool,
  connections: ApprovalIntegration[],
): ApprovalProblem | undefined {
  if (!tool.integration_id) return undefined;
  const connection = connections.find(
    (candidate) => candidate.id === tool.integration_id,
  );
  if (!connection)
    return tool.action_id
      ? {
          part: "tools",
          text: `“${tool.name}” isn't connected to an available provider action.`,
        }
      : undefined;
  if (connection.provider === "custom_api") {
    if (
      (tool.action_id !== undefined && tool.action_id !== "execute") ||
      tool.connection_required !== undefined ||
      tool.confirmation_mode !== undefined ||
      // A GET API is a lookup, so its tool may say so; nothing else.
      (tool.idempotency_mode !== undefined &&
        !(
          tool.idempotency_mode === "safe_read" && connection.method === "GET"
        )) ||
      tool.risk !== undefined
    )
      return {
        part: "tools",
        text: `“${tool.name}” uses native action metadata with a Custom API connection.`,
      };
    return undefined;
  }

  let action;
  try {
    action = tool.action_id
      ? getIntegrationAction(connection.provider, tool.action_id)
      : undefined;
  } catch {
    action = undefined;
  }
  if (!action)
    return {
      part: "tools",
      text: `“${tool.name}” requests an action that isn't in the trusted provider catalog.`,
    };
  if (action.implementationState !== "implemented")
    return {
      part: "tools",
      text: `“${tool.name}” requests a provider action that isn't available.`,
    };
  if (
    tool.connection_required !== true ||
    tool.confirmation_mode !== action.confirmationPolicy ||
    tool.idempotency_mode !== action.idempotency ||
    tool.risk !== action.risk ||
    !tool.trigger_guidance?.trim()
  )
    return {
      part: "tools",
      text: `“${tool.name}” has action policy metadata that doesn't match the trusted catalog.`,
    };
  if (
    connection.connectionStatus !== "connected" ||
    !connection.providerAccountId
  )
    return {
      part: "tools",
      text: `“${connection.name}” isn't connected and ready for “${tool.name}”.`,
    };
  if (
    connection.credential?.credentialKind !==
      (connection.provider === "whatsapp" ? "static_token" : "oauth_tokens") ||
    connection.credential.credentialState !== "ready"
  )
    return {
      part: "tools",
      text: `“${connection.name}” has no ready provider credential. Reconnect it before approving “${tool.name}”.`,
    };
  if (
    action.requiredScopes.some(
      (scope) => !connection.grantedScopes.includes(scope),
    )
  )
    return {
      part: "tools",
      text: `“${connection.name}” is missing a required permission for “${tool.name}”.`,
    };

  const settings = connection.connectionSettings;
  if (
    (connection.provider === "google_calendar" &&
      (typeof settings.calendarId !== "string" ||
        !settings.calendarId.trim() ||
        settings.calendarId.trim().length > 200)) ||
    (connection.provider === "google_sheets" &&
      !googleSheetsConnectionSettingsAreValid(settings))
  )
    return {
      part: "tools",
      text: `“${connection.name}” has no valid configured provider target for “${tool.name}”. Reconnect or configure it.`,
    };
  if (connection.provider === "whatsapp" && !whatsappSettingsAreValid(settings))
    return {
      part: "tools",
      text: `“${connection.name}” isn't fully set up (template, opt-in and backend) for “${tool.name}”.`,
    };
  if (connection.provider === "zoho_crm") {
    const trusted = zohoRegionSettings(settings.region);
    if (
      !trusted ||
      settings.accountsDomain !== trusted.accountsDomain ||
      settings.apiDomain !== trusted.apiDomain
    )
      return {
        part: "tools",
        text: `“${connection.name}” has invalid provider connection settings for “${tool.name}”.`,
      };
  }

  const staticFields = staticInputFields(connection.provider);
  const caller = tool.input_schema as JsonSchema;
  if (staticFields.some((field) => caller.properties?.[field]))
    return {
      part: "tools",
      text: `“${tool.name}” must keep provider targets in connection settings, not its caller input schema.`,
    };
  const catalog = z.toJSONSchema(action.inputSchema.schema) as JsonSchema;
  const missing = requiredInputProblem(catalog, caller, staticFields);
  if (missing)
    return {
      part: "tools",
      text: `“${tool.name}” input schema is missing required caller field “${missing}”.`,
    };
  return undefined;
}

function nativeAssignments(
  spec: AgentSpec,
  connections: ApprovalIntegration[],
) {
  const assignments = spec.tools
    .filter(
      (tool) =>
        tool.integration_id &&
        // Only a fully ready action gets a grant; the rest are skipped (and refused again at call time).
        !nativeToolProblem(tool, connections) &&
        connections.find(
          (connection) =>
            connection.id === tool.integration_id &&
            connection.provider !== "custom_api",
        ),
    )
    .map((tool) => {
      const connection = connections.find(
        (candidate) => candidate.id === tool.integration_id,
      )!;
      return {
        integrationId: connection.id,
        provider: connection.provider,
        actionId: tool.action_id!,
      };
    });
  return [
    ...new Map(
      assignments.map((assignment) => [
        `${assignment.integrationId}:${assignment.provider}:${assignment.actionId}`,
        assignment,
      ]),
    ).values(),
  ];
}

/**
 * The agent's draft with what it's checked against (the workspace's integrations and documents) and every problem that keeps it from being approved; undefined if nothing is designed yet.
 */
export const reviewDraft = cache(
  async (scope: OrgScope, { agent, versions }: Found) => {
    const version = versions.find((v) => v.id === agent.draftVersionId);
    const spec = version?.spec;
    if (!version || !spec) return undefined;
    const [integrations, documents, credentials] = await Promise.all([
      listIntegrations(scope),
      listDocuments(scope),
      credentialStates(scope),
    ]);
    const connections = withCredentials(integrations, credentials);
    const warnings =
      version.state === "approved" ? [] : toolWarnings(spec, connections);
    const problems: ApprovalProblem[] =
      version.state === "approved"
        ? [
            {
              part: "design",
              text: `Version ${version.number} is approved already.`,
            },
          ]
        : [
            ...listProblems(spec).map((p) => ({
              part: "flow" as const,
              text: p.message,
            })),
            ...partProblems(spec, documents),
          ];
    if (problems.length === 0 && !approvable(agent.status))
      problems.push({
        part: "design",
        text: `An agent that's ${STATUS_INFO[agent.status].label.toLowerCase()} can't be approved.`,
      });
    return { version, spec, integrations, documents, problems, warnings };
  },
); // cache(): see getAgent

/** Taking calls: approving a new version then puts it in use for new calls, without going offline. */
export const live = (status: AgentStatus) =>
  STATUS_INFO[status].group === "online";

const approvable = (status: AgentStatus) =>
  nextStatus(status, "approve") !== undefined || live(status);

/**
 * Why an approved version can't take calls now, or undefined: something it needs changed since it was approved
 * (a document, an integration or its key, the voice), or the voice runtime can't run it (its GET /health).
 */
export async function deploymentProblem(
  scope: OrgScope,
  agentId: string,
  version: { id: string; spec: AgentSpec | null },
) {
  if (!version.spec) return "This version has no design.";
  const documents = await listDocuments(scope);
  const [problem] = partProblems(version.spec, documents);
  return problem?.text ?? (await runtimeProblem(scope, agentId, version.id));
}

/**
 * Heads-up notes, never blockers: actions that aren't connected or ready. The agent tells callers it couldn't
 * do them; the grants and the call-time claim (execute.ts) still refuse anything unready.
 */
function toolWarnings(
  spec: AgentSpec,
  integrations: ApprovalIntegration[],
): ApprovalProblem[] {
  const warnings: ApprovalProblem[] = [];
  const tail = "Until then calls will say it couldn't do that.";
  for (const tool of spec.tools) {
    const to = integrations.find((i) => i.id === tool.integration_id);
    if (!to)
      warnings.push({
        part: "tools",
        text: `The agent can't use “${tool.name}” until it's connected; calls will say it couldn't do that.`,
      });
    else if (
      to.provider === "custom_api" &&
      to.auth !== "none" &&
      !to.hasSecret
    )
      warnings.push({
        part: "tools",
        text: `“${to.name}” has no saved key or token, so the agent can't use “${tool.name}” yet. ${tail}`,
      });
    else {
      const problem = nativeToolProblem(tool, integrations);
      if (problem)
        warnings.push({ part: "tools", text: `${problem.text} ${tail}` });
    }
  }
  return warnings;
}

/** What the version needs from the workspace and the dashboard: its voice, documents and the runtime. */
function partProblems(
  spec: AgentSpec,
  documents: { id: string; fileName: string; status: string }[],
): ApprovalProblem[] {
  const problems: ApprovalProblem[] = [];
  const voice = voiceProblem(
    spec.voice,
    ownCartesiaVoices().map((v) => v.voiceId),
  );
  if (voice) problems.push({ part: "voice", text: voice });
  for (const { document_id } of spec.knowledge_sources) {
    const doc = documents.find((d) => d.id === document_id);
    if (doc?.status !== "ready")
      problems.push({
        part: "knowledge",
        text: !doc
          ? "A document the agent uses was deleted."
          : doc.status === "failed"
            ? `“${doc.fileName}” couldn't be read.`
            : `“${doc.fileName}” isn't ready to search yet.`,
      });
  }
  if (!runtimeConfigured())
    problems.push({ part: "runtime", text: RUNTIME_HELP });
  return problems;
}

/**
 * Approves the agent's draft: checks every part again and asks the voice runtime whether it can run it, then
 * freezes the version (hash, approver, time) and puts it in use. An agent that isn't taking calls is set up and
 * checked once more: OFFLINE, or FAILED with the reason. A live one stays live, and new calls use the new version
 * (calls already in progress keep theirs). Returns an error only when nothing was approved.
 */
export async function approveAgent(
  scope: OrgScope,
  id: string,
): Promise<{ error?: string }> {
  const phone = await phoneAgentProblem(scope, id);
  if (phone) return { error: phone };
  const found = await getAgent(scope, id);
  const reviewed = found && (await reviewDraft(scope, found));
  if (!reviewed) return { error: "Generate the agent with the builder first." };
  const [problem] = reviewed.problems;
  if (problem) return { error: `Not approved: ${problem.text}` };
  const { version } = reviewed;
  const hash = specHash(reviewed.spec);
  const unready = await runtimeProblem(scope, id, version.id);
  if (unready) return { error: `Not approved: ${unready}` };

  const frozen = await withOrg(scope.organizationId, async (tx) => {
    const now = await lockDraft(tx, id);
    // Checked again under the agent's lock: a number assigned meanwhile makes this an owner's or admin's call.
    if (!canManage(scope) && (await hasNumber(tx, id))) return "phone" as const;
    // Approve exactly what was checked: not a draft that was edited (or approved) meanwhile.
    if (
      now?.version.id !== version.id ||
      now.version.state !== "draft" ||
      !now.version.spec ||
      specHash(now.version.spec) !== hash ||
      !approvable(now.agent.status)
    )
      return undefined;
    const [liveConnections, liveCredentials] = await Promise.all([
      tx.select().from(integrations).for("update"),
      tx
        .select({
          integrationId: integrationCredentials.integrationId,
          credentialKind: integrationCredentials.credentialKind,
          credentialState: integrationCredentials.credentialState,
        })
        .from(integrationCredentials)
        .for("update"),
    ]);
    const liveReviewConnections = withCredentials(
      liveConnections.map((connection) => ({
        ...connection,
        hasSecret: liveCredentials.some(
          (credential) => credential.integrationId === connection.id,
        ),
      })),
      liveCredentials,
    );
    await tx
      .update(agentVersions)
      .set({
        state: "approved",
        specHash: hash,
        approvedBy: scope.userId,
        approvedAt: new Date(),
      })
      .where(eq(agentVersions.id, version.id));
    const grants = nativeAssignments(now.version.spec, liveReviewConnections);
    if (grants.length > 0)
      await tx.insert(agentActionGrants).values(
        grants.map((assignment) => ({
          organizationId: scope.organizationId,
          agentId: id,
          agentVersionId: version.id,
          ...assignment,
        })),
      );
    await tx
      .update(agents)
      .set({ deployedVersionId: version.id })
      .where(eq(agents.id, id));
    const { status } = now.agent;
    if (status === "DEGRADED")
      await transition(tx, id, status, "health_passed"); // the new version passed its check
    if (!live(status)) {
      await transition(tx, id, status, "approve");
      await transition(tx, id, "APPROVED", "provision");
    }
    await audit(tx, scope, "agent.approved", id, {
      version: version.number,
      specHash: hash,
    });
    return { live: live(status) };
  });
  if (frozen === "phone") return { error: PHONE_AGENT_MANAGERS_ONLY };
  if (!frozen)
    return {
      error: "The agent changed while it was being approved. Review it again.",
    };
  if (frozen.live) return {};

  // shortcut: setting up prepares nothing yet (browser calls need nothing of their own) and isn't retried, so a
  // dashboard stopped right here leaves the agent PROVISIONING; phone numbers (9.3) get set up here, with a retry.
  const unhealthy = await runtimeProblem(scope, id, version.id);
  await withOrg(scope.organizationId, (tx) =>
    unhealthy
      ? transition(tx, id, "PROVISIONING", "failed", unhealthy)
      : transition(tx, id, "PROVISIONING", "provisioned"),
  );
  return {};
}
