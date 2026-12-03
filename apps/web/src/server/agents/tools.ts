import { DEFAULT_HANDOFF, type Tool } from "@voice/agent-config";
import {
  type ConnectionHealth,
  connectionHealth,
  HEALTH_LABEL,
  integrationSetupComplete,
} from "@/server/integrations/setup";
import { z } from "zod";

import { getAgent, saveDraft } from "@/server/agents/agents";
import type { IntegrationAction } from "@/server/integrations/types";
import {
  getIntegrationAction,
  integrationCatalog,
} from "@/server/integrations/catalog";
import { listIntegrations } from "@/server/integrations/integrations";
import type { OrgScope } from "@/server/tenancy";

const Connections = z.record(z.string(), z.uuid().nullable()); // tool id → integration id, or null
const NativeAction = z.strictObject({
  connectionId: z.uuid(),
  actionId: z.string().min(1).max(100),
  triggerGuidance: z.string().optional(), // omitted → keep the saved text, else the default
});
const ToolChanges = z.strictObject({
  connections: Connections,
  nativeActions: z.array(NativeAction).max(50).optional(), // omitted: keep the draft's native actions
  guidance: z.record(z.string(), z.string()).optional(), // custom tool id → when to use it
});

export const GUIDANCE_MAX = 500;
/** Always appended for caller_confirmation actions so a business can't remove the confirmation step. */
export const CONFIRM_SUFFIX =
  " Read back the details and get the caller's clear yes before using it.";

export function defaultGuidance(description: string) {
  return `Use this action when the caller's request matches: ${description}`;
}

/** The part of a stored guidance the business edits (without the enforced suffix). */
export function editableGuidance(stored: string) {
  return stored.endsWith(CONFIRM_SUFFIX)
    ? stored.slice(0, -CONFIRM_SUFFIX.length)
    : stored;
}

/** Trimmed guidance, or an error message when it is empty or too long. */
function checkGuidance(raw: string): { text: string } | { error: string } {
  const text = editableGuidance(raw.trim()).trim();
  if (!text)
    return { error: "Not saved: say when the agent should do each action." };
  if (text.length > GUIDANCE_MAX)
    return {
      error: `Not saved: "when to do this" must be ${GUIDANCE_MAX} characters or fewer.`,
    };
  return { text };
}

type JsonSchema = {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
};
type ListedIntegration = Awaited<ReturnType<typeof listIntegrations>>[number];

export type NativeActionChoice = {
  id: string;
  connectionId: string;
  actionId: string;
  provider: string;
  connectionLabel: string;
  actionLabel: string;
  description: string;
  access: string;
  risk: string;
  confirms: boolean; // asks the caller to confirm first
};

function staticInputFields(provider: string) {
  if (provider === "google_calendar") return ["calendarId"] as const;
  if (provider === "google_sheets")
    return ["spreadsheetId", "sheetName"] as const;
  if (provider === "whatsapp") return ["templateName", "languageCode"] as const;
  return [] as const;
}

function actionSchema(provider: string, actionId: string): JsonSchema {
  const action = getIntegrationAction(provider, actionId);
  const schema = z.toJSONSchema(action.inputSchema.schema) as JsonSchema;
  const staticFields = new Set<string>(staticInputFields(provider));
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).filter(
        ([field]) => !staticFields.has(field),
      ),
    ),
    required: (schema.required ?? []).filter(
      (field) => !staticFields.has(field),
    ),
  };
}

function connectionIsReady(connection: ListedIntegration) {
  return (
    connection.provider !== "custom_api" && integrationSetupComplete(connection)
  );
}

function nativeTool(
  connection: ListedIntegration,
  action: IntegrationAction,
  guidance: string,
): Tool {
  return {
    id: `native_${connection.provider}_${action.id}`,
    name: action.name,
    description: `${action.description} Uses ${connection.name}.`,
    input_schema: {
      ...actionSchema(connection.provider, action.id),
      type: "object",
    },
    integration_id: connection.id,
    action_id: action.id as Tool["action_id"],
    connection_required: true,
    trigger_guidance:
      guidance +
      (action.confirmationPolicy === "caller_confirmation"
        ? CONFIRM_SUFFIX
        : ""),
    confirmation_mode: action.confirmationPolicy,
    idempotency_mode: action.idempotency,
    risk: action.risk,
  };
}

