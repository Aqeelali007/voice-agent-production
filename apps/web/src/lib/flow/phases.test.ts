import { readFileSync } from "node:fs";

import { AgentSpec, validateWorkflow } from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import {
  connect,
  NODE_TYPE_LABELS,
  removeNode,
  updateNode,
  type Workflow,
} from "@/lib/flow/ops";
import {
  addCondition,
  disablePhase,
  type Edit,
  failureOf,
  moveStep,
  PHASES,
  phasesOf,
  removeCondition,
  setFailure,
} from "@/lib/flow/phases";

const fixture = (name: string) =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../../packages/agent-config/fixtures/spec/valid/${name}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
const gas = () => fixture("gas-support-telugu");
const minimal = () => fixture("minimal-receptionist-hindi"); // no tools, four steps

/** Bookings with a tool whose failure goes to error handling, then a person; complaints escalate. */
function booking(): AgentSpec {
  const spec = minimal();
  spec.tools = [
    {
      id: "book_slot",
      name: "Book a slot",
      description: "Books an appointment.",
      input_schema: { type: "object" },
      integration_id: null,
    },
  ];
  spec.workflow = {
    nodes: [
      { id: "start", type: "call_start", name: "Call received" },
      { id: "greet", type: "greeting", name: "Greeting", say: "Namaste." },
      {
        id: "details",
        type: "information_collection",
        name: "Collect the details",
        fields: [
          { name: "date", description: "Date", type: "date", required: true },
        ],
      },
      {
        id: "book",
        type: "tool_execution",
        name: "Book it",
        tool: "book_slot",
      },
      {
        id: "oops",
        type: "error_handling",
        name: "Booking failed",
        say: "Sorry.",
      },
      { id: "person", type: "human_handoff", name: "Transfer to staff" },
      { id: "end", type: "call_ending", name: "Goodbye", say: "Bye." },
    ],
    edges: [
      { id: "e1", source: "start", target: "greet", kind: "next" },
      { id: "e2", source: "greet", target: "details", kind: "next" },
      { id: "e3", source: "details", target: "book", kind: "next" },
      { id: "e4", source: "book", target: "end", kind: "next" },
      { id: "f_book", source: "book", target: "oops", kind: "fallback" },
      { id: "e5", source: "oops", target: "person", kind: "next" },
      {
        id: "x_details",
        source: "details",
        target: "person",
        kind: "escalation",
        condition: "Caller is upset",
      },
    ],
  };
  return spec;
}

const shape = (w: Workflow) =>
  phasesOf(w).map((p) => [p.id, p.steps.map((s) => s.id)]);
const codes = (spec: AgentSpec) => validateWorkflow(spec).map((i) => i.code);
function applied(spec: AgentSpec, edit: Edit): AgentSpec {
  if (!("workflow" in edit)) throw new Error(JSON.stringify(edit));
  return AgentSpec.parse({ ...spec, workflow: edit.workflow }); // still a valid spec shape
}

describe("phases of a call flow", () => {
  test("the gas agent's 18 steps read as eight phases, in call order", () => {
    expect(shape(gas().workflow)).toEqual([
      ["greeting", ["greet"]],
      ["understand", ["intent"]],
      ["collect", ["identify", "collect_order", "complaint", "confirm"]],
      ["answer", ["faq", "answer", "tell_status"]],
      ["act", ["fetch_status", "price", "ticket", "place_order"]],
      ["errors", ["tool_failed"]],
      ["handoff", ["handoff"]],
      ["close", ["closing", "summary"]],
    ]);
    expect(
      phasesOf(gas().workflow)
        .filter((p) => !p.optional)
        .map((p) => p.id),
    ).toEqual(["greeting", "close"]);
  });

  test("a flow without tools has no action phase", () => {
    expect(shape(minimal().workflow)).toEqual([
      ["greeting", ["greet"]],
      ["answer", ["answer"]],
      ["close", ["end"]],
    ]);
  });

  test("hand-off and error handling are phases of their own", () => {
    expect(shape(booking().workflow)).toEqual([
      ["greeting", ["greet"]],
      ["collect", ["details"]],
      ["act", ["book"]],
      ["errors", ["oops"]],
      ["handoff", ["person"]],
      ["close", ["end"]],
    ]);
    expect(codes(booking())).toEqual([]);
  });
});

