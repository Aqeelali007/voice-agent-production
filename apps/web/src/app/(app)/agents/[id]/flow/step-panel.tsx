"use client";

import { type NodeType, NODE_TYPES } from "@voice/agent-config";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { CollectedFields } from "@/app/(app)/agents/[id]/flow/collected-fields";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  COLLECTS,
  connect,
  EDGE_KIND_LABELS,
  type EdgeKind,
  NODE_TYPE_LABELS,
  removeNode,
  updateNode,
  USES_TOOL,
} from "@/lib/flow/ops";
import type { Problem } from "@/lib/flow/problems";
import { useFlow } from "@/lib/flow/store";

const STEP_TYPES = Object.fromEntries(
  NODE_TYPES.map((t) => [t, NODE_TYPE_LABELS[t]]),
) as Record<NodeType, string>;
const optionalNumber = (value: string) =>
  value === "" ? undefined : Number(value);

/** Editing one step: everything it says and does, what it collects, and where it goes next. */
export function StepPanel({
  id,
  problems,
}: {
  id: string;
  problems: Problem[];
}) {
  const spec = useFlow((s) => s.spec);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const select = useFlow((s) => s.select);
  const workflow = spec.workflow;
  const step = workflow.nodes.find((n) => n.id === id);
  if (!step) return null;
  const set = (patch: Parameters<typeof updateNode>[2]) =>
    setWorkflow(updateNode(workflow, id, patch));
  const name = (nodeId: string) =>
    workflow.nodes.find((n) => n.id === nodeId)?.name ?? nodeId;
  const outgoing = workflow.edges.filter((e) => e.source === id);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-xs text-muted-foreground">
          {NODE_TYPE_LABELS[step.type]}
        </p>
        <h2 className="font-semibold">{step.name || "Untitled step"}</h2>
      </div>
      {problems.length > 0 && (
        <ul className="flex flex-col gap-1 text-destructive">
          {problems.map((p, i) => (
            <li key={i}>{p.message}</li>
          ))}
        </ul>
      )}

      <FormField id="step-name" label="Name">
        {(c) => (
          <Input
            {...c}
            value={step.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </FormField>
      <FormField id="step-type" label="Type of step">
        {(c) => (
          <OptionsSelect
            {...c}
            options={STEP_TYPES}
            value={step.type}
            onChange={(type) => set({ type })}
          />
        )}
      </FormField>
      <FormField
        id="step-say"
        label="What the agent says"
        description="Spoken words, in the agent's language."
      >
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            value={step.say ?? ""}
            onChange={(e) => set({ say: e.target.value })}
          />
        )}
      </FormField>
      <FormField id="step-instructions" label="What the agent does here">
        {(c) => (
          <Textarea
            {...c}
            rows={3}
            value={step.instructions ?? ""}
            onChange={(e) => set({ instructions: e.target.value })}
          />
        )}
      </FormField>
      <FormField id="step-expects" label="What the caller is expected to say">
        {(c) => (
          <Input
            {...c}
            value={step.expects ?? ""}
            onChange={(e) => set({ expects: e.target.value })}
          />
        )}
      </FormField>
      <FormField id="step-purpose" label="Purpose">
        {(c) => (
          <Textarea
            {...c}
            rows={2}
            value={step.purpose ?? ""}
            onChange={(e) => set({ purpose: e.target.value })}
          />
        )}
      </FormField>

      {(COLLECTS.has(step.type) || (step.fields?.length ?? 0) > 0) && (
        <CollectedFields step={step} onChange={(fields) => set({ fields })} />
      )}
      {(USES_TOOL.has(step.type) || step.tool) && (
        <FormField
          id="step-tool"
          label="Tool it runs"
          description="Tools are connected to your systems in Integrations."
        >
          {(c) => (
            <OptionsSelect
              {...c}
              options={{
                "": "Choose a tool",
                ...Object.fromEntries(spec.tools.map((t) => [t.id, t.name])),
              }}
              value={step.tool ?? ""}
              onChange={(tool) => set({ tool: tool || undefined })}
            />
          )}
        </FormField>
      )}
      <div className="grid grid-cols-2 gap-3">
        <FormField id="step-timeout" label="Timeout (seconds)">
          {(c) => (
            <Input
              {...c}
              type="number"
              min={1}
              max={600}
              value={step.timeout_secs ?? ""}
              onChange={(e) =>
                set({ timeout_secs: optionalNumber(e.target.value) })
              }
            />
          )}
        </FormField>
        <FormField id="step-retries" label="Retries">
          {(c) => (
            <Input
              {...c}
              type="number"
              min={0}
              max={5}
              value={step.max_retries ?? ""}
              onChange={(e) =>
                set({ max_retries: optionalNumber(e.target.value) })
              }
            />
          )}
        </FormField>
      </div>

      <section aria-labelledby="step-next" className="flex flex-col gap-2">
        <h3 id="step-next" className="font-medium">
          Where the call goes next
        </h3>
        {outgoing.length === 0 && (
          <p className="text-muted-foreground">Nowhere yet.</p>
        )}
        <ul className="flex flex-col gap-1">
          {outgoing.map((e) => (
            <li key={e.id}>
              <button
                type="button"
                onClick={() => select({ kind: "edge", id: e.id })}
                className="w-full rounded-md px-2 py-1 text-left hover:bg-muted"
              >
                → {name(e.target)}{" "}
                <span className="text-muted-foreground">
                  · {EDGE_KIND_LABELS[e.kind]}
                  {e.condition && ` · ${e.condition}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <ConnectForm from={id} />
      </section>

      <Button
        variant="destructive"
        className="w-fit"
        onClick={() => setWorkflow(removeNode(workflow, id))}
      >
        <Trash2Icon aria-hidden />
        Delete step
      </Button>
    </div>
  );
}

/** Connecting to another step without dragging (keyboard users, small screens). */
function ConnectForm({ from }: { from: string }) {
  const workflow = useFlow((s) => s.spec.workflow);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState<EdgeKind | "auto">("auto");
  const targets = Object.fromEntries(
    workflow.nodes.filter((n) => n.id !== from).map((n) => [n.id, n.name]),
  );

  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      <FormField id="connect-target" label="Connect to">
        {(c) => (
          <OptionsSelect
            {...c}
            options={{ "": "Choose a step", ...targets }}
            value={target}
            onChange={setTarget}
          />
        )}
      </FormField>
      <FormField id="connect-kind" label="Kind">
        {(c) => (
          <OptionsSelect
            {...c}
            options={{ auto: "The usual kind", ...EDGE_KIND_LABELS }}
            value={kind}
            onChange={setKind}
          />
        )}
      </FormField>
      <Button
        variant="outline"
        size="sm"
        className="w-fit"
        disabled={!target}
        onClick={() => {
          setWorkflow(
            connect(workflow, from, target, kind === "auto" ? undefined : kind)
              .workflow,
          );
          setTarget("");
        }}
      >
        Add connection
      </Button>
    </div>
  );
}
