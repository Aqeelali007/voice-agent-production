"use client";

import { CircleCheckIcon, CircleXIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { testIntegrationAction } from "@/app/(app)/integrations/actions";
import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

type Result = Awaited<ReturnType<typeof testIntegrationAction>>;

const shown = (body: unknown) => {
  const text = typeof body === "string" ? body : JSON.stringify(body, null, 2);
  return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
};

/** Calls the endpoint for real with input you type, and shows what came back. */
export function TestPanel({ integrationId }: { integrationId: string }) {
  const [input, setInput] = useState("{}");
  const [result, setResult] = useState<Result>();
  const [running, startRunning] = useTransition();

  return (
    <div className="flex flex-col gap-4">
      <FormField
        id="test-input"
        label="Test input (JSON)"
        description='What a tool would send, like {"phone": "98480 12345"}.'
      >
        {(control) => (
          <Textarea
            {...control}
            className="font-mono"
            rows={4}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        )}
      </FormField>
      <div>
        <Button
          variant="outline"
          disabled={running}
          onClick={() =>
            startRunning(async () =>
              setResult(await testIntegrationAction(integrationId, input)),
            )
          }
        >
          {running ? "Calling…" : "Call it now"}
        </Button>
      </div>
      <div role="status" className="flex flex-col gap-2">
        {result && (
          <p
            className={cn(
              "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm leading-5",
              result.ok
                ? "border-success/25 bg-success-soft text-success"
                : "border-destructive/25 bg-destructive-soft text-destructive",
            )}
          >
            {result.ok ? (
              <CircleCheckIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleXIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            )}
            <span className="min-w-0 wrap-break-word">
              {result.ok
                ? `Worked: answered ${result.status} in ${result.ms} ms.`
                : result.error}
            </span>
          </p>
        )}
        {result?.body !== undefined && (
          <pre className="max-h-80 overflow-auto rounded-lg border bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">
            {shown(result.body)}
          </pre>
        )}
      </div>
    </div>
  );
}
