import { readFileSync } from "node:fs";

import {
  type AgentSpec,
  EDGE_KINDS,
  NODE_TYPES,
  validateWorkflow,
  type WorkflowEdge,
  type WorkflowNode,
} from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import type { Workflow } from "@/lib/flow/ops";
import { fixFlow, removeSteps } from "@/server/builder/fix-flow";

const fixture = (name: string): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../../packages/agent-config/fixtures/spec/valid/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

const gas = fixture("gas-support-telugu");
const TOOLS = gas.tools.map((t) => t.id);

const node = (
  id: string,
  type: WorkflowNode["type"] = "llm_response",
  more: Partial<WorkflowNode> = {},
): WorkflowNode => ({ id, type, name: id, ...more });

const START = node("start", "call_start");
const GREET = node("greet", "greeting", { say: "Hello." });
const END = node("end", "call_ending", { say: "Thank you." });

/** Steps and links, each link written as "a next b" or "a branch b: the condition". */
const flow = (nodes: WorkflowNode[], lines: string[]): Workflow => ({
  nodes,
  edges: lines.map((line, i): WorkflowEdge => {
    const [link, condition] = line.split(": ");
    const [source, kind, target] = link!.split(" ");
    return {
      id: `e${i}`,
      source: source!,
      target: target!,
      kind: kind as WorkflowEdge["kind"],
      ...(condition && { condition }),
    };
  }),
});
const links = (w: Workflow) =>
  w.edges.map(
    (e) =>
      `${e.source} ${e.kind} ${e.target}${e.condition ? `: ${e.condition}` : ""}`,
  );
const codes = (workflow: Workflow) =>
  validateWorkflow({ ...gas, workflow }).map((i) => i.code);

/** What only the business can decide; every other problem must be fixed. */
const BUSINESS = [
  "greeting_without_say",
  "branch_without_condition",
  "duplicate_condition",
];

