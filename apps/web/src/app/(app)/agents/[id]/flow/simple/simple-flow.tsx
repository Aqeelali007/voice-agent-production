"use client";

import type { AgentSpec, WorkflowNode } from "@voice/agent-config";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useContext, useEffect, useMemo, useState, useTransition } from "react";

import { saveFlowAction } from "@/app/(app)/agents/[id]/flow/actions";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { BRANCHING, NODE_TYPE_LABELS, updateNode } from "@/lib/flow/ops";
import {
  addCondition,
  disablePhase,
  type Edit,
  FAILURE_LABELS,
  type FailureKind,
  failureOf,
  moveStep,
  NO_FAILURE,
  type Phase,
  phasesOf,
  removeCondition,
  setFailure,
} from "@/lib/flow/phases";
import { listProblems, type Problem } from "@/lib/flow/problems";
import { createFlowStore, FlowStoreContext, useFlow } from "@/lib/flow/store";
import { cn } from "@/lib/utils";

// The simple call flow: the same draft workflow as the detailed editor, shown as a few phases. Every
// change goes through the pure operations in src/lib/flow (phases.ts, ops.ts) and saves the same way.

export function SimpleFlow({
  agentId,
  spec,
}: {
  agentId: string;
  spec: AgentSpec;
}) {
  const [store] = useState(() => createFlowStore(spec));
  return (
    <FlowStoreContext value={store}>
      <Editor agentId={agentId} />
    </FlowStoreContext>
  );
}

function Editor({ agentId }: { agentId: string }) {
  const spec = useFlow((s) => s.spec);
  const phases = useMemo(() => phasesOf(spec.workflow), [spec.workflow]);
  const problems = useMemo(() => listProblems(spec), [spec]);

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <p className="text-muted-foreground">
        The main phases of a call. Changes here are made to the same flow as the
        detailed view, and the other view shows them after you save. Phase names
        are fixed; open a step to rename it, change what it says or move it.
      </p>
      <SaveBar agentId={agentId} problems={problems.length} />
      {problems.some((p) => !p.node) && (
        <ul className="flex flex-col gap-1 text-destructive">
          {problems
            .filter((p) => !p.node)
            .map((p, i) => (
              <li key={i}>{p.message}</li>
            ))}
        </ul>
      )}
      <ol className="flex flex-col gap-4">
        {phases.map((phase, i) => (
          <PhaseCard
            key={phase.id}
            phase={phase}
            number={i + 1}
            problems={problems}
          />
        ))}
      </ol>
    </div>
  );
}

type Make = (spec: AgentSpec, confirmed: boolean) => Edit;
type Pending = { message: string; make: Make };

/** Runs an edit: applies it, shows why it can't be done, or asks to confirm what it would remove. */
function useEdits() {
  const store = useContext(FlowStoreContext)!;
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const spec = () => store.getState().spec;
  function apply(edit: Edit) {
    if ("workflow" in edit) {
      store.getState().setWorkflow(edit.workflow);
      setNotice(null);
    } else if ("reason" in edit) setNotice(edit.reason);
    return "workflow" in edit;
  }
  /** `make(spec, confirmed)` builds the edit; a destructive one waits for `confirm()`. */
  function run(make: Make) {
    const edit = make(spec(), false);
    if (!("confirm" in edit)) return apply(edit);
    setPending({ message: edit.confirm, make });
    return false;
  }
  /** Applies the confirmed edit, unless the flow changed so it would now do something else: then that's asked. */
  function confirm() {
    if (!pending) return;
    const again = pending.make(spec(), false);
    setPending(null);
    if ("confirm" in again && again.confirm !== pending.message)
      setPending({ message: again.confirm, make: pending.make });
    else if ("confirm" in again) apply(pending.make(spec(), true));
    else apply(again);
  }
  return { run, notice, pending, setPending, confirm };
}

