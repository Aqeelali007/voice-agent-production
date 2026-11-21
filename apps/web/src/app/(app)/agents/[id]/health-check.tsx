"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";

import { checkHealthAction } from "@/app/(app)/agents/actions";
import { Button } from "@/components/ui/button";
import type { AgentStatus } from "@/server/agents/lifecycle";

const EVERY_MS = 60_000;

/**
 * While a live agent's page is open: checks its health now and every minute (src/server/agents/deployments.ts),
 * and refreshes the page when its status changes. Checking calls only the voice runtime, no paid API.
 */
// shortcut: agents nobody is looking at aren't checked; background monitoring and alerts come with 10.3.
export function HealthCheck({
  agentId,
  status,
}: {
  agentId: string;
  status: AgentStatus;
}) {
  const router = useRouter();
  const [checkedAt, setCheckedAt] = useState<string>();
  const [pending, startTransition] = useTransition();

  const check = useCallback(
    () =>
      startTransition(async () => {
        const result = await checkHealthAction(agentId);
        setCheckedAt(new Date().toLocaleTimeString([], { timeStyle: "short" }));
        if (result.status !== status) router.refresh();
      }),
    [agentId, status, router],
  );

  useEffect(() => {
    check();
    const timer = setInterval(check, EVERY_MS);
    return () => clearInterval(timer);
  }, [check]);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" onClick={check} disabled={pending}>
        {pending ? "Checking…" : "Check health"}
      </Button>
      <p className="text-muted-foreground" aria-live="polite">
        {checkedAt && `Checked at ${checkedAt}.`}
      </p>
    </div>
  );
}
