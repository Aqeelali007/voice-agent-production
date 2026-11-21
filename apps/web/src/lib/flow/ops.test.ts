import { readFileSync } from "node:fs";

import { AgentSpec, validateWorkflow } from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import {
  addNode,
  connect,
  removeEdge,
  removeNode,
  uniqueId,
  updateEdge,
  updateNode,
} from "@/lib/flow/ops";
import { layoutWorkflow } from "@/lib/flow/layout";
import { listProblems } from "@/lib/flow/problems";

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
  test("new steps get unique ids", () => {
    const w = gas().workflow;
    expect(uniqueId(w, "greet")).toBe("greet_2");
    const first = addNode(w, "retry", { x: 0, y: 0 });
    const second = addNode(first.workflow, "retry", { x: 0, y: 0 });
    expect([first.id, second.id]).toEqual(["retry", "retry_2"]);
    expect(second.workflow.nodes.at(-1)).toEqual({
      id: "retry_2",
      type: "retry",
      name: "Retry",
      position: { x: 0, y: 0 },
    });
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
    const base = addNode(gas().workflow, "llm_response", {
      x: 0,
      y: 0,
    }).workflow;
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
    w = addNode(w, "information_collection", { x: 10, y: 20 }).workflow;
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

  test("ELK places every step without overlaps", async () => {
    const laid = await layoutWorkflow(gas().workflow);
    const boxes = laid.nodes.map((n) => n.position!);
    expect(
      boxes.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    ).toBe(true);
    const key = (p: { x: number; y: number }) =>
      `${Math.round(p.x)}:${Math.round(p.y)}`;
    expect(new Set(boxes.map(key)).size).toBe(boxes.length);
    const start = laid.nodes.find((n) => n.id === "start")!.position!;
    const closing = laid.nodes.find((n) => n.id === "closing")!.position!;
    expect(start.y).toBeLessThan(closing.y); // top to bottom along the call
  });
});