/** The implemented native actions a connected service can safely expose to this workspace. */
export async function listAssignableNativeActions(
  scope: OrgScope,
): Promise<NativeActionChoice[]> {
  const connections = await listIntegrations(scope);
  return connections.flatMap((connection) => {
    if (!connectionIsReady(connection)) return [];
    const provider = integrationCatalog.find(
      (candidate) => candidate.id === connection.provider,
    );
    if (!provider) return [];
    return provider.actions
      .filter(
        (action) =>
          action.implementationState === "implemented" &&
          action.requiredScopes.every((scope) =>
            connection.grantedScopes.includes(scope),
          ),
      )
      .map((action) => ({
        id: `${connection.id}:${action.id}`,
        connectionId: connection.id,
        actionId: action.id,
        provider: connection.provider,
        connectionLabel: connection.name,
        actionLabel: action.name,
        description: action.description,
        access: action.access,
        risk: action.risk,
        confirms: action.confirmationPolicy === "caller_confirmation",
      }));
  });
}

/** Connects Custom API tools and assigns catalog-owned native actions in the agent's draft. */
export async function connectTools(
  scope: OrgScope,
  id: string,
  input: unknown,
) {
  const current = ToolChanges.safeParse(input);
  const legacy = current.success ? undefined : Connections.safeParse(input);
  if (!current.success && !legacy?.success)
    return {
      error: "Not saved: choose valid connected actions for this agent.",
    };
  const connections: Record<string, string | null> = current.success
    ? current.data.connections
    : legacy!.data!;
  const nativeActions = current.success
    ? current.data.nativeActions
    : undefined;
  const ours = await listIntegrations(scope);
  const byId = new Map(
    ours.map((integration) => [integration.id, integration]),
  );
  if (
    Object.values(connections).some(
      (integrationId) =>
        integrationId && byId.get(integrationId)?.provider !== "custom_api",
    )
  )
    return { error: "Not saved: that integration doesn't exist." };

  const customGuidance = new Map<string, string>();
  for (const [toolId, raw] of Object.entries(
    current.success ? (current.data.guidance ?? {}) : {},
  )) {
    const checked = checkGuidance(raw);
    if ("error" in checked) return checked;
    customGuidance.set(toolId, checked.text);
  }
  const existing = await getAgent(scope, id);
  const savedGuidance = new Map(
    (existing?.spec?.tools ?? []).map((t) => [t.id, t.trigger_guidance ?? ""]),
  );
  for (const [toolId, text] of savedGuidance)
    if (!text) savedGuidance.delete(toolId);

  let assignedNativeTools: Tool[] | undefined;
  if (nativeActions) {
    const keys = new Set<string>();
    assignedNativeTools = [];
    for (const assignment of nativeActions) {
      const key = `${assignment.connectionId}:${assignment.actionId}`;
      if (keys.has(key))
        return { error: "Not saved: an action can only be added once." };
      keys.add(key);
      const connection = byId.get(assignment.connectionId);
      if (!connection)
        return {
          error: "Not saved: that connected service isn't available.",
        };
      let action;
      try {
        action = getIntegrationAction(connection.provider, assignment.actionId);
      } catch {
        return {
          error: "Not saved: that action doesn't match the connected service.",
        };
      }
      if (
        !connectionIsReady(connection) ||
        action.implementationState !== "implemented" ||
        action.requiredScopes.some(
          (required) => !connection.grantedScopes.includes(required),
        )
      )
        return {
          error: "Not saved: that connected service isn't available.",
        };
      const toolId = `native_${connection.provider}_${action.id}`;
      let guidance: string;
      if (assignment.triggerGuidance !== undefined) {
        const checked = checkGuidance(assignment.triggerGuidance);
        if ("error" in checked) return checked;
        guidance = checked.text;
      } else {
        guidance = editableGuidance(
          savedGuidance.get(toolId) ?? defaultGuidance(action.description),
        );
      }
      assignedNativeTools.push(nativeTool(connection, action, guidance));
    }
  }

  return saveDraft(
    scope,
    id,
    (draft) => ({
      tools: [
        ...draft.tools
          .filter((tool) => !tool.action_id)
          .map((tool) =>
            tool.id in connections || customGuidance.has(tool.id)
              ? {
                  ...tool,
                  ...(tool.id in connections && {
                    integration_id: connections[tool.id] ?? null,
                  }),
                  ...(customGuidance.has(tool.id) && {
                    trigger_guidance: customGuidance.get(tool.id),
                  }),
                }
              : tool,
          ),
        ...(assignedNativeTools ??
          draft.tools.filter((tool) => Boolean(tool.action_id))),
      ],
    }),
    "agent.tools_connected",
  );
}

