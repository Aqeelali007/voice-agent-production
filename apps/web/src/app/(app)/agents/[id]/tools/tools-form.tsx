"use client";

import type { Tool } from "@voice/agent-config";
import { useState, useTransition } from "react";

import { connectToolsAction } from "@/app/(app)/agents/[id]/tools/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

export type IntegrationChoice = { id: string; label: string };

const NOT_CONNECTED = "";

/** Each tool the agent uses, and the integration it calls. */
export function ToolsForm({
  agentId,
  tools,
  integrations,
}: {
  agentId: string;
  tools: Tool[];
  integrations: IntegrationChoice[];
}) {
  const [connections, setConnections] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      tools.map((t) => [t.id, t.integration_id ?? NOT_CONNECTED]),
    ),
  );
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [saving, startSaving] = useTransition();
  const known = new Set(integrations.map((i) => i.id));

  const save = () =>
    startSaving(async () => {
      const outcome = await connectToolsAction(
        agentId,
        Object.fromEntries(
          Object.entries(connections).map(([tool, integration]) => [
            tool,
            integration || null,
          ]),
        ),
      );
      setMessage(
        outcome.error
          ? { text: outcome.error, error: true }
          : { text: "Saved" },
      );
    });

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <ul className="divide-y rounded-xl border bg-card">
        {tools.map((tool) => {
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
                    {integrations.map((i) => (
                      <NativeSelectOption key={i.id} value={i.id}>
                        {i.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                )}
              </FormField>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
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
