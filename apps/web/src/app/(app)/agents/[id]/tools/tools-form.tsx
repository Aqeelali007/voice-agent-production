"use client";

import { type Tool, toolRole } from "@voice/agent-config";
import { useState, useTransition } from "react";

import {
  connectToolsAction,
  mapToolsAction,
} from "@/app/(app)/agents/[id]/tools/actions";
import { RoleSelect } from "@/app/(app)/agents/[id]/tools/role-select";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export type IntegrationChoice = { id: string; label: string };
/** A connected service's action a generic tool can become, e.g. "Google Calendar · Book an appointment". */
export type NativeChoice = {
  connectionId: string;
  actionId: string;
  label: string;
};
const NATIVE = "native:";

const NOT_CONNECTED = "";
const GUIDANCE_MAX = 500; // mirrors the server limit in server/agents/tools.ts
const EXAMPLE =
  "When the caller asks for something this API can look up or do.";

/** The agent's Custom API tools, and the saved API each one calls (native services are in ServiceCard). */
export function ToolsForm({
  agentId,
  tools,
  integrations,
  nativeChoices = [],
}: {
  agentId: string;
  tools: Tool[];
  integrations: IntegrationChoice[];
  nativeChoices?: NativeChoice[];
}) {
  const customTools = tools.filter((t) => !t.action_id);
  const [connections, setConnections] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      customTools.map((t) => [t.id, t.integration_id ?? NOT_CONNECTED]),
    ),
  );
  const [guidance, setGuidance] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      customTools.map((t) => [t.id, t.trigger_guidance ?? t.description]),
    ),
  );
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const known = new Set(integrations.map((i) => i.id));

  const setWhen = (key: string, value: string) => {
    setGuidance((g) => ({ ...g, [key]: value }));
    setMessage(undefined);
  };
  const missing = (key: string) => !guidance[key]?.trim();

  const match = () =>
    startSaving(async () => {
      const outcome = await mapToolsAction(agentId);
      setMessage(
        outcome.error
          ? { text: outcome.error, error: true }
          : {
              text: outcome.mapped
                ? `Matched ${outcome.mapped} to connected apps. Review them above.`
                : "Nothing matched for sure. Choose what each one calls.",
            },
      );
    });

  const save = () =>
    startSaving(async () => {
      const picks = customTools
        .filter((t) => connections[t.id]?.startsWith(NATIVE))
        .map((t) => {
          const [connectionId, actionId] = connections[t.id]!.slice(
            NATIVE.length,
          ).split(":");
          return { toolId: t.id, connectionId, actionId };
        });
      if (picks.length) {
        const mapped = await mapToolsAction(agentId, picks);
        if (mapped.error)
          return setMessage({ text: mapped.error, error: true });
      }
      const connected = customTools.filter(
        (t) => connections[t.id] && !connections[t.id]!.startsWith(NATIVE),
      );
      if (connected.some((t) => missing(t.id)))
        return setMessage({
          text: "Say when the agent should do each action.",
          error: true,
        });
      const outcome = await connectToolsAction(agentId, {
        connections: Object.fromEntries(
          Object.entries(connections)
            .filter(([, integration]) => !integration.startsWith(NATIVE))
            .map(([tool, integration]) => [tool, integration || null]),
        ),
        guidance: Object.fromEntries(
          connected.map((t) => [t.id, guidance[t.id]]),
        ),
      });
      setMessage(
        outcome.error
          ? { text: outcome.error, error: true }
          : { text: "Saved" },
      );
    });

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {customTools.length > 0 && (
        <ul className="divide-y rounded-xl border bg-card">
          {customTools.map((tool) => {
            const inputs = Object.keys(
              (tool.input_schema.properties ?? {}) as Record<string, unknown>,
            );
            const needed = new Set(
              (tool.input_schema.required ?? []) as string[],
            );
            const current = connections[tool.id] ?? NOT_CONNECTED;
            return (
              <li key={tool.id} className="flex flex-col gap-3 px-4 py-4">
                <div>
                  <h2 className="font-medium">{tool.name}</h2>
                  <p className="text-muted-foreground">{tool.description}</p>
                  <p className="text-xs text-muted-foreground">
                    {inputs.length
                      ? `Sends: ${inputs.map((n) => (needed.has(n) ? `${n} (needed)` : n)).join(", ")}`
                      : "Sends no input."}
                  </p>
                </div>
                <FormField id={`tool-${tool.id}`} label="Calls">
                  {(control) => (
                    <NativeSelect
                      {...control}
                      className="w-full"
                      value={current}
                      onChange={(e) => {
                        setConnections((c) => ({
                          ...c,
                          [tool.id]: e.target.value,
                        }));
                        setMessage(undefined);
                      }}
                    >
                      <NativeSelectOption value={NOT_CONNECTED}>
                        Not connected
                      </NativeSelectOption>
                      {current && !known.has(current) && (
                        <NativeSelectOption value={current}>
                          A deleted integration
                        </NativeSelectOption>
                      )}
                      {nativeChoices.map((n) => (
                        <NativeSelectOption
                          key={`${n.connectionId}:${n.actionId}`}
                          value={`${NATIVE}${n.connectionId}:${n.actionId}`}
                        >
                          {n.label}
                        </NativeSelectOption>
                      ))}
                      {integrations.map((i) => (
                        <NativeSelectOption key={i.id} value={i.id}>
                          {i.label}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                </FormField>
                <RoleSelect
                  agentId={agentId}
                  toolId={tool.id}
                  role={toolRole(tool)}
                  isDefault={!tool.role}
                />
                {!current && (
                  <p className="text-xs text-muted-foreground">
                    Not connected: the agent can&apos;t use this until you
                    choose what it calls.
                  </p>
                )}
                {current && !current.startsWith(NATIVE) && (
                  <WhenField
                    id={`when-${tool.id}`}
                    value={guidance[tool.id] ?? ""}
                    placeholder={EXAMPLE}
                    invalid={missing(tool.id)}
                    onChange={(v) => setWhen(tool.id, v)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
        {nativeChoices.length > 0 && (
          <Button variant="outline" onClick={match} disabled={saving}>
            Match to connected apps
          </Button>
        )}
        <p
          role="status"
          className={
            message?.error ? "text-destructive" : "text-muted-foreground"
          }
        >
          {message?.text}
        </p>
      </div>
    </div>
  );
}

function WhenField({
  id,
  value,
  placeholder,
  invalid,
  onChange,
}: {
  id: string;
  value: string;
  placeholder?: string;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      id={id}
      label="When should the agent do this?"
      description="Describe the moment in the call when the agent should use this."
      error={invalid ? "Required." : undefined}
    >
      {(control) => (
        <Textarea
          {...control}
          required
          rows={2}
          maxLength={GUIDANCE_MAX}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </FormField>
  );
}
