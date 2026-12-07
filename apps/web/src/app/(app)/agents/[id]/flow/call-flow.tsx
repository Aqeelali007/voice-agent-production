"use client";

import type { AgentSpec, WorkflowNode } from "@voice/agent-config";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useContext, useEffect, useMemo, useState, useTransition } from "react";

import { saveFlowAction } from "@/app/(app)/agents/[id]/flow/actions";
import {
  type NextStep,
  ScriptGuide,
} from "@/app/(app)/agents/[id]/flow/script-guide";
import { FormField } from "@/components/form-field";
import { OptionsSelect } from "@/components/options-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmLeave } from "@/hooks/use-confirm-leave";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  addField,
  FIELD_STEPS,
  FIELD_TYPES,
  removeField,
  updateField,
} from "@/lib/flow/fields";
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
import {
  openingLine,
  PHASE_PURPOSES,
  type Todo,
  todosOf,
} from "@/lib/flow/guide";
import { createFlowStore, FlowStoreContext, useFlow } from "@/lib/flow/store";
import { cn } from "@/lib/utils";

// The call flow editor: the agent's draft workflow, shown as a few phases. Every change goes through
// the pure operations in src/lib/flow (phases.ts, ops.ts) and saves through saveFlowAction.

export function CallFlow({
  agentId,
  spec,
  next,
  editable = true,
}: {
  agentId: string;
  spec: AgentSpec;
  next: NextStep;
  /** Only owners and admins can change the script; others see it read-only. */
  editable?: boolean;
}) {
  const [store] = useState(() => createFlowStore(spec));
  return (
    <FlowStoreContext value={store}>
      <Editor agentId={agentId} next={next} editable={editable} />
    </FlowStoreContext>
  );
}

function Editor({
  agentId,
  next,
  editable,
}: {
  agentId: string;
  next: NextStep;
  editable: boolean;
}) {
  const spec = useFlow((s) => s.spec);
  const phases = useMemo(() => phasesOf(spec.workflow), [spec.workflow]);
  const todos = useMemo(() => todosOf(spec), [spec]);
  const opening = openingLine(spec.workflow);

  return (
    <div className="flex min-w-0 max-w-3xl flex-col gap-4">
      <ScriptGuide todos={todos} next={next} />
      <Card>
        <CardHeader>
          <CardTitle>Call script</CardTitle>
          <span className="text-muted-foreground">
            {spec.workflow.nodes.length} steps
          </span>
        </CardHeader>
        <CardContent className="grid gap-1">
          <p className="text-xs font-medium tracking-wide text-muted-foreground">
            OPENS WITH
          </p>
          <p className="min-w-0 wrap-break-word [overflow-wrap:anywhere] text-lg leading-snug">
            {opening ? (
              `“${opening}”`
            ) : (
              <span className="text-muted-foreground">
                No opening line written yet: see the list above.
              </span>
            )}
          </p>
        </CardContent>
      </Card>
      <SaveBar agentId={agentId} problems={todos.length} editable={editable} />
      <fieldset disabled={!editable} className="min-w-0 border-0 p-0">
        <ol className="flex min-w-0 flex-col gap-3">
          {phases.map((phase, i) => (
            <PhaseCard
              key={phase.id}
              phase={phase}
              number={i + 1}
              todos={todos}
            />
          ))}
        </ol>
      </fieldset>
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
  todos,
}: {
  phase: Phase;
  number: number;
  todos: Todo[];
}) {
  const spec = useFlow((s) => s.spec);
  const { run, notice, pending, setPending, confirm } = useEdits();
  const off = disablePhase(spec, phase.id);
  const headingId = `phase-${phase.id}`;
  const hasDecision = phase.steps.some((s) => BRANCHING.has(s.type));
  const phaseProblems = todos.filter((t) =>
    phase.steps.some((s) => s.id === t.step?.id),
  );

  return (
    <li>
      <section
        aria-labelledby={headingId}
        className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-3 sm:p-4"
      >
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Call phase
            </p>
            <h2
              id={headingId}
              className="mt-0.5 flex flex-wrap items-baseline gap-x-2 font-semibold"
            >
              <span>
                {number}. {phase.title}
              </span>
              <span className="font-sans text-xs text-muted-foreground">
                {phase.steps.length} step{phase.steps.length === 1 ? "" : "s"}
              </span>
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {PHASE_PURPOSES[phase.id]}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span
                className={cn(
                  "rounded-md border px-2 py-0.5 text-xs",
                  phase.optional
                    ? "text-muted-foreground"
                    : "border-primary/30 bg-primary/5 text-primary",
                )}
              >
                {phase.optional ? "optional" : "required"}
              </span>
              {phaseProblems.length > 0 && (
                <span className="rounded-md border border-destructive/30 bg-destructive/5 px-2 py-0.5 text-xs text-destructive">
                  {phaseProblems.length} problem
                  {phaseProblems.length === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </div>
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
              todos={todos.filter((t) => t.step?.id === step.id)}
              run={run}
            />
          ))}
        </ul>
        {!hasDecision && (
          <p className="text-xs text-muted-foreground">
            Conditions: only a decision step can send the call different ways,
            and this phase has none.
          </p>
        )}
      </section>
    </li>
  );
}

