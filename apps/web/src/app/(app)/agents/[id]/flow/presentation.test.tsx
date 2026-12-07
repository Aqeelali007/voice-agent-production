import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { createStore } from "zustand";

import { AgentSpec } from "@voice/agent-config";

import { CallFlow } from "./call-flow";
import { ScriptGuide } from "./script-guide";
import { todosOf } from "@/lib/flow/guide";
import { updateNode } from "@/lib/flow/ops";
import {
  createFlowStore,
  type FlowState,
  FlowStoreContext,
} from "@/lib/flow/store";

const fixture = (name: string) =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        path.resolve(
          process.cwd(),
          `../../packages/agent-config/fixtures/spec/valid/${name}.json`,
        ),
        "utf8",
      ),
    ),
  );
const next = {
  href: "/agents/agent-1/review",
  label: "Next: review and approve",
  why: "Every part of the draft checks out.",
};
const render = (spec: AgentSpec) =>
  renderToStaticMarkup(<CallFlow agentId="agent-1" spec={spec} next={next} />);

/** A greeting with no words, a decision with one condition and a step nothing reaches. */
function unfinished() {
  const spec = fixture("minimal-receptionist-hindi");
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
        condition: "asks",
      },
      { id: "e3", source: "answer", target: "end", kind: "next" },
      { id: "e4", source: "orphan", target: "end", kind: "next" },
    ],
  };
  return spec;
}

describe("call-flow presentation", () => {
  test("renders phase and step copy from a real flow, with no other view mentioned", () => {
    const html = render(fixture("gas-support-telugu"));

    expect(html).toContain("Call phase");
    expect(html).toContain("Move earlier");
    expect(html).toContain("Move later");
    expect(html).toContain("What the agent says");
    expect(html).toContain(
      "How the agent answers: the first thing every caller hears.",
    );
    expect(html).toContain("min-w-0");
    expect(html).not.toMatch(/detailed/i);
  });
});

describe("finish your call script guide", () => {
  test("a complete, saved script is ready, with the next step", () => {
    const html = render(fixture("minimal-receptionist-hindi"));

    expect(html).toMatch(/<section aria-labelledby="script-guide"[^>]*>/);
    expect(html).toContain('role="status"');
    expect(html).toContain("Complete: nothing left to do here");
    expect(html).toContain("Script is ready");
    expect(html).toContain('href="/agents/agent-1/review"');
    expect(html).toContain("Next: review and approve");
    expect(html).toContain("How this page works");
    expect(html).toContain("<details");
  });

  test("lists what's left in call order, with jump buttons and a suggested sentence", () => {
    const html = render(unfinished());

    expect(html).toContain(
      "3 things to finish before this script can be approved",
    );
    expect(html).not.toContain("Script is ready");
    const order = [
      "The greeting “Greeting” has no words yet",
      "is a decision step with only one condition",
      "No path from the start of the call reaches “Old answer”.",
    ].map((text) => html.indexOf(text));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Go to step: Greeting");
    expect(html).toContain("Go to step: What do they want");
    expect(html).not.toContain("Go to step: Old answer");
    // Not fixable by hand: shows a sentence to copy, no link to the builder.
    expect(html).toContain(
      "“Connect the step “Old answer” so calls can reach it, or remove it.”",
    );
    expect(html).toContain('aria-label="Copy the suggested sentence"');
    // The jump targets exist: each step's details and the fields to focus.
    expect(html).toContain('id="step-greet"');
    expect(html).toContain('id="greet-say"');
    expect(html).toContain('id="decide-new-condition"');
    // On the step itself: the problem and what to do about it.
    expect(html).toContain("What to do: ");
    expect(html).toContain(
      "Open the step “Greeting” and write what the agent says when it answers the call.",
    );
  });

  test("a complete script with unsaved edits asks to save first", () => {
    const spec = fixture("minimal-receptionist-hindi");
    const edited = createFlowStore(spec);
    edited
      .getState()
      .setWorkflow(
        updateNode(spec.workflow, "answer", { name: "Answer them" }),
      );
    // A server render reads the store's initial state, so start one from the edited state.
    const store = createStore<FlowState>()(() => edited.getState());
    const html = renderToStaticMarkup(
      <FlowStoreContext value={store}>
        <ScriptGuide todos={todosOf(store.getState().spec)} next={next} />
      </FlowStoreContext>,
    );

    expect(html).toContain("Complete: nothing left to do here");
    expect(html).toContain("Save your changes first");
    expect(html).not.toContain("Script is ready");
    expect(html).not.toContain("Next: review and approve");
  });
});

describe("step details", () => {
  test("a step that collects details shows them with add and remove", () => {
    const spec = fixture("gas-support-telugu");
    const html = render(spec);
    expect(html).toContain("What it asks for");
    expect(html).toContain("Add detail");
    expect(html).toContain("Saved as ");
  });
});