describe("fixing a flow", () => {
  test.each([
    "gas-support-telugu",
    "minimal-receptionist-hindi",
    "receptionist-call-limit-and-handoff",
  ])("a valid flow stays the same: %s", (name) => {
    const { workflow, tools } = fixture(name);
    const before = structuredClone(workflow);
    expect(
      fixFlow(
        workflow,
        tools.map((t) => t.id),
      ),
    ).toEqual(before);
    expect(workflow).toEqual(before); // the input isn't changed either
  });

  // name, the flow, a problem it has, the links after
  test.each<[string, Workflow, string, string[]]>([
    [
      "a missing call start is added before the greeting",
      flow(
        [node("ask", "user_input"), GREET, END],
        ["greet next ask", "ask next end"],
      ),
      "no_start",
      ["greet next ask", "ask next end", "start next greet"],
    ],
    [
      "an extra call start is removed",
      flow(
        [START, node("start_2", "call_start"), GREET, END],
        ["start next greet", "start_2 next greet", "greet next end"],
      ),
      "extra_start",
      ["start next greet", "greet next end"],
    ],
    [
      "a link back to the call start ends the call instead",
      flow([START, GREET, END], ["start next greet", "greet next start"]),
      "start_has_incoming",
      ["start next greet", "greet next end"],
    ],
    [
      "a call start without a link leads to the greeting",
      flow([START, GREET, END], ["greet next end"]),
      "start_outgoing",
      ["greet next end", "start next greet"],
    ],
    [
      "a call start with several links keeps its next one",
      flow(
        [START, GREET, END],
        ["start fallback end", "start next greet", "greet next end"],
      ),
      "start_outgoing",
      ["start next greet", "greet next end"],
    ],
    [
      "a repeated step id keeps the first step",
      flow(
        [START, GREET, node("greet"), END],
        ["start next greet", "greet next end"],
      ),
      "duplicate_id",
      ["start next greet", "greet next end"],
    ],
    [
      "a broken normal link ends the call instead",
      flow([START, GREET, END], ["start next greet", "greet next nowhere"]),
      "dangling_edge",
      ["start next greet", "greet next end"],
    ],
    [
      "a broken normal link is replaced even when the step still has a fallback",
      flow(
        [START, GREET, node("ask", "user_input"), node("help"), END],
        [
          "start next greet",
          "greet next ask",
          "ask next nowhere",
          "ask fallback help",
          "help next end",
        ],
      ),
      "dangling_edge",
      [
        "start next greet",
        "greet next ask",
        "ask fallback help",
        "help next end",
        "ask next end",
      ],
    ],
    [
      "a link from a step to itself is removed",
      flow(
        [START, GREET, END],
        ["start next greet", "greet fallback greet", "greet next end"],
      ),
      "self_loop",
      ["start next greet", "greet next end"],
    ],
    [
      "an unreachable step is removed with its links",
      flow(
        [START, GREET, node("lost"), END],
        ["start next greet", "greet next end", "lost next end"],
      ),
      "unreachable",
      ["start next greet", "greet next end"],
    ],
    [
      "a dead end leads to the call ending",
      flow(
        [START, GREET, node("more", "user_input"), END],
        ["start next greet", "greet next end", "greet fallback more"],
      ),
      "dead_end",
      [
        "start next greet",
        "greet next end",
        "greet fallback more",
        "more next end",
      ],
    ],
    [
      "a loop that never ends gets a way out",
      flow(
        [START, GREET, node("a"), node("b"), END],
        ["start next greet", "greet next a", "a next b", "b next a"],
      ),
      "dead_end",
      [
        "start next greet",
        "greet next a",
        "a next b",
        "b next a",
        "b fallback end",
      ],
    ],
    [
      "a loop of lines said straight through is broken: callers could never take a fallback there",
      flow(
        [START, GREET, node("sorry", "error_handling", { say: "Sorry." }), END],
        ["start next greet", "greet next sorry", "sorry next greet"],
      ),
      "dead_end",
      ["start next greet", "greet next sorry", "sorry next end"],
    ],
    [
      "a missing call ending is added",
      flow([START, GREET], ["start next greet"]),
      "no_ending",
      ["start next greet", "greet next call_ending"],
    ],
    [
      "a flow that only hands over still gets its call ending",
      flow(
        [START, GREET, node("person", "human_handoff")],
        ["start next greet", "greet next person"],
      ),
      "no_ending",
      ["start next greet", "greet next person", "person fallback call_ending"],
    ],
    [
      "an extra next link is a fallback if it says when, and removed if it doesn't",
      flow(
        [START, GREET, node("ask", "user_input"), node("more"), END],
        [
          "start next greet",
          "greet next ask",
          "ask next end",
          "ask next more: Caller wants more",
          "more next end",
          "more next ask",
        ],
      ),
      "multiple_next",
      [
        "start next greet",
        "greet next ask",
        "ask next end",
        "ask fallback more: Caller wants more",
        "more next end",
      ],
    ],
    [
      "a lone branch out of a normal step becomes its next link",
      flow(
        [START, GREET, END],
        ["start next greet", "greet branch end: Caller is done"],
      ),
      "branch_from_non_branching",
      ["start next greet", "greet next end"],
    ],
    [
      "a next link out of a decision is a branch if it says when, and a fallback if it doesn't",
      flow(
        [START, GREET, node("d", "decision_branch"), node("a"), END],
        [
          "start next greet",
          "greet next d",
          "d branch greet: A",
          "d next a: B",
          "d next end",
          "a next end",
        ],
      ),
      "next_from_branching",
      [
        "start next greet",
        "greet next d",
        "d branch greet: A",
        "d branch a: B",
        "d fallback end",
        "a next end",
      ],
    ],
    [
      "the same branch twice is kept once",
      flow(
        [START, GREET, node("d", "condition"), node("a"), END],
        [
          "start next greet",
          "greet next d",
          "d branch a: Yes",
          "d branch a: yes",
          "d branch end: No",
          "a next end",
        ],
      ),
      "duplicate_condition",
      [
        "start next greet",
        "greet next d",
        "d branch a: Yes",
        "d branch end: No",
        "a next end",
      ],
    ],
    [
      "after the call ends, only post-call actions follow",
      flow(
        [START, GREET, END, node("save", "post_call_action")],
        [
          "start next greet",
          "greet next end",
          "end next save",
          "end fallback greet",
        ],
      ),
      "ending_continues",
      ["start next greet", "greet next end", "end next save"],
    ],
    [
      "a post-call action reached during the call ends the call first",
      flow(
        [START, GREET, END, node("save", "post_call_action")],
        ["start next greet", "greet next save", "end next save"],
      ),
      "post_call_too_early",
      ["start next greet", "greet next end", "end next save"],
    ],
  ])("%s", (_, broken, problem, after) => {
    expect(codes(broken)).toContain(problem);
    const fixed = fixFlow(broken, TOOLS);
    expect(codes(fixed)).toEqual([]);
    expect(links(fixed)).toEqual(after);
    expect(fixFlow(fixed, TOOLS)).toEqual(fixed);
  });

  test("repeated connection ids are made unique", () => {
    const broken = flow(
      [START, GREET, END],
      ["start next greet", "greet next end"],
    );
    broken.edges[1]!.id = "e0";
    expect(codes(broken)).toEqual(["duplicate_id"]);
    expect(fixFlow(broken, TOOLS).edges.map((e) => e.id)).toEqual([
      "e0",
      "e0_2",
    ]);
  });

  test.each([
    { exits: ["d branch a: A"], after: "d next a" },
    { exits: ["d branch a: A", "d branch gone: B"], after: "d next a" },
    { exits: ["d branch gone: A", "d branch d: B"], after: "d next end" },
    { exits: [], after: "d next end" },
    { exits: ["d fallback a"], after: "d next end" },
  ])(
    "a decision without two valid branches becomes a normal step: $exits",
    ({ exits, after }) => {
      const broken = flow(
        [
          START,
          GREET,
          node("d", "intent_classification", { expects: "A or B" }),
          node("a"),
          END,
        ],
        ["start next greet", "greet next d", ...exits, "a next end"],
      );
      expect(codes(broken)).toContain("too_few_branches");
      const fixed = fixFlow(broken, TOOLS);
      expect(fixed.nodes[2]).toEqual(
        node("d", "llm_response", { expects: "A or B" }),
      );
      expect(links(fixed)).toContain(after);
      expect(codes(fixed)).toEqual([]);
      expect(fixFlow(fixed, TOOLS)).toEqual(fixed);
    },
  );

  test("a normal step with several branches becomes the decision it was drawn as", () => {
    const broken = flow(
      [START, GREET, node("ask", "user_input"), node("a"), END],
      [
        "start next greet",
        "greet next ask",
        "ask branch a: A",
        "ask branch end: B",
        "a next end",
      ],
    );
    expect(codes(broken)).toContain("branch_from_non_branching");
    const fixed = fixFlow(broken, TOOLS);
    expect(fixed.nodes[2]!.type).toBe("decision_branch");
    expect(fixed.edges).toEqual(broken.edges);
    expect(codes(fixed)).toEqual([]);
  });

  test.each<[string, string, Partial<WorkflowNode>]>([
    [
      "a tool step without a tool",
      "missing_tool",
      { type: "tool_execution", tool: undefined },
    ],
    [
      "a tool step with an unknown tool",
      "unknown_tool",
      { type: "api_request", tool: "gone" },
    ],
    [
      "a customer step without fields",
      "missing_fields",
      { type: "customer_identification" },
    ],
    [
      "a collection step without fields",
      "missing_fields",
      { type: "information_collection", fields: [] },
    ],
  ])(
    "%s becomes a response that never claims the action was done",
    (_, problem, more) => {
      const booked = node("book", "llm_response", {
        purpose: "Say it's booked",
        instructions: "Book it and say it's booked.",
        say: "Your slot is booked.",
        expects: "Thanks for getting it booked",
        max_retries: 2,
        ...more,
      });
      const broken = flow(
        [START, GREET, booked, END],
        ["start next greet", "greet next book", "book next end"],
      );
      expect(codes(broken)).toContain(problem);
      const fixed = fixFlow(broken, TOOLS);
      expect(fixed.nodes[2]).toEqual({
        id: "book",
        type: "llm_response",
        name: "book",
        instructions: expect.stringContaining(
          "Never say or suggest that it was",
        ),
      });
      expect(codes(fixed)).toEqual([]);
      expect(fixFlow(fixed, TOOLS)).toEqual(fixed);
    },
  );

  test("an unknown tool on another kind of step, and a field collected twice, are dropped", () => {
    const phone = {
      name: "phone",
      description: "Phone",
      type: "phone",
      required: true,
    } as const;
    const broken = flow(
      [
        START,
        { ...GREET, tool: "gone" },
        node("ask", "information_collection", {
          fields: [phone, { ...phone, required: false }],
        }),
        END,
      ],
      ["start next greet", "greet next ask", "ask next end"],
    );
    expect(codes(broken)).toEqual(["unknown_tool", "duplicate_field"]);
    const fixed = fixFlow(broken, TOOLS);
    expect(fixed.nodes[1]).toEqual(GREET);
    expect(fixed.nodes[2]!.fields).toEqual([phone]);
  });

  test("a greeting that leads nowhere carries on with the steps after it, so they aren't lost", () => {
    const fixed = fixFlow(
      flow(
        [START, GREET, node("ask", "user_input"), END],
        ["start next greet", "ask next end"],
      ),
      TOOLS,
    );
    expect(links(fixed)).toEqual([
      "start next greet",
      "ask next end",
      "greet next ask",
    ]);
  });

  test("a dead end never gets another path's goodbye", () => {
    const fixed = fixFlow(
      flow(
        [
          START,
          GREET,
          node("d", "condition"),
          node("placed", "call_ending", { say: "Your order is placed." }),
          node("no", "call_ending", { say: "Your order is cancelled." }),
          node("faq"),
        ],
        [
          "start next greet",
          "greet next d",
          "d branch placed: A",
          "d branch no: B",
          "d branch faq: C",
        ],
      ),
      TOOLS,
    );
    expect(links(fixed)).toContain("faq next call_ending");
    expect(fixed.nodes.at(-1)).toEqual({
      id: "call_ending",
      type: "call_ending",
      name: "Call ending", // no line of its own: the runtime says its plain goodbye
    });
  });

  test("problems that need a business decision stay", () => {
    const undecided = flow(
      [
        START,
        node("greet", "greeting"),
        node("d", "condition"),
        node("a"),
        node("b"),
        node("c"),
        END,
      ],
      [
        "start next greet",
        "greet next d",
        "d branch a",
        "d branch b: Yes",
        "d branch c: yes",
        "a next end",
        "b next end",
        "c next end",
      ],
    );
    expect(fixFlow(undecided, TOOLS)).toEqual(undecided);
    expect(codes(undecided).sort()).toEqual([...BUSINESS].sort());
  });

  test("any flow comes out sound, and fixing it again changes nothing", () => {
    let seed = 7; // the same flows every run
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    for (let run = 0; run < 3000; run++) {
      const size = 1 + random(8);
      const id = () => `n${random(size + 1)}`; // sometimes a step that doesn't exist
      const messy: Workflow = {
        nodes: Array.from({ length: size }, (_, i) => ({
          ...node(
            random(8) ? `n${i}` : id(), // sometimes an id that's taken
            NODE_TYPES[random(NODE_TYPES.length)],
          ),
          ...(random(2) && { tool: random(2) ? TOOLS[0]! : "gone" }),
          ...(random(2) && { say: "Hello." }),
        })),
        edges: Array.from({ length: random(size * 2 + 1) }, () => ({
          id: `e${random(size * 2)}`,
          source: id(),
          target: id(),
          kind: EDGE_KINDS[random(EDGE_KINDS.length)]!,
          ...(random(2) && { condition: `c${random(3)}` }),
        })),
      };
      const fixed = fixFlow(messy, TOOLS);
      const at = JSON.stringify(messy);
      expect(
        codes(fixed).filter((code) => !BUSINESS.includes(code)),
        at,
      ).toEqual([]);
      expect(fixFlow(fixed, TOOLS), at).toEqual(fixed);

      // nor does removing steps from it add a problem of any kind
      const gone = new Set(
        fixed.nodes
          .filter((n) => n.type !== "call_start" && !random(3))
          .map((n) => n.id),
      );
      const left = fixFlow(removeSteps(fixed, gone), TOOLS);
      const problems = codes(fixed);
      for (const code of codes(left)) {
        expect(problems, at).toContain(code);
        problems.splice(problems.indexOf(code), 1);
      }
    }
  }, 60_000); // 3,000 generated flows: seconds, not milliseconds
});