function StepBlock({
  step,
  todos: problems,
  run,
}: {
  step: WorkflowNode;
  todos: Todo[];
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
      <details
        id={`step-${step.id}`}
        className="group min-w-0 rounded-lg border bg-background"
      >
        <summary className="cursor-pointer list-none rounded-lg px-3 py-2.5 hover:bg-muted [&::-webkit-details-marker]:hidden">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="min-w-0 wrap-break-word [overflow-wrap:anywhere] font-medium">
              {step.name || "Untitled step"}
            </span>
            <span className="text-xs text-muted-foreground">
              {NODE_TYPE_LABELS[step.type]}
            </span>
          </div>
          {problems.length > 0 && (
            <span className="mt-1 block text-xs font-medium text-destructive">
              {problems.length} problem{problems.length === 1 ? "" : "s"} to fix
            </span>
          )}
        </summary>
        <div className="flex flex-col gap-3 border-t p-3">
          {problems.length > 0 && (
            <ul className="flex flex-col gap-2">
              {problems.map((p, i) => (
                <li
                  key={i}
                  className="min-w-0 wrap-break-word [overflow-wrap:anywhere]"
                >
                  <p className="text-destructive">{p.what}</p>
                  <p className="text-muted-foreground">
                    <span className="font-medium text-foreground">
                      What to do:{" "}
                    </span>
                    {p.ask ? p.ask : p.how}
                  </p>
                </li>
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
                className="wrap-break-word [overflow-wrap:anywhere]"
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
                className="wrap-break-word [overflow-wrap:anywhere]"
                rows={2}
                value={step.instructions ?? ""}
                onChange={(e) => set({ instructions: e.target.value })}
              />
            )}
          </FormField>

          {(FIELD_STEPS.has(step.type) || !!step.fields?.length) && (
            <StepFields step={step} />
          )}

          {!NO_FAILURE.has(step.type) &&
            (failure.kind === "custom" ? (
              <p className="min-w-0 wrap-break-word [overflow-wrap:anywhere]">
                <span className="font-medium">If it fails: </span>
                goes to “
                {spec.workflow.nodes.find((n) => n.id === failure.edge.target)
                  ?.name ?? failure.edge.target}
                ”.{" "}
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

/** The details a step asks the caller for: add, edit and remove. A name is made valid on leaving the box. */
function StepFields({ step }: { step: WorkflowNode }) {
  const workflow = useFlow((s) => s.spec.workflow);
  const setWorkflow = useFlow((s) => s.setWorkflow);
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 font-medium">What it asks for</legend>
      {(step.fields ?? []).map((f, i) => (
        <StepField
          key={i}
          id={`${step.id}-field-${i}`}
          field={f}
          set={(patch) => setWorkflow(updateField(workflow, step.id, i, patch))}
          remove={() => setWorkflow(removeField(workflow, step.id, i))}
        />
      ))}
      <Button
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => setWorkflow(addField(workflow, step.id))}
      >
        <PlusIcon aria-hidden />
        Add detail
      </Button>
    </fieldset>
  );
}

function StepField({
  id,
  field,
  set,
  remove,
}: {
  id: string;
  field: NonNullable<WorkflowNode["fields"]>[number];
  set: (patch: Partial<typeof field>) => void;
  remove: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border p-2">
      <FormField
        id={`${id}-name`}
        label="Name"
        description={`Saved as ${field.name}`}
      >
        {(c) => (
          <Input
            {...c}
            value={typed ?? field.name}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => {
              if (typed !== null) set({ name: typed });
              setTyped(null);
            }}
          />
        )}
      </FormField>
      <FormField
        id={`${id}-description`}
        label="What it is"
        error={field.description.trim() ? undefined : "Describe this detail."}
      >
        {(c) => (
          <Input
            {...c}
            value={field.description}
            onChange={(e) => set({ description: e.target.value })}
          />
        )}
      </FormField>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-32 flex-1">
          <FormField id={`${id}-type`} label="Type">
            {(c) => (
              <OptionsSelect
                {...c}
                options={FIELD_TYPES}
                value={field.type}
                onChange={(type) => set({ type })}
              />
            )}
          </FormField>
        </div>
        <label className="flex items-center gap-2 py-2">
          <Checkbox
            checked={field.required}
            onCheckedChange={(v) => set({ required: v === true })}
          />
          Required
        </label>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Remove ${field.name}`}
          onClick={remove}
        >
          <Trash2Icon aria-hidden />
          Remove
        </Button>
      </div>
    </div>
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
      <h3 id={`${step.id}-conditions`} tabIndex={-1} className="font-medium">
        Conditions
      </h3>
      <ul className="flex flex-col gap-1">
        {branches.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-x-2">
            <span className="min-w-0 wrap-break-word [overflow-wrap:anywhere]">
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

/** Saving: the server validates again, settles the status and audits it. */
function SaveBar({
  agentId,
  problems,
  editable,
}: {
  agentId: string;
  problems: number;
  editable: boolean;
}) {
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
    <div
      className={cn(
        "sticky top-0 z-10 flex min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-background/95 px-3 py-2 shadow-xs backdrop-blur",
        dirty && "border-primary",
      )}
    >
      <p
        role="status"
        className={cn(
          "mr-auto min-w-0 text-sm",
          result.error ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {!editable
          ? "Only the workspace's owners and admins can change the call script."
          : (result.error ??
            (dirty
              ? "Unsaved changes"
              : (result.saved ??
                (problems
                  ? `${problems} to fix before review`
                  : "No problems"))))}
      </p>
      <Button size="sm" onClick={save} disabled={!editable || !dirty || saving}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
