"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import {
  attachServiceAction,
  setServiceActionsAction,
} from "@/app/(app)/agents/[id]/tools/actions";
import { RoleSelect } from "@/app/(app)/agents/[id]/tools/role-select";
import { ButtonLink } from "@/components/button-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AgentService } from "@/server/agents/tools";

const VARIANT = {
  ready: "success",
  needs_setup: "warning",
  needs_reconnect: "warning",
  error: "warning",
  disconnected: "secondary",
  not_connected: "secondary",
} as const;

const DRAFT_NOTE =
  "Added to this agent's draft. Approve the draft to use it on calls.";

/**
 * One connected service with its actions as capabilities. Connecting registers all of them for this agent's
 * draft; the checkboxes only narrow what the agent may do. Status comes from the same server check the
 * Integrations page and the runtime use.
 */
export function ServiceCard({
  agentId,
  service,
  canManage,
}: {
  agentId: string;
  service: AgentService;
  canManage: boolean;
}) {
  const [enabled, setEnabled] = useState(
    () =>
      new Set(
        service.capabilities.filter((c) => c.enabled).map((c) => c.actionId),
      ),
  );
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [pending, start] = useTransition();
  const { connectionId, health, ready } = service;
  const attached = enabled.size > 0;
  const connectHref = `/integrations/connect/${service.provider}?agent=${agentId}`;

  const save = (next: Set<string>) =>
    start(async () => {
      if (!connectionId) return;
      const outcome = await setServiceActionsAction(agentId, connectionId, [
        ...next,
      ]);
      if (outcome.error) setMessage({ text: outcome.error, error: true });
      else {
        setEnabled(next);
        setMessage({
          text: next.size ? DRAFT_NOTE : "Removed from this agent.",
        });
      }
    });

  const add = () =>
    start(async () => {
      if (!connectionId) return;
      const outcome = await attachServiceAction(agentId, connectionId);
      if (outcome.error) setMessage({ text: outcome.error, error: true });
      else {
        setEnabled(new Set(service.capabilities.map((c) => c.actionId)));
        setMessage({ text: DRAFT_NOTE });
      }
    });

  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-0.5">
          <span className="font-medium">{service.name}</span>
          <span className="text-muted-foreground">{service.description}</span>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={VARIANT[health]}>{service.healthLabel}</Badge>
          {ready && !attached && canManage && (
            <Button size="sm" onClick={add} disabled={pending}>
              Add to this agent
            </Button>
          )}
          {!ready && canManage && (
            <ButtonLink href={connectHref} size="sm">
              {health === "not_connected" ? "Connect" : "Fix connection"}
            </ButtonLink>
          )}
          {ready && (
            <Link
              href={`/integrations/connect/${service.provider}`}
              className="text-sm underline underline-offset-2"
            >
              Manage
            </Link>
          )}
        </div>
      </div>
      <ul className="grid gap-1.5" aria-label={`${service.name} capabilities`}>
        {service.capabilities.map((c) => (
          <li key={c.actionId} className="flex items-start gap-2">
            {ready && attached ? (
              <input
                id={`cap-${service.provider}-${c.actionId}`}
                type="checkbox"
                className="mt-1"
                checked={enabled.has(c.actionId)}
                disabled={pending || !canManage}
                onChange={(e) => {
                  const next = new Set(enabled);
                  if (e.target.checked) next.add(c.actionId);
                  else next.delete(c.actionId);
                  save(next);
                }}
              />
            ) : (
              <span
                aria-hidden
                className="mt-1 size-3.5 shrink-0 text-muted-foreground"
              >
                ·
              </span>
            )}
            <div className="grid gap-1">
            <label
              htmlFor={`cap-${service.provider}-${c.actionId}`}
              className="grid gap-0.5"
            >
              <span>
                {c.label}
                {c.confirms && (
                  <span className="text-muted-foreground">
                    {" "}
                    · asks the caller to confirm
                  </span>
                )}
              </span>
              <span className="text-xs text-muted-foreground">
                {c.description}
              </span>
            </label>
              {enabled.has(c.actionId) && (
                <RoleSelect
                  agentId={agentId}
                  toolId={c.toolId}
                  role={c.role}
                  isDefault={!c.roleSet}
                  allowCustom
                  customText={c.customGuidance}
                  disabled={!canManage}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {!ready && health !== "not_connected" && (
        <p className="text-sm text-warning">
          Actions can&apos;t run on calls until this is fixed, even if already
          approved.
        </p>
      )}
      <p
        role="status"
        className={
          message?.error ? "text-destructive" : "text-muted-foreground"
        }
      >
        {message?.text}
      </p>
    </li>
  );
}
