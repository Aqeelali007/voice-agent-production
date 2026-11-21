"use client";

import "@xyflow/react/dist/style.css";

import type { AgentSpec } from "@voice/agent-config";
import {
  Background,
  type Connection,
  Controls,
  type Edge,
  type EdgeChange,
  MarkerType,
  type NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { useContext, useEffect, useMemo, useState, useTransition } from "react";

import { saveFlowAction } from "@/app/(app)/agents/[id]/flow/actions";
import { ConnectionPanel } from "@/app/(app)/agents/[id]/flow/connection-panel";
import { OverviewPanel } from "@/app/(app)/agents/[id]/flow/overview-panel";
import {
  StepNode,
  type StepNodeType,
} from "@/app/(app)/agents/[id]/flow/step-node";
import { StepPanel } from "@/app/(app)/agents/[id]/flow/step-panel";
import { Button } from "@/components/ui/button";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { layoutWorkflow } from "@/lib/flow/layout";
import {
  connect,
  EDGE_KIND_LABELS,
  NODE_TYPE_LABELS,
  removeEdge,
  removeNode,
  updateNode,
} from "@/lib/flow/ops";
import { listProblems } from "@/lib/flow/problems";
import { createFlowStore, FlowStoreContext, useFlow } from "@/lib/flow/store";
import { cn } from "@/lib/utils";

const nodeTypes = { step: StepNode };

/** The visual call-flow editor for one agent's draft. */
export function FlowEditor({
  agentId,
  spec,
}: {
  agentId: string;
  spec: AgentSpec;
}) {
  const [store] = useState(() => createFlowStore(spec));
  return (
    <FlowStoreContext value={store}>
      <ReactFlowProvider>
        <Editor agentId={agentId} />
      </ReactFlowProvider>
    </FlowStoreContext>
  );
}

function Editor({ agentId }: { agentId: string }) {
  const store = useContext(FlowStoreContext)!;
  const spec = useFlow((s) => s.spec);
  const selected = useFlow((s) => s.selected);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const select = useFlow((s) => s.select);
  const { fitView } = useReactFlow();
  const workflow = spec.workflow;
  const problems = useMemo(() => listProblems(spec), [spec]);

  // On first open, place the steps that have no position yet (a fresh draft has none).
  useEffect(() => {
    const current = store.getState().spec.workflow;
    if (current.nodes.every((n) => n.position)) return;
    let cancelled = false;
    void layoutWorkflow(current).then((laid) => {
      if (cancelled) return;
      store.getState().setWorkflow(laid, { dirty: false });
      requestAnimationFrame(() => void fitView());
    });
    return () => {
      cancelled = true;
    };
  }, [store, fitView]);

  const nodes = useMemo<StepNodeType[]>(() => {
    const count = new Map<string, number>();
    for (const p of problems)
      if (p.node) count.set(p.node, (count.get(p.node) ?? 0) + 1);
    return workflow.nodes.map((step) => ({
      id: step.id,
      type: "step",
      position: step.position ?? { x: 0, y: 0 },
      data: { step, problems: count.get(step.id) ?? 0 },
      selected: selected?.kind === "node" && selected.id === step.id,
      ariaLabel: `${NODE_TYPE_LABELS[step.type]}: ${step.name}`,
    }));
  }, [workflow.nodes, problems, selected]);

  const edges = useMemo<Edge[]>(() => {
    const withProblems = new Set(problems.flatMap((p) => p.edge ?? []));
    return workflow.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: "smoothstep",
      label:
        e.condition ??
        (e.kind === "next" ? undefined : EDGE_KIND_LABELS[e.kind]),
      markerEnd: { type: MarkerType.ArrowClosed },
      selected: selected?.kind === "edge" && selected.id === e.id,
      className: cn(
        `flow-edge-${e.kind}`,
        withProblems.has(e.id) && "flow-edge-problem",
      ),
    }));
  }, [workflow.edges, problems, selected]);

  function onNodesChange(changes: NodeChange<StepNodeType>[]) {
    let next = workflow;
    for (const change of changes) {
      if (change.type === "position" && change.position)
        next = updateNode(next, change.id, { position: change.position });
      if (change.type === "select" && change.selected)
        select({ kind: "node", id: change.id });
      if (change.type === "remove") next = removeNode(next, change.id);
    }
    if (next !== workflow) setWorkflow(next);
  }

  function onEdgesChange(changes: EdgeChange[]) {
    let next = workflow;
    for (const change of changes) {
      if (change.type === "select" && change.selected)
        select({ kind: "edge", id: change.id });
      if (change.type === "remove") next = removeEdge(next, change.id);
    }
    if (next !== workflow) setWorkflow(next);
  }

  function onConnect({ source, target }: Connection) {
    const result = connect(workflow, source, target);
    if (!result.id) return;
    setWorkflow(result.workflow);
    select({ kind: "edge", id: result.id });
  }

  const about = (p: { node?: string; edge?: string }) =>
    selected && (selected.kind === "node" ? p.node : p.edge) === selected.id;

  return (
    <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="flex h-[65svh] min-h-0 flex-col border-b lg:h-auto lg:border-r lg:border-b-0">
        <Toolbar agentId={agentId} problems={problems.length} />
        <div className="min-h-0 flex-1">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onPaneClick={() => select(null)}
            deleteKeyCode={["Backspace", "Delete"]}
            minZoom={0.2}
            fitView
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      </div>
      <aside aria-label="Edit the call flow" className="overflow-y-auto p-4 pb-20">
        {selected?.kind === "node" ? (
          <StepPanel
            key={selected.id}
            id={selected.id}
            problems={problems.filter(about)}
          />
        ) : selected?.kind === "edge" ? (
          <ConnectionPanel
            key={selected.id}
            id={selected.id}
            problems={problems.filter(about)}
          />
        ) : (
          <OverviewPanel problems={problems} />
        )}
      </aside>
    </div>
  );
}

function Toolbar({ agentId, problems }: { agentId: string; problems: number }) {
  const store = useContext(FlowStoreContext)!;
  const dirty = useFlow((s) => s.dirty);
  useConfirmLeave(dirty);
  const spec = useFlow((s) => s.spec);
  const { fitView } = useReactFlow();
  const [saving, startSaving] = useTransition();
  const [saved, setResult] = useState<{
    error?: string;
    saved?: string;
    for?: AgentSpec;
  }>({});
  // A save result describes the flow it was saved from; after any further edit it no longer applies.
  const result = saved.for === spec ? saved : {};

  // Leaving with unsaved edits asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    startSaving(async () => {
      const sent = store.getState().spec;
      const outcome = await saveFlowAction(agentId, sent.workflow);
      if (outcome.error) return setResult({ error: outcome.error, for: sent });
      if (store.getState().spec === sent) store.getState().markSaved(); // not if edited meanwhile
      setResult({
        saved: outcome.problems
          ? `Saved · ${outcome.problems} to fix before review`
          : "Saved · ready for review",
        for: sent,
      });
    });
  }

  async function tidy() {
    store
      .getState()
      .setWorkflow(await layoutWorkflow(store.getState().spec.workflow));
    requestAnimationFrame(() => void fitView());
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
      <p
        role="status"
        className={cn(
          "mr-auto",
          result.error ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {result.error ??
          (dirty
            ? "Unsaved changes"
            : (result.saved ??
              (problems ? `${problems} to fix before review` : "No problems")))}
      </p>
      <Button variant="outline" size="sm" onClick={tidy}>
        Tidy layout
      </Button>
      <Button size="sm" onClick={save} disabled={!dirty || saving}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