const usable = (connection: ListedIntegration, action: IntegrationAction) =>
  connectionIsReady(connection) &&
  action.implementationState === "implemented" &&
  action.requiredScopes.every((scope) =>
    connection.grantedScopes.includes(scope),
  );

/**
 * Sets which of one connected service's actions are in the agent's DRAFT (never the live version: the owner
 * approves that as before). Every other service's tools and the custom tools stay as they are, and a kept
 * action keeps its saved guidance. An empty list removes the service from the draft.
 */
export async function setIntegrationActions(
  scope: OrgScope,
  agentId: string,
  integrationId: string,
  actionIds: string[],
  onlyIfAbsent = false, // attach: leave a draft that already has some of its actions alone
) {
  const connection = (await listIntegrations(scope)).find(
    (candidate) => candidate.id === integrationId,
  );
  const provider = integrationCatalog.find(
    (candidate) => candidate.id === connection?.provider,
  );
  if (!connection || !provider || provider.id === "custom_api")
    return { error: "Not saved: that connected service isn't available." };
  const chosen = new Set(actionIds);
  const actions = provider.actions.filter((action) => chosen.has(action.id));
  if (actions.length !== chosen.size)
    return {
      error: "Not saved: that action doesn't match the connected service.",
    };
  if (actions.some((action) => !usable(connection, action)))
    return { error: "Not saved: that connected service isn't available." };
  let skipped = false;
  const result = await saveDraft(
    scope,
    agentId,
    (draft) => {
      // Decided under saveDraft's lock, so a concurrent per-action save is never overwritten.
      if (
        onlyIfAbsent &&
        draft.tools.some(
          (tool) => tool.action_id && tool.integration_id === integrationId,
        )
      ) {
        skipped = true;
        return null;
      }
      const saved = new Map(draft.tools.map((tool) => [tool.id, tool]));
      return {
        tools: [
          ...draft.tools.filter(
            (tool) =>
              !(tool.action_id && tool.integration_id === integrationId),
          ),
          ...actions.map((action) =>
            nativeTool(
              connection,
              action,
              editableGuidance(
                saved.get(`native_${connection.provider}_${action.id}`)
                  ?.trigger_guidance || defaultGuidance(action.description),
              ),
            ),
          ),
        ],
      };
    },
    "agent.tools_connected",
  );
  return { ...result, skipped };
}

/**
 * Connecting a service to an agent registers ALL its usable actions as the agent's capabilities in the draft.
 * Does nothing when the draft already has some of its actions (the owner's per-action choices are kept).
 */
export async function attachIntegration(
  scope: OrgScope,
  agentId: string,
  integrationId: string,
) {
  const all = await listAssignableNativeActions(scope);
  const ids = all
    .filter((choice) => choice.connectionId === integrationId)
    .map((choice) => choice.actionId);
  if (!ids.length)
    return { error: "Not saved: that connected service isn't available." };
  const saved = await setIntegrationActions(
    scope,
    agentId,
    integrationId,
    ids,
    true,
  );
  if ("error" in saved) return saved;
  await mapToolsToNative(scope, agentId); // the agent's generic tools that this service covers become its actions
  return { added: !saved.skipped };
}

