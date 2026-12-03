import type { AgentSpec } from "@voice/agent-config";

import type { Workflow } from "@/lib/flow/ops";
import { type PhaseId, phasesOf } from "@/lib/flow/phases";
import { listProblems, type Problem } from "@/lib/flow/problems";

// What's left to finish in a call script, in call order and plain words: each problem the server checks
// (listProblems), said as what's wrong, where, and how to fix it here or by the suggested change.

export const PHASE_PURPOSES: Record<PhaseId, string> = {
  greeting: "How the agent answers: the first thing every caller hears.",
  understand:
    "Works out what the caller wants and sends the call the right way.",
  collect:
    "Gets and confirms the details the agent needs, such as a name or an order number.",
  answer: "Answers the caller's questions from what the agent knows.",
  act: "Does something for the caller, such as booking or looking up an order, with a connected tool.",
  errors:
    "What the agent does when something goes wrong or it can't understand the caller.",
  handoff:
    "Passes the call to a person when the agent can't or shouldn't handle it.",
  close: "Wraps up and ends the call, and runs anything that happens after it.",
};

/** One thing to finish. `field` (an element id) when it's fixed on this page, else `ask`: a suggested change. */
export type Todo = {
  what: string;
  where: string;
  how: string;
  step?: { id: string; name: string };
  field?: string;
  ask?: string;
};

/** The step field a fix starts at; the ids match the editor's (`${step}-${field}`). */
type Field = "name" | "say" | "instructions" | "new-condition" | "conditions";
type Fix = { what: string } & ({ field: Field; how: string } | { ask: string });
type Context = { name: string; problem: Problem; branches: number };

export const BUILDER_HOW =
  "Steps and connections can't be changed by hand here: a suggested change:";
const open = (n: string) => `Open the step ${n} and`;

const FIXES: Record<string, (c: Context) => Fix> = {
  empty_text: ({ name, problem }) =>
    problem.field === "name"
      ? {
          what: "A step has no name.",
          field: "name",
          how: "Open the step and give it a short name, such as “Confirm order”.",
        }
      : editable(name, problem),
  invalid_value: ({ name, problem }) => editable(name, problem),
  no_greeting: () => ({
    what: "The call has no Greeting phase.",
    ask: "Add a greeting step at the start of the call that says hello and names the business.",
  }),
  greeting_without_say: ({ name }) => ({
    what: `The greeting ${name} has no words yet, so callers would hear nothing.`,
    field: "say",
    how: `${open(name)} write what the agent says when it answers the call.`,
  }),
  too_few_branches: ({ name, branches }) => ({
    what:
      branches === 0
        ? `${name} is a decision step with no conditions, so the call can't go on from it.`
        : `${name} is a decision step with only one condition; it needs at least two.`,
    field: "new-condition",
    how: `${open(name)} add conditions (“if the caller…, then go to…”) until it has at least two.`,
  }),
  duplicate_condition: ({ name }) => ({
    what: `Two conditions of ${name} say the same thing.`,
    field: "conditions",
    how: `${open(name)} remove one of the two matching conditions.`,
  }),
  branch_without_condition: ({ name }) => ({
    what: `A way out of ${name} doesn't say when the call takes it.`,
    ask: `In the step ${name}, say when the call takes each condition.`,
  }),
  missing_tool: ({ name }) => ({
    what: `${name} doesn't say which tool it runs.`,
    ask: `Choose the tool the step ${name} should run.`,
  }),
  unknown_tool: ({ name }) => ({
    what: `${name} runs a tool this agent doesn't have.`,
    ask: `The step ${name} uses a tool the agent doesn't have: add the tool or change the step.`,
  }),
  missing_fields: ({ name }) => ({
    what: `${name} doesn't say what it collects from the caller.`,
    ask: `Make the step ${name} ask the caller for the details it needs.`,
  }),
  duplicate_field: ({ name }) => ({
    what: `${name} asks for the same detail twice.`,
    ask: `Make the step ${name} ask for each detail only once.`,
  }),
  multiple_next: ({ name }) => ({
    what: `${name} goes to more than one next step.`,
    ask: `Make the step ${name} go to one next step, or make it a decision with conditions.`,
  }),
  next_from_branching: ({ name }) => ({
    what: `${name} is a decision step but also has a plain next step.`,
    ask: `Make the step ${name} continue only through its conditions.`,
  }),
  branch_from_non_branching: ({ name }) => ({
    what: `${name} branches, but only decision steps can.`,
    ask: `Make the step ${name} a decision step, or give it a single next step.`,
  }),
  self_loop: ({ name }) => ({
    what: `${name} leads back to itself.`,
    ask: `Stop the step ${name} from going back to itself; use a retry instead.`,
  }),
  dangling_edge: ({ name }) => ({
    what: `A connection from ${name} points at a step that doesn't exist.`,
    ask: `Remove the connection from the step ${name} to the missing step.`,
  }),
  duplicate_id: () => ({
    what: "Two steps or connections share the same id.",
    ask: "Give every step and connection in the call script its own id.",
  }),
  no_start: () => ({
    what: "The script has no call start.",
    ask: "Add a call start at the beginning of the call script.",
  }),
  extra_start: () => ({
    what: "The script has more than one call start.",
    ask: "Keep only one call start in the call script.",
  }),
  start_has_incoming: () => ({
    what: "A step leads back to the call start.",
    ask: "Make sure no step goes back to the call start.",
  }),
  start_outgoing: () => ({
    what: "The call start must lead to exactly one step.",
    ask: "Make the call start go straight to the greeting.",
  }),
  no_ending: () => ({
    what: "The script has no call ending, and every call needs the Close phase.",
    ask: "Add a call ending that thanks the caller and says goodbye.",
  }),
  duplicate_tool: () => ({
    what: "Two of the agent's tools share the same id.",
    ask: "Give each tool the agent uses its own id.",
  }),
  ending_continues: ({ name }) => ({
    what: `Something other than an after-call action follows the call ending ${name}.`,
    ask: `After the step ${name}, only after-call actions should follow.`,
  }),
  post_call_too_early: ({ name }) => ({
    what: `The after-call action ${name} runs before the call has ended.`,
    ask: `Make the step ${name} run only after the call ending.`,
  }),
  unreachable: ({ name }) => ({
    what: `No path from the start of the call reaches ${name}.`,
    ask: `Connect the step ${name} so calls can reach it, or remove it.`,
  }),
  dead_end: ({ name }) => ({
    what: `${name} never leads to the end of the call.`,
    ask: `Make the step ${name} go on to a next step or to the call ending.`,
  }),
};

