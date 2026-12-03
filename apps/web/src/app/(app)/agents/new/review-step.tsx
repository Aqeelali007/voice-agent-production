import { ArrowLeftIcon } from "lucide-react";

import { ConfirmDialog } from "@/app/(app)/agents/[id]/_components/confirm-dialog";
import {
  type Creation,
  type CreationStore,
  problemIn,
  promptIn,
  saveStatus,
} from "@/app/(app)/agents/new/creation-store";
import { FlowOutline } from "@/app/(app)/agents/new/flow-outline";
import { PromptEditor } from "@/components/prompt-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CreationState } from "@/server/creation/creation";

/** Step three: what was designed, beside the whole prompt to edit. */
export function ReviewStep({
  creation,
  state,
  server,
}: {
  creation: CreationStore;
  state: Creation;
  server: Extract<CreationState, { stage: "review" }>;
}) {
  const { spec, unanswered } = server;
  const prompt = promptIn(state);
  const busy = state.acting !== null;
  const collected = spec.workflow.nodes.flatMap((n) => n.fields ?? []);
  // The editor says when the prompt is too long.
  const problems = server.problems.filter((p) => p.code !== "prompt_too_long");

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <h2
            id="creation-step"
            tabIndex={-1}
            className="text-lg wrap-break-word outline-none"
          >
            Review {spec.agent.name}
          </h2>
          <p className="wrap-break-word text-muted-foreground">
            {spec.agent.description}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={creation.back}
        >
          <ArrowLeftIcon data-icon="inline-start" aria-hidden />
          {server.position > 1 ? "Back to questions" : "Back to description"}
        </Button>
      </div>

      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <Part title="Objectives">
            <List items={spec.objectives} />
          </Part>
          <Part title="Call flow">
            <FlowOutline workflow={spec.workflow} />
          </Part>
          <Part title="Flow problems">
            {problems.length > 0 && (
              <p className="text-muted-foreground">
                You can still create the agent. Fix these in its call script
                before you approve it.
              </p>
            )}
            <List items={problems.map((p) => p.message)} />
          </Part>
          <Part title="Details it collects">
            <List items={[...new Set(collected.map((f) => f.description))]} />
          </Part>
          <Part title="Integrations">
            {spec.tools.length > 0 && (
              <p className="text-muted-foreground">
                You connect these after you create the agent.
              </p>
            )}
            <List
              items={spec.tools.map((t) => `${t.name}: ${t.description}`)}
            />
          </Part>
          <Part title="Not confirmed yet">
            {unanswered.length > 0 && (
              <p className="text-muted-foreground">
                The AI version of the prompt tells the agent not to guess these.
                You can add them to the prompt.
              </p>
            )}
            <List items={unanswered} />
          </Part>
        </div>

        <Part title="What the agent follows">
          <p className="text-muted-foreground">
            On calls, the agent follows this exact text along with the call
            flow. You can change any of it.
          </p>
          {server.answersChanged && (
            <p
              role="status"
              className="rounded-xl border border-warning/30 bg-warning-soft p-4"
            >
              Your latest answers may be missing from your edited prompt. Add
              them yourself, or restore the AI version.
            </p>
          )}
          {problemIn(state) && (
            <p role="alert" className="wrap-break-word text-destructive">
              {problemIn(state)}
            </p>
          )}
          <PromptEditor
            value={prompt}
            onChange={(value) => creation.edit("prompt", value)}
            disabled={busy}
            status={saveStatus(state)}
            failed={state.saveError !== null}
          >
            <ConfirmDialog
              label="Restore AI version"
              title="Restore the AI version?"
              warning="This replaces all your changes to the prompt with the AI version, which includes your latest answers."
              confirmLabel="Restore"
              pendingLabel="Restoring…"
              triggerVariant="outline"
              disabled={busy || (!server.edited && prompt === server.aiPrompt)}
              action={async () => ({
                error: (await creation.restore()) ?? undefined,
              })}
            />
            <Button disabled={busy} onClick={creation.create}>
              {state.acting === "create" ? "Creating…" : "Create Agent"}
            </Button>
          </PromptEditor>
        </Part>
      </div>
    </div>
  );
}

function Part({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">{children}</CardContent>
    </Card>
  );
}

function List({ items }: { items: string[] }) {
  if (items.length === 0) return <p>None</p>;
  return (
    <ul className="list-disc pl-5 wrap-break-word">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}