export type ServiceCapability = {
  actionId: string;
  label: string;
  description: string;
  access: string;
  confirms: boolean;
  enabled: boolean; // in this agent's draft
};
export type AgentService = {
  provider: string;
  name: string;
  description: string;
  connectionId: string | null;
  health: ConnectionHealth;
  healthLabel: string;
  ready: boolean;
  capabilities: ServiceCapability[];
};

/** Each native service once, with its catalog actions as capabilities and this draft's choices. */
export async function listAgentServices(
  scope: OrgScope,
  draftTools: Tool[],
): Promise<AgentService[]> {
  const connections = await listIntegrations(scope);
  return integrationCatalog
    .filter((provider) => provider.id !== "custom_api")
    .map((provider) => {
      const connection = connections.find((c) => c.provider === provider.id);
      const health = connectionHealth(connection);
      return {
        provider: provider.id,
        name: provider.name,
        description: provider.description,
        connectionId: connection?.id ?? null,
        health,
        healthLabel: HEALTH_LABEL[health],
        ready: health === "ready",
        capabilities: provider.actions
          .filter((action) => action.implementationState === "implemented")
          .map((action) => ({
            actionId: action.id,
            label: action.name,
            description: action.description,
            access: action.access,
            confirms: action.confirmationPolicy === "caller_confirmation",
            enabled: draftTools.some(
              (tool) =>
                tool.integration_id === connection?.id &&
                tool.action_id === action.id,
            ),
          })),
      };
    });
}

/** After a service is connected for an agent: adds the workspace's connection for `provider` to the draft. */
export async function attachProvider(
  scope: OrgScope,
  agentId: string,
  provider: string,
) {
  const connection = (await listIntegrations(scope)).find(
    (candidate) => candidate.provider === provider,
  );
  if (!connection) return { error: "That service isn't connected." };
  return attachIntegration(scope, agentId, connection.id);
}

// ---- One set of tools: a generic (AI-written) tool becomes the connected service's native action ----

/** How long a booked appointment lasts when the caller doesn't say; shown to the founder in the action's guidance. */
export const DEFAULT_APPOINTMENT_MINUTES = 30;

const words = (tool: Tool) =>
  `${tool.id} ${tool.name}`.toLowerCase().replace(/[_-]+/g, " ");
const DATE_INPUT = /date|time|start|when|slot|range|day/;

// Deterministic, in this order (so "reschedule" never reads as "schedule"); no AI call. [action, name test, needs a date-like input]
const MATCHERS: Record<string, [string, RegExp, boolean][]> = {
  google_calendar: [
    ["cancel_event", /cancel/, false],
    ["reschedule_event", /re ?schedul|postpone|move|change/, true],
    // A verb that asks for times to offer ("find available slots"), so "check availability" still checks one time.
    [
      "find_free_slots",
      /\b(find|suggest|offer|propos|search|next|alternat|recommend|get|list|show)\w*\b.*(slots?|openings?|(avail\w*|free|open) times?)/,
      false,
    ],
    ["check_availability", /avail|free|slot|open time/, true],
    [
      "list_events",
      /(retriev|look ?up|list|find|view|show|get|check|my|existing|upcoming|status).*(appointment|booking)|(appointment|booking).*(detail|status|lookup)/,
      false,
    ],
    [
      "create_event",
      /(book|creat|schedul|make|add|new|set up).*(appointment|booking|event|meeting|visit)|^(book|schedule)/,
      true,
    ],
  ],
};

