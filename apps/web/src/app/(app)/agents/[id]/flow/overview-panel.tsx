"use client";

import { type NodeType, NODE_TYPES } from "@voice/agent-config";
import { useReactFlow } from "@xyflow/react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { addNode, NODE_TYPE_LABELS } from "@/lib/flow/ops";
import type { Problem } from "@/lib/flow/problems";
import { useFlow } from "@/lib/flow/store";

/** With nothing selected: add a step, and the list of problems (each one selects what it's about). */
export function OverviewPanel({ problems }: { problems: Problem[] }) {
  const workflow = useFlow((s) => s.spec.workflow);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const select = useFlow((s) => s.select);
  const { screenToFlowPosition } = useReactFlow();
  const [type, setType] = useState<NodeType>("llm_response");

  function add() {
    // In the middle of the visible canvas, so the new step is in view.
    const canvas = document
      .querySelector(".react-flow")
      ?.getBoundingClientRect();
    const position = canvas
      ? screenToFlowPosition({
          x: canvas.x + canvas.width / 2 - 120,
          y: canvas.y + canvas.height / 2 - 38,
        })
      : { x: 0, y: 0 };
    const { workflow: next, id } = addNode(workflow, type, position);
    setWorkflow(next);
    select({ kind: "node", id });
  }

  const names = new Map(workflow.nodes.map((n) => [n.id, n.name]));
  return (
    <div className="flex flex-col gap-6">
      <p className="text-muted-foreground">
        Select a step or a connection to edit it. Drag from a step&apos;s bottom
        handle to another step to connect them.
      </p>

      <section aria-labelledby="add-step" className="flex flex-col gap-3">
        <h2 id="add-step" className="font-semibold">
          Add a step
        </h2>
        <FormField id="new-step-type" label="Type of step">
          {(control) => (
            <OptionsSelect
              {...control}
              options={
                Object.fromEntries(
                  NODE_TYPES.map((t) => [t, NODE_TYPE_LABELS[t]]),
                ) as Record<NodeType, string>
              }
              value={type}
              onChange={setType}
            />
          )}
        </FormField>
        <Button variant="outline" className="w-fit" onClick={add}>
          <PlusIcon aria-hidden />
          Add step
        </Button>
      </section>

      <section aria-labelledby="problems" className="flex flex-col gap-2">
        <h2 id="problems" className="font-semibold">
          {problems.length === 0
            ? "No problems"
            : `${problems.length} to fix before review`}
        </h2>
        {problems.length > 0 && (
          <ul className="flex flex-col gap-1">
            {problems.map((p, i) => (
              <li key={i}>
                <button
                  type="button"
                  disabled={!p.node && !p.edge}
                  onClick={() =>
                    select(
                      p.node
                        ? { kind: "node", id: p.node }
                        : { kind: "edge", id: p.edge! },
                    )
                  }
                  className="w-full rounded-md px-2 py-1 text-left hover:bg-muted disabled:hover:bg-transparent"
                >
                  {p.node && (
                    <span className="font-medium">
                      {names.get(p.node) ?? p.node}:{" "}
                    </span>
                  )}
                  {p.message}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
