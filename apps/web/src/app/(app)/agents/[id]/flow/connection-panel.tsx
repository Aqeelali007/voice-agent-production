"use client";

import { Trash2Icon } from "lucide-react";

import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EDGE_KIND_LABELS, removeEdge, updateEdge } from "@/lib/flow/ops";
import type { Problem } from "@/lib/flow/problems";
import { useFlow } from "@/lib/flow/store";

/** Editing one connection: its kind and condition, or removing it. */
export function ConnectionPanel({
  id,
  problems,
}: {
  id: string;
  problems: Problem[];
}) {
  const workflow = useFlow((s) => s.spec.workflow);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const select = useFlow((s) => s.select);
  const edge = workflow.edges.find((e) => e.id === id);
  if (!edge) return null;
  const name = (nodeId: string) =>
    workflow.nodes.find((n) => n.id === nodeId)?.name ?? nodeId;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-xs text-muted-foreground">Connection</p>
        <h2 className="font-semibold">
          {name(edge.source)} → {name(edge.target)}
        </h2>
      </div>
      {problems.length > 0 && (
        <ul className="flex flex-col gap-1 text-destructive">
          {problems.map((p, i) => (
            <li key={i}>{p.message}</li>
          ))}
        </ul>
      )}
      <FormField id="edge-kind" label="Kind">
        {(control) => (
          <OptionsSelect
            {...control}
            options={EDGE_KIND_LABELS}
            value={edge.kind}
            onChange={(kind) => setWorkflow(updateEdge(workflow, id, { kind }))}
          />
        )}
      </FormField>
      <FormField
        id="edge-condition"
        label="When the call takes it"
        description={
          edge.kind === "branch"
            ? "Required for a branch, e.g. “Caller wants to order”."
            : "Optional."
        }
      >
        {(control) => (
          <Input
            {...control}
            value={edge.condition ?? ""}
            onChange={(e) =>
              setWorkflow(
                updateEdge(workflow, id, { condition: e.target.value }),
              )
            }
          />
        )}
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => select({ kind: "node", id: edge.source })}
        >
          Back to {name(edge.source)}
        </Button>
        <Button
          variant="destructive"
          onClick={() => setWorkflow(removeEdge(workflow, id))}
        >
          <Trash2Icon aria-hidden />
          Remove connection
        </Button>
      </div>
    </div>
  );
}