function PhaseCard({
  phase,
  number,
  problems,
}: {
  phase: Phase;
  number: number;
  problems: Problem[];
}) {
  const spec = useFlow((s) => s.spec);
  const { run, notice, pending, setPending, confirm } = useEdits();
  const off = disablePhase(spec, phase.id);
  const headingId = `phase-${phase.id}`;
  const hasDecision = phase.steps.some((s) => BRANCHING.has(s.type));

  return (
    <li>
      <section
        aria-labelledby={headingId}
        className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 id={headingId} className="font-semibold">
            {number}. {phase.title}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {phase.steps.length} step{phase.steps.length === 1 ? "" : "s"}
              {phase.optional ? "" : " · required"}
            </span>
          </h2>
          {phase.optional && (
            <Button
              variant="outline"
              size="sm"
              disabled={"reason" in off}
              aria-describedby={
                "reason" in off ? `${headingId}-off` : undefined
              }
              onClick={() => run((s, c) => disablePhase(s, phase.id, c))}
            >
              Turn off this phase
            </Button>
          )}
        </div>
        {"reason" in off && phase.optional && (
          <p id={`${headingId}-off`} className="text-xs text-muted-foreground">
            Can&apos;t be turned off here: {off.reason}
          </p>
        )}
        {pending && (
          <Confirm
            message={pending.message}
            onConfirm={confirm}
            onCancel={() => setPending(null)}
          />
        )}
        {notice && (
          <p role="alert" className="text-destructive">
            {notice}
          </p>
        )}

        <ul className="flex flex-col gap-2">
          {phase.steps.map((step) => (
            <StepBlock
              key={step.id}
              step={step}
              problems={problems.filter((p) => p.node === step.id)}
              run={run}
            />
          ))}
        </ul>
        {!hasDecision && (
          <p className="text-xs text-muted-foreground">
            Conditions: only a decision step can send the call different ways,
            and this phase has none. Add one in the detailed view.
          </p>
        )}
      </section>
    </li>
  );
}

function StepBlock({
  step,
  problems,
  run,
}: {
  step: WorkflowNode;
  problems: Problem[];
  run: ReturnType<typeof useEdits>["run"];
}) {
  const spec = useFlow((s) => s.spec);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  const set = (patch: Parameters<typeof updateNode>[2]) =>
    setWorkflow(updateNode(spec.workflow, step.id, patch));
  const earlier = moveStep(spec, step.id, "earlier");
  const later = moveStep(spec, step.id, "later");
  const failure = failureOf(spec.workflow, step.id);
  const id = (field: string) => `${step.id}-${field}`;
  const moveReasons = [
    "reason" in earlier ? earlier.reason : null,
    "reason" in later ? later.reason : null,
  ];

  return (
    <li>
      <details className="group rounded-lg border">
        <summary className="cursor-pointer rounded-lg px-3 py-2 hover:bg-muted">
          <span className="font-medium">{step.name || "Untitled step"}</span>
          <span className="text-muted-foreground">
            {" "}
            · {NODE_TYPE_LABELS[step.type]}
          </span>
          {problems.length > 0 && (
            <span className="text-destructive">
              {" "}
              · {problems.length} to fix
            </span>
          )}
        </summary>
        <div className="flex flex-col gap-3 border-t p-3">
          {problems.length > 0 && (
            <ul className="flex flex-col gap-1 text-destructive">
              {problems.map((p, i) => (
                <li key={i}>{p.message}</li>
              ))}
            </ul>
          )}
          <FormField id={id("name")} label="Name">
            {(c) => (
              <Input
                {...c}
                value={step.name}
                onChange={(e) => set({ name: e.target.value })}
              />
            )}
          </FormField>
          <FormField
            id={id("say")}
            label="What the agent says"
            description="Spoken word for word, in the agent's language."
          >
            {(c) => (
              <Textarea
                {...c}
                rows={2}
                value={step.say ?? ""}
                onChange={(e) => set({ say: e.target.value })}
              />
            )}
          </FormField>
          <FormField id={id("instructions")} label="What the agent does here">
            {(c) => (
              <Textarea
                {...c}
                rows={2}
                value={step.instructions ?? ""}
                onChange={(e) => set({ instructions: e.target.value })}
              />
            )}
          </FormField>

          {!NO_FAILURE.has(step.type) &&
            (failure.kind === "custom" ? (
              <p>
                <span className="font-medium">If it fails: </span>
                goes to “
                {spec.workflow.nodes.find((n) => n.id === failure.edge.target)
                  ?.name ?? failure.edge.target}
                ”.{" "}
                <span className="text-muted-foreground">
                  Change this in the detailed view.
                </span>
              </p>
            ) : (
              <FormField
                id={id("failure")}
                label="If it fails"
                description="When the step can't be completed, or the caller doesn't give what it needs."
              >
                {(c) => (
                  <OptionsSelect
                    {...c}
                    options={FAILURE_LABELS}
                    value={failure.kind}
                    onChange={(kind: FailureKind) =>
                      run((s, confirmed) =>
                        setFailure(s, step.id, kind, confirmed),
                      )
                    }
                  />
                )}
              </FormField>
            ))}

          {BRANCHING.has(step.type) && <Conditions step={step} run={run} />}

          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={"reason" in earlier}
                aria-label={`Move earlier: “${step.name}”`}
                aria-describedby={
                  "reason" in earlier ? id("move-reason") : undefined
                }
                onClick={() => run((s) => moveStep(s, step.id, "earlier"))}
              >
                <ArrowUpIcon aria-hidden />
                Move earlier
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={"reason" in later}
                aria-label={`Move later: “${step.name}”`}
                aria-describedby={
                  "reason" in later ? id("move-reason") : undefined
                }
                onClick={() => run((s) => moveStep(s, step.id, "later"))}
              >
                <ArrowDownIcon aria-hidden />
                Move later
              </Button>
            </div>
            {moveReasons.some(Boolean) && (
              <p
                id={id("move-reason")}
                className="text-xs text-muted-foreground"
              >
                {moveReasons[0] === moveReasons[1]
                  ? `Can't move: ${moveReasons[0]}`
                  : [
                      moveReasons[0] && `Can't move earlier: ${moveReasons[0]}`,
                      moveReasons[1] && `Can't move later: ${moveReasons[1]}`,
                    ]
                      .filter(Boolean)
                      .join(" ")}
              </p>
            )}
          </div>
        </div>
      </details>
    </li>
  );
}