describe("simple edits on the shared workflow", () => {
  test("renaming and rewording a step is the detailed editor's own operation", () => {
    const spec = gas();
    spec.workflow = updateNode(spec.workflow, "greet", {
      name: "Hello",
      say: "Namaskaram, Lakshmi Gas.",
    });
    expect(phasesOf(spec.workflow)[0]!.steps[0]).toMatchObject({
      name: "Hello",
      say: "Namaskaram, Lakshmi Gas.",
    });
    expect(codes(spec)).toEqual([]);
  });

  test("a step moves along a plain line and the detailed flow shows the new order", () => {
    const spec = minimal();
    spec.workflow = {
      nodes: [
        ...spec.workflow.nodes,
        { id: "look_up", type: "knowledge_retrieval", name: "Look it up" },
      ],
      edges: [
        { id: "e1", source: "start", target: "greet", kind: "next" },
        { id: "e2", source: "greet", target: "answer", kind: "next" },
        { id: "e3", source: "answer", target: "look_up", kind: "next" },
        { id: "e4", source: "look_up", target: "end", kind: "next" },
      ],
    };
    const moved = applied(spec, moveStep(spec, "look_up", "earlier"));
    expect(moved.workflow.edges).toEqual([
      { id: "e1", source: "start", target: "greet", kind: "next" },
      { id: "e2", source: "greet", target: "look_up", kind: "next" },
      { id: "e3", source: "look_up", target: "answer", kind: "next" },
      { id: "e4", source: "answer", target: "end", kind: "next" },
    ]);
    expect(shape(moved.workflow)).toContainEqual([
      "answer",
      ["look_up", "answer"],
    ]);
    expect(codes(moved)).toEqual([]);
    // and back again
    expect(
      applied(moved, moveStep(moved, "look_up", "later")).workflow,
    ).toEqual(spec.workflow);
  });

  test("every step type belongs to exactly one phase", () => {
    const types = PHASES.flatMap((p) => [...p.types]);
    expect(new Set(types).size).toBe(types.length);
    expect([...types].sort()).toEqual(Object.keys(NODE_TYPE_LABELS).sort());
  });

  test("a step reached by two paths can't be moved", () => {
    const spec = gas();
    // "closing" is reached from several steps; "collect_order" from a branch and the confirmation
    expect(moveStep(spec, "collect_order", "earlier")).toMatchObject({
      reason: expect.stringContaining("simple line"),
    });
    expect(moveStep(spec, "price", "earlier")).toMatchObject({
      reason: expect.stringContaining("simple line"),
    });
  });

  test("moves that would change what the flow means are refused with the reason", () => {
    const spec = gas();
    expect(moveStep(spec, "greet", "later")).toEqual({
      reason: "The greeting always comes first.",
    });
    expect(moveStep(spec, "intent", "later")).toMatchObject({
      reason: expect.stringContaining("branches"),
    });
    expect(moveStep(spec, "answer", "earlier")).toMatchObject({
      reason: expect.stringContaining("simple line"),
    }); // faq is reached by a branch
    expect(moveStep(minimal(), "answer", "earlier")).toEqual({
      reason: "The greeting always comes first.",
    });
    expect(moveStep(minimal(), "answer", "later")).toEqual({
      reason: "Closing the call always comes last.",
    });
  });

  test("turning a phase off asks first, naming every step and connection it bypasses", () => {
    const spec = gas();
    const asked = disablePhase(spec, "answer");
    expect(asked).toMatchObject({ steps: ["faq", "answer", "tell_status"] });
    const { confirm } = asked as { confirm: string };
    expect(confirm).toContain("“Look up the answer” is removed.");
    // each connection is described by where it ends up once every step of the phase is gone
    expect(confirm).toContain(
      "Branch from “What does the caller need?” (“Anything else”) will go straight to “Close the call”.",
    );
    expect(confirm).toContain(
      "Next step from “Fetch delivery status” will go straight to “Close the call”.",
    );
    expect(confirm).not.toContain("go straight to “Answer the question”");
    expect(confirm).toContain("“Tell the delivery status” is removed.");

    const off = applied(spec, disablePhase(spec, "answer", true));
    expect(off.workflow.nodes.map((n) => n.id)).not.toContain("faq");
    expect(off.workflow.edges.find((e) => e.id === "b_general")).toMatchObject({
      target: "closing",
      condition: "Anything else",
    });
    expect(codes(off)).toEqual([]);
    expect(shape(off.workflow).map(([id]) => id)).not.toContain("answer");
  });

  test("a tool step is named with its tool before it's bypassed", () => {
    const spec = booking();
    spec.workflow = {
      ...spec.workflow,
      edges: spec.workflow.edges.filter((e) => e.id !== "f_book"),
    };
    spec.workflow = removeNode(spec.workflow, "oops");
    expect(
      (disablePhase(spec, "act") as { confirm: string }).confirm,
    ).toContain("“Book it” (runs the tool book_slot) is removed.");
  });

  test("a removed collection step is named with what it collects", () => {
    const spec = booking();
    spec.workflow = {
      ...spec.workflow,
      edges: spec.workflow.edges.filter((e) => e.id !== "x_details"),
    };
    expect(
      (disablePhase(spec, "collect") as { confirm: string }).confirm,
    ).toContain("“Collect the details” (collects date) is removed.");
  });

  test("turning a phase off is refused when it would make a step loop onto itself", () => {
    const spec = minimal();
    spec.workflow = {
      nodes: [
        ...spec.workflow.nodes,
        { id: "ask", type: "llm_response", name: "Ask what they need" },
      ],
      edges: [
        { id: "e1", source: "start", target: "greet", kind: "next" },
        { id: "e2", source: "greet", target: "ask", kind: "next" },
        { id: "e3", source: "ask", target: "answer", kind: "next" },
        { id: "e4", source: "answer", target: "end", kind: "next" },
        { id: "f4", source: "answer", target: "ask", kind: "fallback" },
      ],
    };
    expect(codes(spec)).toEqual([]);
    // leaving out "ask" would point the fallback from "answer" back at "answer" itself
    expect(disablePhase(spec, "answer", true)).toEqual({
      reason: 'Not possible: "Answer" connects to itself; use a retry step.',
    });
    // the gas agent's collection phase: the confirmation goes back to the order collection
    expect(disablePhase(gas(), "collect", true)).toHaveProperty("reason");
  });

  test("turning a phase off is refused when it would connect two steps twice", () => {
    const spec = minimal();
    spec.workflow = {
      nodes: [
        { id: "start", type: "call_start", name: "Call received" },
        { id: "greet", type: "greeting", name: "Greeting", say: "Namaste." },
        { id: "ask", type: "user_input", name: "Ask" },
        { id: "look", type: "knowledge_retrieval", name: "Look it up" },
        { id: "end", type: "call_ending", name: "Goodbye" },
      ],
      edges: [
        { id: "e1", source: "start", target: "greet", kind: "next" },
        { id: "e2", source: "greet", target: "ask", kind: "next" },
        { id: "e3", source: "ask", target: "look", kind: "next" },
        { id: "f3", source: "ask", target: "end", kind: "fallback" },
        { id: "e4", source: "look", target: "end", kind: "next" },
      ],
    };
    expect(codes(spec)).toEqual([]);
    expect(disablePhase(spec, "answer", true)).toEqual({
      reason:
        "That would connect “Ask” to “Goodbye” twice. Change it in the detailed flow.",
    });
  });

  test("phases that can't be turned off safely say why", () => {
    expect(disablePhase(gas(), "greeting")).toEqual({
      reason: "Every call needs this phase.",
    });
    expect(disablePhase(gas(), "act")).toMatchObject({
      reason: expect.stringContaining(
        "“Fetch delivery status” has other ways out",
      ),
    });
    expect(disablePhase(gas(), "handoff")).toMatchObject({
      reason: expect.stringContaining("nowhere to go"),
    });
    expect(disablePhase(gas(), "understand")).toMatchObject({
      reason: expect.stringContaining("other ways out"),
    });
  });

  test("error handling can be turned off: the failure path then goes straight on", () => {
    const spec = booking();
    const off = applied(spec, disablePhase(spec, "errors", true));
    expect(off.workflow.edges.find((e) => e.id === "f_book")).toMatchObject({
      source: "book",
      target: "person",
      kind: "fallback",
    });
    expect(codes(off)).toEqual([]);
  });

  test("a condition is a branch on the decision step; removing one asks first", () => {
    const spec = gas();
    const added = applied(
      spec,
      addCondition(spec, "intent", " Caller wants a callback ", "handoff"),
    );
    const branch = added.workflow.edges.at(-1);
    expect(branch).toMatchObject({
      source: "intent",
      target: "handoff",
      kind: "branch",
      condition: "Caller wants a callback",
    });
    expect(codes(added)).toEqual([]);

    expect(removeCondition(added, branch!.id)).toMatchObject({
      confirm: expect.stringContaining(
        "will no longer go to “Transfer to staff”",
      ),
    });
    expect(
      applied(added, removeCondition(added, branch!.id, true)).workflow,
    ).toEqual(spec.workflow);
    // removing the only way to the FAQ steps would strand them
    expect(removeCondition(spec, "b_general", true)).toMatchObject({
      reason: expect.stringContaining("No path from the call start"),
    });
    expect(addCondition(spec, "greet", "x", "handoff")).toEqual({
      reason: "Only decision steps can have conditions.",
    });
  });

  test("what happens if a step fails maps onto its fallback connection", () => {
    const spec = gas();
    expect(failureOf(spec.workflow, "identify")).toEqual({ kind: "ask" });
    expect(failureOf(spec.workflow, "place_order")).toEqual({
      kind: "handoff",
    });
    expect(failureOf(spec.workflow, "confirm")).toMatchObject({
      kind: "custom",
    });

    const handoff = applied(spec, setFailure(spec, "identify", "handoff"));
    expect(failureOf(handoff.workflow, "identify")).toEqual({
      kind: "handoff",
    });
    expect(codes(handoff)).toEqual([]);

    // replacing an existing failure path asks first
    expect(setFailure(spec, "place_order", "ask")).toMatchObject({
      confirm: expect.stringContaining("now goes to “Transfer to staff”"),
    });
    const asks = applied(spec, setFailure(spec, "place_order", "ask", true));
    expect(failureOf(asks.workflow, "place_order")).toEqual({ kind: "ask" });
    expect(setFailure(spec, "place_order", "end", true)).toEqual({
      reason: "It already goes to “Close the call”.",
    });
    expect(setFailure(spec, "confirm", "end", true)).toMatchObject({
      reason: expect.stringContaining("Change that in the detailed flow"),
    });
    expect(setFailure(minimal(), "answer", "handoff")).toMatchObject({
      reason: expect.stringContaining("no hand-over step"),
    });
  });

  test("without a fallback, the escalation connection is the failure path, as on calls", () => {
    const spec = booking();
    expect(failureOf(spec.workflow, "details")).toMatchObject({
      kind: "custom",
      edge: { id: "x_details", target: "person" },
    });
    expect(setFailure(spec, "details", "end", true)).toMatchObject({
      reason: expect.stringContaining("Change that in the detailed flow"),
    });

    spec.workflow.edges = spec.workflow.edges.map((e) =>
      e.id === "x_details" ? { ...e, condition: undefined } : e,
    );
    const plain = AgentSpec.parse(spec);
    expect(failureOf(plain.workflow, "details")).toEqual({ kind: "handoff" });
    expect(setFailure(plain, "details", "ask")).toMatchObject({
      confirm: expect.stringContaining("now goes to “Transfer to staff”"),
    });
    const asks = applied(plain, setFailure(plain, "details", "ask", true));
    expect(asks.workflow.edges.some((e) => e.id === "x_details")).toBe(false);
    expect(failureOf(asks.workflow, "details")).toEqual({ kind: "ask" });
  });

  test("an edit keeps a flow's existing problems as they are, and adds none", () => {
    const spec = gas();
    spec.workflow = updateNode(spec.workflow, "greet", { say: "" });
    expect(codes(spec)).toEqual(["greeting_without_say"]);
    const changed = applied(spec, setFailure(spec, "identify", "end"));
    expect(codes(changed)).toEqual(["greeting_without_say"]);
  });

  test("a change in the detailed editor shows in the simple view", () => {
    const spec = gas();
    spec.workflow = connect(
      spec.workflow,
      "collect_order",
      "handoff",
      "fallback",
    ).workflow;
    expect(failureOf(spec.workflow, "collect_order")).toEqual({
      kind: "handoff",
    });
    spec.workflow = removeNode(spec.workflow, "ticket");
    expect(shape(spec.workflow)).toContainEqual([
      "act",
      ["fetch_status", "price", "place_order"],
    ]);
  });
});
