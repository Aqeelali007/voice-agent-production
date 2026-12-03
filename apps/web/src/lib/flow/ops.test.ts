import { readFileSync } from "node:fs";

import {
  AgentSpec,
  type NodeType,
  validateWorkflow,
} from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import {
  connect,
  removeEdge,
  removeNode,
  uniqueId,
  updateEdge,
  updateNode,
  type Workflow,
} from "@/lib/flow/ops";
import { listProblems } from "@/lib/flow/problems";

const withStep = (w: Workflow, id: string, type: NodeType): Workflow => ({
  ...w,
  nodes: [...w.nodes, { id, type, name: id }],
});

const gas = () =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );

describe("flow editing", () => {
  test("new ids are unique", () => {
    const w = gas().workflow;
    expect(uniqueId(w, "greet")).toBe("greet_2");
    expect(uniqueId(withStep(w, "greet_2", "retry"), "greet")).toBe("greet_3");
    expect(uniqueId(w, "retry")).toBe("retry");
  });

  test("editing a step keeps its id, and an emptied optional field is removed", () => {
    const w = updateNode(gas().workflow, "greet", { name: "Hello", say: "" });
    const greet = w.nodes.find((n) => n.id === "greet");
    expect(greet).toEqual({ id: "greet", type: "greeting", name: "Hello" });
    expect(
      validateWorkflow({ ...gas(), workflow: w }).map((i) => i.code),
    ).toEqual(["greeting_without_say"]);
  });

  test("an emptied name stays empty (and is reported), unlike optional text", () => {
    const spec = gas();
    spec.workflow = updateNode(spec.workflow, "greet", { name: "" });
    expect(spec.workflow.nodes.find((n) => n.id === "greet")?.name).toBe("");
    expect(listProblems(spec)).toContainEqual({
      message: "Name can't be empty.",
      code: "empty_text",
      field: "name",
      node: "greet",
    });
  });

  test("removing a step removes its connections", () => {
    const w = removeNode(gas().workflow, "faq");
    expect(w.nodes.some((n) => n.id === "faq")).toBe(false);
    expect(w.edges.some((e) => e.source === "faq" || e.target === "faq")).toBe(
      false,
    );
  });

  test("a new connection gets the usual kind for its source step", () => {
    const base = withStep(gas().workflow, "llm_response", "llm_response");
    const fromDecision = connect(base, "intent", "llm_response");
    expect(fromDecision.workflow.edges.at(-1)).toMatchObject({
      kind: "branch",
      source: "intent",
    });
    const fromStepWithNext = connect(base, "tell_status", "llm_response");
    expect(fromStepWithNext.workflow.edges.at(-1)).toMatchObject({
      kind: "fallback",
    });
    const fromNewStep = connect(base, "llm_response", "closing");
    expect(fromNewStep.workflow.edges.at(-1)).toMatchObject({ kind: "next" });
  });

  test("a second connection between the same steps, a self-connection or an unknown step is ignored", () => {
    const w = gas().workflow;
    expect(connect(w, "start", "greet").id).toBeUndefined(); // already connected
    expect(connect(w, "start", "greet", "fallback").id).toBeUndefined();
    expect(connect(w, "greet", "greet").id).toBeUndefined();
    expect(connect(w, "greet", "nowhere").id).toBeUndefined();
  });

  test("connections can be changed and removed", () => {
    let w = updateEdge(gas().workflow, "b_general", { condition: "" });
    expect(w.edges.find((e) => e.id === "b_general")).not.toHaveProperty(
      "condition",
    );
    w = updateEdge(w, "b_general", {
      kind: "fallback",
      condition: "Anything else",
    });
    expect(w.edges.find((e) => e.id === "b_general")).toMatchObject({
      kind: "fallback",
    });
    w = removeEdge(w, "b_general");
    expect(w.edges.some((e) => e.id === "b_general")).toBe(false);
  });

  test("the result of every operation is still a valid spec shape", () => {
    let w = gas().workflow;
    w = withStep(w, "information_collection", "information_collection");
    w = connect(w, "information_collection", "closing").workflow;
    w = updateNode(w, "information_collection", { name: "Collect details" });
    w = removeNode(w, "faq");
    expect(AgentSpec.safeParse({ ...gas(), workflow: w }).success).toBe(true);
  });
});

describe("flow problems", () => {
  test("an empty name is a problem on its step, in plain words", () => {
    const spec = gas();
    spec.workflow = updateNode(spec.workflow, "greet", { name: " " });
    expect(listProblems(spec)).toContainEqual({
      message: "Name can't be empty.",
      code: "empty_text",
      field: "name",
      node: "greet",
    });
  });

  test("flow rules are reported once the shape is valid", () => {
    const spec = gas();
    spec.workflow = removeEdge(spec.workflow, "e_start");
    expect(listProblems(spec)).toContainEqual(
      expect.objectContaining({ code: "start_outgoing", node: "start" }),
    );
  });
});