/** The native action a generic tool clearly stands for, or undefined when it isn't certain. */
export function matchNativeAction(tool: Tool, provider: string) {
  if (tool.action_id || tool.integration_id) return undefined;
  const text = words(tool);
  const properties = Object.keys(tool.input_schema.properties ?? {});
  for (const [actionId, name, needsDate] of MATCHERS[provider] ?? [])
    if (name.test(text))
      return !needsDate ||
        properties.some((p) => DATE_INPUT.test(p.toLowerCase()))
        ? actionId
        : undefined;
  return undefined;
}

/** What the founder sees in "when to use": the defaults the mapping fills in for the caller-facing inputs. */
function mappedGuidance(action: IntegrationAction, timeZone: string) {
  const base = defaultGuidance(action.description);
  const timed = [
    "check_availability",
    "find_free_slots",
    "create_event",
    "reschedule_event",
  ].includes(action.id);
  const text =
    base +
    (timed
      ? ` Use time zone ${timeZone}. An appointment lasts ${DEFAULT_APPOINTMENT_MINUTES} minutes unless the caller says otherwise (endAt = startAt + that length). Put the caller's name in the summary.`
      : "") +
    " Never ask for the caller's phone number: the call already knows who is calling.";
  return text.slice(0, GUIDANCE_MAX);
}

export type ToolMapping = {
  toolId: string;
  connectionId: string;
  actionId: string;
};

/**
 * Replaces generic tools with native actions in the DRAFT. `picks`: the founder's choices; omitted: every unconnected
 * generic tool that clearly matches a ready connection's action. The native tool takes the generic one's place,
 * every flow step and post-call action that used the old id now uses the new one, and a native tool already in the
 * draft is reused (no duplicate). Running it again changes nothing.
 */
export async function mapToolsToNative(
  scope: OrgScope,
  agentId: string,
  picks?: ToolMapping[],
) {
  const ours = await listIntegrations(scope);
  const ready = ours.filter(connectionIsReady);
  const resolved: {
    toolId: string;
    connection: ListedIntegration;
    action: IntegrationAction;
  }[] = [];
  let message: string | undefined;
  const result = await saveDraft(
    scope,
    agentId,
    (draft) => {
      const requests =
        picks ??
        draft.tools.flatMap((tool) => {
          for (const connection of ready) {
            const actionId = matchNativeAction(tool, connection.provider);
            if (actionId)
              return [
                { toolId: tool.id, connectionId: connection.id, actionId },
              ];
          }
          return [];
        });
      const timeZone = draft.handoff?.timezone ?? DEFAULT_HANDOFF.timezone;
      let tools = draft.tools;
      let nodes = draft.workflow.nodes;
      let after = draft.post_call_actions;
      for (const { toolId, connectionId, actionId } of requests) {
        const generic = tools.find((tool) => tool.id === toolId);
        const connection = ready.find((c) => c.id === connectionId);
        const action = integrationCatalog
          .find((provider) => provider.id === connection?.provider)
          ?.actions.find((candidate) => candidate.id === actionId);
        if (!generic || generic.action_id) continue; // already native, or gone: nothing to do
        if (!connection || !action || !usable(connection, action)) {
          message = "Not saved: that connected service isn't available.";
          continue;
        }
        const nativeId = `native_${connection.provider}_${action.id}`;
        const native =
          tools.find((tool) => tool.id === nativeId) ??
          nativeTool(connection, action, mappedGuidance(action, timeZone));
        tools = [
          ...tools
            .map((tool) => (tool.id === toolId ? native : tool))
            .filter(
              (tool, i, all) => all.findIndex((o) => o.id === tool.id) === i,
            ),
        ];
        const swap = <T extends { tool?: string }>(item: T): T =>
          item.tool === toolId ? { ...item, tool: nativeId } : item;
        nodes = nodes.map(swap);
        after = after.map(swap);
        resolved.push({ toolId, connection, action });
      }
      if (!resolved.length) return message ?? null;
      return {
        tools,
        workflow: { ...draft.workflow, nodes },
        post_call_actions: after,
      };
    },
    "agent.tools_connected",
  );
  return { ...result, mapped: resolved.length };
}
