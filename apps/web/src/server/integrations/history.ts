import { and, desc, eq } from "drizzle-orm";

import {
  agents,
  calls,
  integrationExecutions,
  type IntegrationExecutionStatus,
} from "@/db/schema";
import { redact } from "@/server/integrations/execute";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Sanitized execution history, readable by any workspace member. Columns are picked one by one so
// payload hashes, idempotency keys and the stored provider body can never reach a page.

export type ExecutionSummary = {
  id: string;
  startedAt: Date;
  provider: string;
  actionId: string;
  status: IntegrationExecutionStatus;
  durationMs: number | null;
  retryCount: number;
  providerReference: string | null;
  diagnostic: string | null;
  agentId: string | null; // null: the agent no longer exists, so there is nothing to link
  agentName: string | null;
  callId: string | null; // null: the call no longer exists
};

const safe = (value: string | null | undefined) =>
  value ? redact(value).slice(0, 300) : null;

export async function listExecutions(
  scope: OrgScope,
  filter: { integrationId?: string; callId?: string },
  limit = 50,
): Promise<ExecutionSummary[]> {
  const rows = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        id: integrationExecutions.id,
        startedAt: integrationExecutions.startedAt,
        provider: integrationExecutions.provider,
        actionId: integrationExecutions.actionId,
        status: integrationExecutions.status,
        durationMs: integrationExecutions.durationMs,
        retryCount: integrationExecutions.retryCount,
        providerReference: integrationExecutions.providerReference,
        diagnosticSummary: integrationExecutions.diagnosticSummary,
        diagnosticCode: integrationExecutions.diagnosticCode,
        resultError: integrationExecutions.normalizedResult,
        agentId: agents.id,
        agentName: agents.name,
        callId: calls.id,
      })
      .from(integrationExecutions)
      .leftJoin(
        agents,
        and(
          eq(agents.id, integrationExecutions.agentId),
          eq(agents.organizationId, integrationExecutions.organizationId),
        ),
      )
      .leftJoin(
        calls,
        and(
          eq(calls.id, integrationExecutions.callId),
          eq(calls.organizationId, integrationExecutions.organizationId),
        ),
      )
      .where(
        and(
          eq(integrationExecutions.organizationId, scope.organizationId),
          filter.integrationId
            ? eq(integrationExecutions.integrationId, filter.integrationId)
            : undefined,
          filter.callId
            ? eq(integrationExecutions.callId, filter.callId)
            : undefined,
        ),
      )
      .orderBy(desc(integrationExecutions.startedAt))
      .limit(limit),
  );
  return rows.map((row) => ({
    id: row.id,
    startedAt: row.startedAt,
    provider: row.provider,
    actionId: row.actionId,
    status: row.status,
    durationMs: row.durationMs,
    retryCount: row.retryCount,
    providerReference: safe(row.providerReference),
    diagnostic: safe(
      row.diagnosticSummary ?? row.resultError?.error ?? row.diagnosticCode,
    ),
    agentId: row.agentId,
    agentName: row.agentName,
    callId: row.callId,
  }));
}