describe("removing steps", () => {
  const without = (w: Workflow, ...ids: string[]) =>
    fixFlow(removeSteps(w, new Set(ids)), TOOLS);

  test("a whole path: its branch goes, and a decision left with one branch is a normal step", () => {
    const left = without(gas.workflow, "complaint", "ticket");
    expect(codes(left)).toEqual([]);
    expect(links(left).join()).not.toMatch(/complaint|ticket/);
    expect(left.nodes.find((n) => n.id === "intent")?.type).toBe(
      "intent_classification",
    );

    const one = without(
      gas.workflow,
      ...["complaint", "ticket", "faq", "answer"],
      ...["identify", "fetch_status", "tell_status", "tool_failed"],
    );
    expect(codes(one)).toEqual([]);
    expect(one.nodes.find((n) => n.id === "intent")?.type).toBe("llm_response");
    expect(links(one)).toContain("intent next collect_order");
  });

  test("a step in the middle of a normal path, and a chain of them, are skipped", () => {
    expect(links(without(gas.workflow, "price"))).toContain(
      "collect_order next confirm",
    );
    const chain = without(gas.workflow, "price", "confirm");
    expect(links(chain)).toContain("collect_order next place_order");
    expect(codes(chain)).toEqual([]);
  });

  test("fallback and escalation links into a removed step are dropped", () => {
    const left = without(gas.workflow, "handoff", "tool_failed");
    expect(links(left).join()).not.toMatch(/handoff|tool_failed/);
    expect(codes(left)).toEqual([]);
  });

  test("a loop of removed steps ends the call instead of hanging", () => {
    const looped = flow(
      [START, GREET, node("ask", "user_input"), node("a"), node("b"), END],
      [
        "start next greet",
        "greet next ask",
        "ask next a",
        "a next b",
        "b next a",
        "b fallback end",
      ],
    );
    expect(codes(looped)).toEqual([]);
    expect(links(without(looped, "a", "b"))).toEqual([
      "start next greet",
      "greet next ask",
      "ask next end",
    ]);
  });

  test("a removed decision leads to its one branch that's left, or ends the call if there are more", () => {
    const decision = flow(
      [
        START,
        GREET,
        node("ask", "user_input"),
        node("d", "condition"),
        node("a"),
        node("b"),
        node("c"),
        END,
      ],
      [
        "start next greet",
        "greet next ask",
        "ask next d",
        "d branch a: A",
        "d branch b: B",
        "d branch c: C",
        "a next end",
        "b next end",
        "c next end",
      ],
    );
    expect(links(without(decision, "d", "a", "b"))).toContain("ask next c");
    expect(links(without(decision, "d"))).toContain("ask next end");
  });

  test("a step whose only way on was removed doesn't keep just its fallback", () => {
    const left = without(
      flow(
        [
          START,
          GREET,
          node("ask", "user_input"),
          node("send"),
          node("help", "human_handoff"),
          END,
        ],
        [
          "start next greet",
          "greet next ask",
          "ask next send",
          "ask fallback help",
          "send fallback end",
        ],
      ),
      "send",
    );
    expect(links(left)).toEqual([
      "start next greet",
      "greet next ask",
      "ask fallback help",
      "ask next end",
    ]);
    expect(codes(left)).toEqual([]);
  });
});
