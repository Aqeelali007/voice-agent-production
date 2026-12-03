import { readFileSync } from "node:fs";

import { AgentSpec } from "@voice/agent-config";
import { describe, expect, test, vi } from "vitest";

import { BUILDER_HOW, jumpTo, todosOf } from "@/lib/flow/guide";
import { updateNode } from "@/lib/flow/ops";

const minimal = () =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../../packages/agent-config/fixtures/spec/valid/minimal-receptionist-hindi.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );

/** A greeting with no words, a decision with one condition and a step nothing reaches, listed out of call order. */
function unfinished(): AgentSpec {
  const spec = minimal();
  spec.workflow = {
    nodes: [
      { id: "start", type: "call_start", name: "Call received" },
      { id: "orphan", type: "llm_response", name: "Old answer" },
      { id: "decide", type: "decision_branch", name: "What do they want" },
      { id: "greet", type: "greeting", name: "Greeting" },
      { id: "answer", type: "llm_response", name: "Answer" },
      { id: "end", type: "call_ending", name: "Goodbye" },
    ],
    edges: [
      { id: "e1", source: "start", target: "greet", kind: "next" },
      { id: "e2", source: "greet", target: "decide", kind: "next" },
      {
        id: "b1",
        source: "decide",
        target: "answer",
        kind: "branch",
        condition: "asks a question",
      },
      { id: "e3", source: "answer", target: "end", kind: "next" },
      { id: "e4", source: "orphan", target: "end", kind: "next" },
    ],
  };
  return spec;
}

describe("call script to-do list", () => {
  test("a finished script has nothing left", () => {
    expect(todosOf(minimal())).toEqual([]);
  });

  test("lists each problem in call order, with what, where and how", () => {
    const todos = todosOf(unfinished());
    expect(todos.map((t) => t.step?.id)).toEqual(["greet", "decide", "orphan"]);
    const [greet, decide, orphan] = todos;

    expect(greet).toMatchObject({
      what: "The greeting “Greeting” has no words yet, so callers would hear nothing.",
      where: "Greeting · step “Greeting”",
      how: "Open the step “Greeting” and write what the agent says when it answers the call.",
      field: "greet-say",
    });
    expect(decide).toMatchObject({
      what: "“What do they want” is a decision step with only one condition; it needs at least two.",
      where: "Understand the need · step “What do they want”",
      field: "decide-new-condition",
    });
    expect(decide!.ask).toBeUndefined();
    // Rewiring isn't done by hand here: the builder gets a sentence to act on.
    expect(orphan).toMatchObject({
      what: "No path from the start of the call reaches “Old answer”.",
      how: BUILDER_HOW,
      ask: "Connect the step “Old answer” so calls can reach it, or remove it.",
    });
    expect(orphan!.field).toBeUndefined();
  });

  test("flow-wide problems come first or last, and a missing greeting is listed", () => {
    const spec = minimal();
    spec.workflow = {
      nodes: spec.workflow.nodes.filter((n) => n.type !== "greeting"),
      edges: [
        { id: "e1", source: "start", target: "answer", kind: "next" },
        { id: "e3", source: "answer", target: "end", kind: "next" },
      ],
    };
    expect(todosOf(spec)).toEqual([
      expect.objectContaining({
        what: "The call has no opening line, and every call needs the Greeting phase.",
        where: "Whole call script",
        ask: "Add a greeting at the start of the call that says hello and names the business.",
      }),
    ]);
  });

  test("an empty step name is fixed on the step's name field", () => {
    const spec = minimal();
    spec.workflow = updateNode(spec.workflow, "answer", { name: "" });
    expect(todosOf(spec)).toEqual([
      expect.objectContaining({
        what: "A step has no name.",
        field: "answer-name",
        step: { id: "answer", name: "Untitled step" },
      }),
    ]);
  });

  describe("an agent with a prompt but no greeting", () => {
    const noGreeting = (opening: string | undefined, prompt?: string) => {
      const spec = minimal();
      spec.prompt = prompt;
      spec.workflow = {
        nodes: spec.workflow.nodes
          .filter((n) => n.type !== "greeting")
          .map((n) => (n.type === "call_start" ? { ...n, say: opening } : n)),
        edges: [
          { id: "e1", source: "start", target: "answer", kind: "next" },
          { id: "e3", source: "answer", target: "end", kind: "next" },
        ],
      };
      return spec;
    };
    const PROMPT = "## Role\nYou answer.";
    const OPENING =
      "The call has no opening line, and every call needs the Greeting phase.";

    test("with no opening line, the opening-line item is the only one", () => {
      expect(todosOf(noGreeting(undefined, PROMPT)).map((t) => t.what)).toEqual(
        [OPENING],
      );
    });

    test("without a prompt, it keeps its one item", () => {
      expect(todosOf(noGreeting(undefined)).map((t) => t.what)).toEqual([
        OPENING,
      ]);
    });

    test("with an opening line but no greeting step, the problem shows once, with what to ask", () => {
      const todos = todosOf(noGreeting("Namaste", PROMPT));
      expect(todos).toHaveLength(1);
      expect(todos[0]).toMatchObject({
        what: "The call has no Greeting phase.",
        where: "Whole call script",
        how: BUILDER_HOW,
        ask: expect.stringContaining("Add a greeting step"),
      });
    });

    test("another problem is listed as well, in its place", () => {
      const spec = noGreeting(undefined, PROMPT);
      spec.workflow = updateNode(spec.workflow, "answer", { name: "" });
      expect(todosOf(spec).map((t) => t.what)).toEqual([
        OPENING,
        "A step has no name.",
      ]);
    });
  });
});

describe("jumping to a fix", () => {
  function page(reduceMotion: boolean) {
    const step = { open: false, scrollIntoView: vi.fn(), focus: vi.fn() };
    const field = { scrollIntoView: vi.fn(), focus: vi.fn() };
    const elements: Record<string, unknown> = {
      "step-greet": step,
      "greet-say": field,
    };
    const doc = {
      getElementById: (id: string) => elements[id] ?? null,
      defaultView: { matchMedia: () => ({ matches: reduceMotion }) },
    } as unknown as Document;
    return { doc, step, field };
  }

  test("opens the step and focuses the field that needs input", () => {
    const { doc, step, field } = page(false);
    const [greet] = todosOf(unfinished());
    expect(jumpTo(greet!, doc)).toBe(true);
    expect(step.open).toBe(true);
    expect(field.focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(field.scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "center",
    });
    expect(step.focus).not.toHaveBeenCalled();
  });

  test("scrolls instantly when reduced motion is preferred", () => {
    const { doc, field } = page(true);
    jumpTo(todosOf(unfinished())[0]!, doc);
    expect(field.scrollIntoView).toHaveBeenCalledWith({
      behavior: "auto",
      block: "center",
    });
  });

  test("a builder item has nowhere to jump", () => {
    const { doc } = page(false);
    expect(jumpTo(todosOf(unfinished())[2]!, doc)).toBe(false);
  });
});