/** A decision step's ways out ("If … → go to …"): add one, or remove one after confirming. */
function Conditions({
  step,
  run,
}: {
  step: WorkflowNode;
  run: ReturnType<typeof useEdits>["run"];
}) {
  const workflow = useFlow((s) => s.spec.workflow);
  const [condition, setCondition] = useState("");
  const [target, setTarget] = useState("");
  const name = (nodeId: string) =>
    workflow.nodes.find((n) => n.id === nodeId)?.name ?? nodeId;
  const branches = workflow.edges.filter(
    (e) => e.source === step.id && e.kind === "branch",
  );
  const targets = Object.fromEntries(
    workflow.nodes
      .filter(
        (n) =>
          n.id !== step.id &&
          n.type !== "call_start" &&
          !branches.some((b) => b.target === n.id),
      )
      .map((n) => [n.id, n.name]),
  );

  return (
    <section
      aria-labelledby={`${step.id}-conditions`}
      className="flex flex-col gap-2"
    >
      <h3 id={`${step.id}-conditions`} className="font-medium">
        Conditions
      </h3>
      <ul className="flex flex-col gap-1">
        {branches.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-x-2">
            <span>
              If {b.condition ?? "…"} → {name(b.target)}
            </span>
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0"
              aria-label={`Remove condition “${b.condition ?? name(b.target)}”`}
              onClick={() => run((s, c) => removeCondition(s, b.id, c))}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <FormField
          id={`${step.id}-new-condition`}
          label="New condition: if the caller…"
        >
          {(c) => (
            <Input
              {...c}
              value={condition}
              placeholder="asks for a call back"
              onChange={(e) => setCondition(e.target.value)}
            />
          )}
        </FormField>
        <FormField id={`${step.id}-new-target`} label="Then go to">
          {(c) => (
            <OptionsSelect
              {...c}
              options={{ "": "Choose a step", ...targets }}
              value={target}
              onChange={setTarget}
            />
          )}
        </FormField>
        <Button
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={!condition.trim() || !target}
          onClick={() => {
            if (!run((s) => addCondition(s, step.id, condition, target)))
              return; // the reason shows above
            setCondition("");
            setTarget("");
          }}
        >
          Add condition
        </Button>
      </div>
    </section>
  );
}

function Confirm({
  message,
  onConfirm,
  onCancel,
}: {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-lg border border-destructive/40 p-4"
    >
      <p>{message}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" onClick={onConfirm}>
          Yes, change it
        </Button>
        <Button variant="outline" size="sm" autoFocus onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Saving, the same way as the detailed view: the server validates again, settles the status and audits it. */
function SaveBar({ agentId, problems }: { agentId: string; problems: number }) {
  const store = useContext(FlowStoreContext)!;
  const dirty = useFlow((s) => s.dirty);
  useConfirmLeave(dirty);
  const spec = useFlow((s) => s.spec);
  const [saving, startSaving] = useTransition();
  const [saved, setResult] = useState<{
    error?: string;
    saved?: string;
    for?: AgentSpec;
  }>({});
  const result = saved.for === spec ? saved : {};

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
      if (store.getState().spec === sent) store.getState().markSaved();
      setResult({
        saved: outcome.problems
          ? `Saved · ${outcome.problems} to fix before review`
          : "Saved · ready for review",
        for: sent,
      });
    });
  }

  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2">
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
      <Button size="sm" onClick={save} disabled={!dirty || saving}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