/** A shape error on a field: fixed here when the editor shows that field, otherwise by the builder. */
function editable(name: string, problem: Problem): Fix {
  const field = problem.field;
  return field === "name" || field === "say" || field === "instructions"
    ? {
        what: `${name}: ${problem.message}`,
        field,
        how: `${open(name)} correct it.`,
      }
    : {
        what: `${name}: ${problem.message}`,
        ask: `Fix this in the step ${name}: ${problem.message}`,
      };
}

/** The first line callers hear: the greeting's (or call start's) words. */
export function openingLine(workflow: Workflow) {
  return workflow.nodes.find(
    (n) => (n.type === "greeting" || n.type === "call_start") && n.say,
  )?.say;
}

/** Everything left to finish, in call order (phase, then step); flow-wide items first or last. */
export function todosOf(spec: AgentSpec): Todo[] {
  const w = spec.workflow;
  const phases = phasesOf(w);
  const rank = new Map<string, number>();
  const phaseOf = new Map<string, string>();
  phases.forEach((p, i) =>
    p.steps.forEach((s, j) => {
      rank.set(s.id, i * 1000 + j);
      phaseOf.set(s.id, p.title);
    }),
  );
  const START = new Set([
    "no_start",
    "extra_start",
    "start_has_incoming",
    "start_outgoing",
  ]);

  // Not a server rule, but a script nobody can open isn't finished: the Greeting phase is required.
  const noOpening =
    !openingLine(w) && !w.nodes.some((n) => n.type === "greeting");

  const items = listProblems(spec)
    // With no opening line either, the item added below says more than the rule's own.
    .filter((problem) => !(noOpening && problem.code === "no_greeting"))
    .map((problem) => {
      const edge = problem.edge
        ? w.edges.find((e) => e.id === problem.edge)
        : undefined;
      const stepId =
        problem.node ??
        (problem.code === "post_call_too_early" ? edge?.target : edge?.source);
      const node = w.nodes.find((n) => n.id === stepId);
      const name = `“${node?.name || "Untitled step"}”`;
      const branches = w.edges.filter(
        (e) => e.source === stepId && e.kind === "branch",
      ).length;
      const fix = (FIXES[problem.code ?? ""] ?? fallback)({
        name,
        problem,
        branches,
      });
      const inPhase = node && phaseOf.get(node.id);
      const todo: Todo = {
        what: fix.what,
        where: inPhase ? `${inPhase} · step ${name}` : "Whole call script",
        ...("field" in fix && node && inPhase
          ? { how: fix.how, field: `${node.id}-${fix.field}` }
          : {
              how: BUILDER_HOW,
              ask:
                "ask" in fix
                  ? fix.ask
                  : `Fix this in the call script: ${problem.message}`,
            }),
        ...(node &&
          inPhase && {
            step: { id: node.id, name: node.name || "Untitled step" },
          }),
      };
      const order = START.has(problem.code ?? "")
        ? -1
        : (rank.get(stepId ?? "") ?? Infinity);
      return { todo, order };
    });

  if (noOpening)
    items.push({
      order: -1,
      todo: {
        what: "The call has no opening line, and every call needs the Greeting phase.",
        where: "Whole call script",
        how: BUILDER_HOW,
        ask: "Add a greeting at the start of the call that says hello and names the business.",
      },
    });

  return items.sort((a, b) => a.order - b.order).map((i) => i.todo); // stable: same step keeps rule order
}

const fallback = ({ name, problem }: Context): Fix => ({
  what:
    problem.node || problem.edge
      ? `${name}: ${problem.message}`
      : problem.message,
  ask: `Fix this in the call script: ${problem.message}`,
});

/**
 * Takes the person to a fix: opens the step, scrolls the field into view (instantly when they prefer
 * reduced motion) and focuses it. False when the step isn't on the page.
 */
export function jumpTo(todo: Todo, doc: Document = document) {
  if (!todo.step || !todo.field) return false;
  const step = doc.getElementById(
    `step-${todo.step.id}`,
  ) as HTMLDetailsElement | null;
  if (!step) return false;
  step.open = true;
  const target = doc.getElementById(todo.field) ?? step;
  const reduce = doc.defaultView?.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  target.scrollIntoView({
    behavior: reduce ? "auto" : "smooth",
    block: "center",
  });
  target.focus({ preventScroll: true });
  return true;
}
