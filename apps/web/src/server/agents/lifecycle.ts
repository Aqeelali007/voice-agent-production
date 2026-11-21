// An agent's status, and the only ways it can change (SPEC-platform.md, "Agent lifecycle").
// The status describes the agent as a whole: designing it the first time, then deploying it.
// Later edits live in a new draft version and don't change the status of a running agent.

export const AGENT_STATUSES = [
  "DRAFT", // created, nothing designed yet
  "CONFIGURING", // the builder or the user is working on the first version
  "READY_FOR_REVIEW", // the draft is complete and valid
  "APPROVED", // the user approved a version
  "PROVISIONING", // runtime resources are being prepared
  "OFFLINE", // ready, not taking calls
  "DEPLOYMENT_PENDING", // activation checks are running
  "ONLINE", // taking calls; health checks passed
  "DEGRADED", // taking calls, but a health check is failing
  "FAILED", // provisioning or activation failed; see the reason
  "ARCHIVED", // removed from the workspace (records are kept)
] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

const TRANSITIONS = {
  start_configuring: { DRAFT: "CONFIGURING" },
  draft_complete: { CONFIGURING: "READY_FOR_REVIEW" },
  edit: { READY_FOR_REVIEW: "CONFIGURING", FAILED: "CONFIGURING" },
  // A later version of an agent that isn't taking calls is approved and set up the same way as the first.
  approve: {
    READY_FOR_REVIEW: "APPROVED",
    OFFLINE: "APPROVED",
    FAILED: "APPROVED",
  },
  provision: { APPROVED: "PROVISIONING" },
  provisioned: { PROVISIONING: "OFFLINE" },
  activate: { OFFLINE: "DEPLOYMENT_PENDING", FAILED: "DEPLOYMENT_PENDING" },
  health_passed: { DEPLOYMENT_PENDING: "ONLINE", DEGRADED: "ONLINE" },
  health_degraded: { ONLINE: "DEGRADED" },
  failed: {
    PROVISIONING: "FAILED",
    DEPLOYMENT_PENDING: "FAILED",
    DEGRADED: "FAILED",
  },
  deactivate: { ONLINE: "OFFLINE", DEGRADED: "OFFLINE", FAILED: "OFFLINE" },
  archive: {
    DRAFT: "ARCHIVED",
    CONFIGURING: "ARCHIVED",
    READY_FOR_REVIEW: "ARCHIVED",
    APPROVED: "ARCHIVED",
    OFFLINE: "ARCHIVED",
    FAILED: "ARCHIVED",
  },
} as const satisfies Record<string, Partial<Record<AgentStatus, AgentStatus>>>;

export type AgentEvent = keyof typeof TRANSITIONS;
export const AGENT_EVENTS = Object.keys(TRANSITIONS) as AgentEvent[];

/** How each status reads in the dashboard, and which Overview count it belongs to. */
export const STATUS_INFO: Record<
  AgentStatus,
  {
    label: string;
    group: "setup" | "offline" | "online" | "archived";
    tone: "muted" | "good" | "bad";
  }
> = {
  DRAFT: { label: "Draft", group: "setup", tone: "muted" },
  CONFIGURING: { label: "Configuring", group: "setup", tone: "muted" },
  READY_FOR_REVIEW: {
    label: "Ready for review",
    group: "setup",
    tone: "muted",
  },
  APPROVED: { label: "Approved", group: "setup", tone: "muted" },
  PROVISIONING: { label: "Setting up", group: "setup", tone: "muted" },
  OFFLINE: { label: "Offline", group: "offline", tone: "muted" },
  DEPLOYMENT_PENDING: {
    label: "Going online",
    group: "offline",
    tone: "muted",
  },
  ONLINE: { label: "Online", group: "online", tone: "good" },
  DEGRADED: { label: "Degraded", group: "online", tone: "bad" },
  FAILED: { label: "Failed", group: "offline", tone: "bad" },
  ARCHIVED: { label: "Deleted", group: "archived", tone: "muted" },
};

/** The status after `event`, or undefined when the event isn't allowed from `status`. */
export function nextStatus(
  status: AgentStatus,
  event: AgentEvent,
): AgentStatus | undefined {
  return (TRANSITIONS[event] as Partial<Record<AgentStatus, AgentStatus>>)[
    status
  ];
}

/** Why an action isn't available, in words for the dashboard; undefined when it is. */
export function blockedReason(
  status: AgentStatus,
  event: "activate" | "archive",
) {
  if (nextStatus(status, event)) return undefined;
  if (event === "archive")
    return status === "ARCHIVED"
      ? "This agent is already deleted."
      : "Take the agent offline before deleting it; live calls are never cut off.";
  if (status === "ONLINE" || status === "DEGRADED")
    return "The agent is already online.";
  if (status === "DEPLOYMENT_PENDING" || status === "PROVISIONING")
    return "Wait for the current setup to finish.";
  return "Review and approve the agent before it can go online.";
}
