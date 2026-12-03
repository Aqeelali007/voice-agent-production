import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";
import type { ExecutionSummary } from "@/server/integrations/history";

const STATUS: Record<ExecutionSummary["status"], string> = {
  success: "Succeeded",
  failed: "Failed",
  rejected: "Rejected",
  in_progress: "Pending",
  unknown: "Unknown outcome",
};

/** Sanitized actions the agents ran through an integration; calls and agents link only while they exist. */
export function ExecutionHistory({ rows }: { rows: ExecutionSummary[] }) {
  if (rows.length === 0)
    return (
      <p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
        No actions have run yet.
      </p>
    );
  return (
    <ul className="divide-y rounded-lg border">
      {rows.map((row) => (
        <li key={row.id} className="grid min-w-0 gap-1 p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                row.status === "success"
                  ? "success"
                  : row.status === "in_progress" || row.status === "unknown"
                    ? "warning"
                    : "destructive"
              }
            >
              {STATUS[row.status]}
            </Badge>
            <span className="font-medium">{row.actionId}</span>
            <span className="text-muted-foreground">
              {formatDateTime(row.startedAt)}
              {row.durationMs !== null && ` · ${row.durationMs} ms`}
              {row.retryCount > 0 && ` · ${row.retryCount} retries`}
            </span>
          </div>
          <p className="text-muted-foreground wrap-break-word">
            {row.agentId ? (
              <Link href={`/agents/${row.agentId}`} className="underline">
                {row.agentName}
              </Link>
            ) : (
              "Deleted agent"
            )}
            {" · "}
            {row.callId ? (
              <Link href={`/calls/${row.callId}`} className="underline">
                Call
              </Link>
            ) : (
              "Deleted call"
            )}
            {row.providerReference && ` · ${row.providerReference}`}
          </p>
          {row.diagnostic && (
            <p className="font-mono text-xs wrap-break-word text-muted-foreground">
              {row.diagnostic}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}
