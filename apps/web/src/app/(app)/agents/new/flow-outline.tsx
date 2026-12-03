import type { AgentSpec, WorkflowEdge } from "@voice/agent-config";

import { PHASE_PURPOSES } from "@/lib/flow/guide";
import { EDGE_KIND_LABELS, NODE_TYPE_LABELS } from "@/lib/flow/ops";
import { phasesOf } from "@/lib/flow/phases";

/** The call flow to read, in the call script editor's phases. That editor (call-flow.tsx) needs a saved agent. */
export function FlowOutline({ workflow }: { workflow: AgentSpec["workflow"] }) {
  const nameOf = (id: string) =>
    workflow.nodes.find((n) => n.id === id)?.name ?? id;
  const when = ({ kind, condition }: WorkflowEdge) =>
    kind === "branch"
      ? `If ${condition ?? "…"}`
      : `${EDGE_KIND_LABELS[kind]}${condition ? ` (${condition})` : ""}`;

  return (
    <ol className="flex min-w-0 flex-col gap-4">
      {phasesOf(workflow).map((phase, i) => (
        <li key={phase.id} className="grid min-w-0 gap-2">
          <h3 className="font-medium">
            {i + 1}. {phase.title}
          </h3>
          <p className="text-muted-foreground">{PHASE_PURPOSES[phase.id]}</p>
          <ul className="flex min-w-0 flex-col gap-2">
            {phase.steps.map((step) => {
              const exits = workflow.edges.filter((e) => e.source === step.id);
              return (
                <li key={step.id}>
                  <details className="min-w-0 rounded-lg border bg-background">
                    <summary className="cursor-pointer rounded-lg px-3 py-2.5 wrap-break-word hover:bg-muted">
                      <span className="font-medium">{step.name}</span>{" "}
                      <span className="text-xs text-muted-foreground">
                        {NODE_TYPE_LABELS[step.type]}
                      </span>
                    </summary>
                    <div className="grid gap-2 border-t p-3 wrap-break-word whitespace-pre-wrap">
                      {step.say && <p>Says: “{step.say}”</p>}
                      {step.instructions && <p>{step.instructions}</p>}
                      {exits.length > 0 && (
                        <ul className="text-muted-foreground">
                          {exits.map((e) => (
                            <li key={e.id}>
                              {when(e)} → {nameOf(e.target)}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}
