import { readFileSync } from "node:fs";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { AgentSpec, validateWorkflow } from "@voice/agent-config";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { bakeryResponse } from "@/server/builder/bakery-response";
import {
  buildAgent,
  closingFlags,
  isUsable,
  LONGEST_PROMPT,
  makeFlexible,
  questionsFor,
  unconfirmedWrites,
} from "@/server/builder/build-agent";
import { defaultVoice } from "@/server/builder/builder";
import { Answers, GeneratedAgent } from "@/server/builder/schemas";

type Question = GeneratedAgent["questions"][number];
type Answer = Answers[string];
type Language = AgentSpec["languages"]["primary"];

const answer = (over: Partial<Answer> = {}): Answer => ({
  skipped: false,
  options: [],
  text: "",
  ...over,
});
const build = (
  response = bakeryResponse(),
  answers: Answers = {},
  language: Language | null = null,
) =>
  buildAgent(response, {
    answers,
    language,
    voiceFor: defaultVoice,
    documentIds: [],
  });
const stepIds = (agent: { spec: AgentSpec }) =>
  agent.spec.workflow.nodes.map((n) => n.id);
const toolIds = (agent: { spec: AgentSpec }) =>
  agent.spec.tools.map((t) => t.id);
const asking = (...questions: (string | Partial<Question>)[]) => ({
  ...bakeryResponse(),
  questions: questions.map((q, i) => ({
    id: `q${i + 1}`,
    topic: "policies" as const,
    question: `Question ${i + 1}?`,
    detail: `detail ${i + 1}`,
    multiple: false,
    options: [],
    skip_turns_off: [],
    ...(typeof q === "string" ? { question: q } : q),
  })),
});
/** The lines of one section of the prompt, or undefined if it isn't there. */
const section = (prompt: string, name: string) =>
  prompt
    .split("\n\n")
    .find((part) => part.startsWith(`## ${name}\n`))
    ?.split("\n")
    .slice(1);

describe("the response", () => {
  /** Every schema inside a JSON Schema, wherever it's nested. */
  const inside = (schema: unknown): Record<string, unknown>[] =>
    Array.isArray(schema)
      ? schema.flatMap(inside)
      : schema && typeof schema === "object"
        ? [
            schema as Record<string, unknown>,
            ...Object.values(schema).flatMap(inside),
          ]
        : [];

  test.each([
    ["Claude", zodOutputFormat(GeneratedAgent).schema],
    ["Sarvam", z.toJSONSchema(GeneratedAgent)],
  ])(
    "its schema for %s has questions first and no nullable, union, optional or open parts",
    (_, schema) => {
      expect(Object.keys(schema.properties as object)[0]).toBe("questions");
      expect((schema.required as string[])[0]).toBe("questions");
      const all = inside(schema);
      for (const part of all) {
        for (const union of ["anyOf", "oneOf", "allOf", "nullable", "$ref"])
          expect(part).not.toHaveProperty(union);
        expect(Array.isArray(part.type)).toBe(false);
        expect(part.type).not.toBe("null");
      }
      const objects = all.filter((part) => part.type === "object");
      expect(objects.length).toBeGreaterThan(10);
      for (const object of objects) {
        expect(object.additionalProperties).toBe(false);
        expect(object.required).toEqual(
          Object.keys(object.properties as object),
        );
      }
    },
  );

  test("tools get a role, and a record tool runs after the call instead of as a step", () => {
    const response = bakeryResponse();
    response.tools.find((t) => t.id === "create_ticket")!.role = "record";
    response.post_call_actions = response.post_call_actions.filter(
      (a) => a.tool !== "create_ticket",
    );
    const { spec } = build(response);
    const role = (id: string) => spec.tools.find((t) => t.id === id)!.role;
    expect(role("find_order")).toBe("request");
    expect(role("save_to_crm")).toBe("record");
    expect(role("create_ticket")).toBe("record");
    expect(spec.workflow.nodes.some((n) => n.tool === "create_ticket")).toBe(
      false,
    );
    expect(
      spec.post_call_actions.filter((a) => a.tool === "create_ticket"),
    ).toEqual([
      expect.objectContaining({ type: "tool", tool: "create_ticket" }),
    ]);
    expect(validateWorkflow(spec)).toEqual([]);
  });

  test("stored as JSON, it reads back the same and builds the same agent", () => {
    const response = GeneratedAgent.parse(bakeryResponse());
    expect(response).toEqual(bakeryResponse());
    const stored = GeneratedAgent.parse(JSON.parse(JSON.stringify(response)));
    expect(stored).toEqual(response);
    expect(build(stored)).toEqual(build(response));
  });

  test("harmless differences don't waste the only call", () => {
    const response = JSON.parse(JSON.stringify(bakeryResponse()));
    response.language = "TE_in";
    response.other_languages = ["Hi-in", "ta-IN"];
    response.agent.type = "Order management";
    response.agent.name = ` ${"Sweet ".repeat(30)}`;
    response.agent.description = "";
    response.personality = { tone: "", style: null, formality: "Very" };
    response.questions[0].topic = "Order Process";
    response.questions[0].skip_turns_off = null;
    response.steps.unshift({ id: "start", type: "Call_Start", exits: [] });
    response.steps[1].type = "Greeting";
    response.steps[1].exits[0].kind = "Next";
    response.steps[1].name = null;
    delete response.steps[1].fields;
    response.steps[3].id = "Order ";
    response.steps[3].timeout_secs = "9000";
    response.steps[3].max_retries = 2.6;
    response.steps[3].fields[0].description = "";
    response.steps[3].fields.push({ name: " " }, { name: "Item" });
    response.tools[0].description = "";
    response.post_call_actions[0].description = "";
    delete response.handover;

    const parsed = GeneratedAgent.parse(response);
    expect(GeneratedAgent.parse(parsed)).toEqual(parsed);
    expect(isUsable(parsed)).toBe(true);
    const { spec, problems } = build(parsed, {
      fulfilment: answer({ options: ["Home delivery"] }),
    });
    expect(problems).toEqual([]);
    expect(AgentSpec.parse(spec)).toEqual(spec);
    expect(spec.languages).toMatchObject({
      primary: "te-IN",
      secondary: ["hi-IN"],
    });
    expect(spec.agent.type).toBe("order_management");
    expect(spec.agent.name).toHaveLength(80);
    expect(spec.agent.description).toBe("Take orders and answer questions.");
    expect(spec.workflow.nodes.filter((n) => n.type === "call_start")).toEqual([
      { id: "start", type: "call_start", name: "Call start" },
    ]);
    expect(spec.workflow.nodes.find((n) => n.id === "greet")?.name).toBe(
      "greet",
    );
    expect(spec.workflow.nodes.find((n) => n.id === "order")).toMatchObject({
      timeout_secs: 600,
      max_retries: 3,
      fields: [
        { name: "item", description: "item" },
        { name: "quantity", description: "quantity" },
      ],
    });
  });

  test.each<[string, (response: GeneratedAgent) => void]>([
    ["no steps", (r) => (r.steps = [])],
    [
      "nothing that says what the agent is for",
      (r) => {
        r.role = r.agent.description = r.agent.purpose = "";
      },
    ],
  ])("with %s, it can't become an agent", (_, change) => {
    const response = bakeryResponse();
    expect(isUsable(response)).toBe(true);
    change(response);
    expect(isUsable(response)).toBe(false);
  });
});

describe("the questions", () => {
  const shown = (response: GeneratedAgent) =>
    questionsFor(response).map((q) => q.question);

  test("none, five, and at most five of more", () => {
    expect(questionsFor(asking())).toEqual([]);
    expect(questionsFor(bakeryResponse())).toHaveLength(5);
    const seven = asking("A?", "B?", "C?", "D?", "E?", "F?", "G?");
    expect(shown(seven)).toEqual(["A?", "B?", "C?", "D?", "E?"]);
  });

  test("one that's dropped because there are more than five counts as skipped", () => {
    const six = asking("A?", "B?", "C?", "D?", "E?", {
      detail: "complaints",
      skip_turns_off: ["complaint", "refund", "ticket"],
      options: [{ label: "Yes", rule: "Never applied.", turns_off: [] }],
    });
    const built = build(six, { q6: answer({ options: ["Yes"], text: "Hi" }) });
    expect(built.unanswered).toContain("complaints");
    expect(built.prompt).toContain("hasn't confirmed complaints.");
    expect(built.prompt).not.toContain("Never applied.");
    expect(stepIds(built)).not.toContain("complaint");
  });

  test.each([
    "Which voice should the agent use?",
    "Do you want a male or female voice?",
    "What kind of voice do you prefer?",
    "Should the agent have a South Indian accent?",
    "Which accent would you like?",
    "Which TTS provider do you want?",
    "Which text-to-speech engine should it use?",
    "Do you have a preferred speech to text service?",
    "Which AI model should the agent use?",
    "Should it run on a GPT model?",
    "Which language should the agent speak?",
    "What languages do your customers speak?",
    "What is your preferred language for calls?",
    "In which language should it answer calls?",
    "Which languages do you want to support?",
    "Which languages do you offer support in?",
    "Should the agent speak Telugu or Hindi?",
    "Should it also support English?",
    "Do your callers speak Hindi?",
    "Should calls be answered in English?",
    // the language of the agent or its calls
    "Which language should it use?",
    "What languages do your callers speak?",
    "Should we answer in Telugu or English?",
    "Which language would you like the agent to speak?",
    "Which languages do most of your customers speak?",
    "Which language should the agent use at the start of a call?",
    "What language should calls be in?",
    "Which language should be used on calls?",
    "Which language do you prefer?",
    "What should the default language be?",
    "What is the main language your patients speak?",
    "What is your customers' main language?",
    "Would you prefer Telugu or English for calls?",
    "Should the agent greet callers in Telugu, Hindi or English?",
    "Should the agent speak to customers in Telugu?",
    "Do your customers speak Hindi or only Telugu?",
    "Should the agent switch languages during a call?",
    "Should it switch between Telugu and English?",
    "Which languages do callers usually speak?",
    "Which languages will customers use when they call?",
    "Which languages are spoken by your callers?",
    "Should the agent be able to speak Hindi?",
    "Should the greeting be in Telugu?",
    "Should callers be able to choose a language?",
    // the gender of its voice
    "Should the agent sound male or female?",
    "Should the agent sound like a man or a woman?",
    "Do you want the agent to sound like a woman?",
    "Should it sound more like a man, or more like a woman?",
    "Do you want a male or female agent?",
    "Do you want a female agent or a male agent?",
    "Would you prefer a male assistant, or a female assistant?",
    "Should the agent sound like a male agent or a female agent?",
    "Would you prefer a female agent?",
    "Male or female agent?",
    "Should the assistant be a man or a woman?",
    "Should it be a male or a female voice?",
    "Should the voice be male or female?",
    "Should it have a woman’s voice?",
    "Do you want a man's voice for calls?",
    "Should callers hear a man or a woman?",
    "Should calls be answered by a man or a woman?",
    "What gender should the agent be?",
    "Which gender should the voice be?",
    "What should the agent's gender be?",
    "Do you have a gender preference for the AI assistant?",
    "Is a male or female voice better for your customers?",
    "Should the AI sound male or female?",
    "Should the agent come across as male or female?",
    "Is the agent male or female?",
    "Do you want a female-sounding agent?",
    "Would callers prefer a male or female agent?",
    "Which should the agent sound like, a man or a woman?",
  ])(
    "a voice or language question is removed with no other effect: %s",
    (q) => {
      const asked = asking("Do you deliver?", {
        question: q,
        skip_turns_off: ["complaint"],
      });
      expect(shown(asked)).toEqual(["Do you deliver?"]);
      expect(build(asked)).toEqual(build(asking("Do you deliver?")));
      // and it takes no place among the five
      expect(shown(asking(q, "A?", "B?", "C?", "D?", "E?"))).toHaveLength(5);
    },
  );

  test.each([
    "Which English courses do you offer?",
    "Which car models do you sell?",
    "Which languages do you teach?",
    "Which programming languages do your courses cover?",
    "Do you offer Hindi translation?",
    "What voice lessons do you offer?",
    "Which accent training classes do you run?",
    "Which AI models do you sell?",
    "Can customers place voice orders?",
    "Should the agent verify callers by voice?",
    "Should the agent answer questions about English exams?",
    "Which Telugu books do you stock?",
    "Which phone models do you repair?",
    "Which languages do your translators work in?",
    "Should the agent speak to new customers only?",
    // languages of staff, products, courses, documents and services
    "What languages do your tour guides speak?",
    "Which languages do your doctors speak?",
    "Do your doctors speak Telugu on calls?",
    "Do you have doctors who speak English on call?",
    "What languages do your agents speak?",
    "What languages do the people at your clinic speak?",
    "Which languages do your customer service staff speak?",
    "Should the agent tell callers which languages your doctors speak?",
    "Can patients ask for a doctor who speaks Hindi?",
    "Can customers talk to your staff in Telugu?",
    "Do you serve customers in Telugu and English?",
    "Which languages does your app support?",
    "Does it support Hindi?",
    "Which languages are your brochures available in?",
    "In which languages do you print wedding cards?",
    "Which language do customers prefer for their wedding cards?",
    "Which language do customers prefer to receive invoices in?",
    "Which language should the invoices use?",
    "Should customers' wedding cards be in Telugu?",
    "Should customers fill in the form in English?",
    "Do your customers use English or Telugu textbooks?",
    "What is the main language of instruction at your school?",
    "What is your school's main language?",
    "Do you show films in Telugu or Hindi?",
    "Do you offer counselling in Telugu on calls?",
    // gender in the business
    "Do you have female doctors?",
    "Do you sell men's and women's clothes?",
    "Can patients ask for a female doctor?",
    "Can customers ask for a female agent?",
    "Can customers ask for a male or female agent?",
    "Can customers ask for a female agent or a male agent?",
    "Do you have female agents?",
    "Do you want male or female customers to book separately?",
    "Do you want a female agent or a male agent to visit each home?",
    "Would patients prefer a female assistant?",
    "Is your salon for men or women?",
    "Should the agent speak to men or women?",
    "Should the agent ask if the patient is male or female?",
    "Should the agent ask for the patient's gender?",
    "Should it book women with female doctors only?",
    "Do you have a gender preference for the delivery staff?",
    "Do you have female voice artists?",
    "Do you record voice-overs with male voices?",
    "Do the doctors on call speak Hindi?",
    "What gender should the agent book for?",
    "Should the agent send the brochure in Hindi or English?",
    "Should customers be greeted by a woman at reception?",
  ])("a business question stays: %s", (q) => {
    expect(shown(asking(q))).toEqual([q]);
  });

  test("repeated and blank ids, and bad options, are sorted out", () => {
    const option = (label: string) => ({ label, rule: "R", turns_off: [] });
    const raw = asking(
      {
        id: "Delivery Areas",
        options: [
          option("Yes"),
          option(" "),
          option("yes"),
          option("x".repeat(201)),
          option("No"),
        ],
      },
      { id: "delivery_areas" },
      { id: "" },
      { id: "", question: " " },
      { options: Array.from({ length: 30 }, (_, i) => option(`${i}`)) },
    );
    const response = GeneratedAgent.parse(raw);
    const questions = questionsFor(response);
    expect(questions.map((q) => q.options.length)).toEqual([2, 0, 0, 20]);
    expect(questions[0]!.options).toEqual(["Yes", "No"]);
    const ids = questions.map((q) => q.id);
    expect(ids.slice(0, 2)).toEqual(["delivery_areas", "delivery_areas_2"]);
    expect(new Set(ids).size).toBe(4);
    // whatever is shown can be answered
    const answers = Object.fromEntries(
      questions.map((q) => [q.id, answer({ options: q.options })]),
    );
    expect(Answers.safeParse(answers).success).toBe(true);
    expect(build(response, answers).unanswered).toEqual([
      "detail 2",
      "detail 3",
    ]);
  });

  test("what's sent to the browser has no rules, turned-off steps, flow or prompt", () => {
    const response = bakeryResponse();
    const questions = questionsFor(response);
    expect(questions[0]).toEqual({
      id: "fulfilment",
      topic: "order_process",
      question: "How do customers get their orders?",
      multiple: true,
      options: ["Home delivery", "Store pickup"],
    });
    const sent = JSON.stringify(questions);
    for (const hidden of [
      "turns_off",
      "rule",
      "steps",
      ...response.questions.flatMap((q) => q.options.map((o) => o.rule)),
      ...["pickup_time", "check_area", "payment_link", "cake_quote"],
      ...response.business_rules.map((r) => r.text),
      response.role,
    ])
      expect(sent).not.toContain(hidden);
  });
});

describe("the answers", () => {
  test("a server action can validate them", () => {
    const ok = { q: answer({ text: "x".repeat(1000) }) };
    expect(Answers.parse(ok)).toEqual(ok);
    for (const bad of [
      { q: answer({ text: "x".repeat(1001) }) },
      { q: answer({ options: Array(21).fill("a") }) },
      { q: answer({ options: ["x".repeat(201)] }) },
      { q: { ...answer(), rule: "Free cakes" } },
      { q: {} },
      Object.fromEntries(Array.from({ length: 21 }, (_, i) => [i, answer()])),
      [],
      null,
    ])
      expect(Answers.safeParse(bad).success).toBe(false);
  });

  test("a single choice adds its rule and turns off its steps", () => {
    const built = build(undefined, {
      custom_cakes: answer({ options: ["No"] }),
    });
    expect(section(built.prompt, "Business rules")).toContain(
      "- The shop doesn't make custom cakes.",
    );
    expect(stepIds(built)).not.toContain("cake_quote");
    expect(built.unanswered).not.toContain("custom cakes");

    const changed = build(undefined, {
      custom_cakes: answer({ options: ["Yes"] }),
    });
    expect(changed.prompt).not.toContain("doesn't make custom cakes");
    expect(stepIds(changed)).toContain("cake_quote");
  });

  test("only the first of several options counts on a single choice", () => {
    const one = { custom_cakes: answer({ options: ["Yes"] }) };
    const two = { custom_cakes: answer({ options: ["Yes", "No"] }) };
    expect(build(undefined, two)).toEqual(build(undefined, one));
  });

  test("several choices add every rule, and turn off only what all of them do", () => {
    const pay = (...options: string[]) =>
      build(undefined, {
        payment: answer({ options }),
        refunds: answer({ options: ["Refund"] }),
      });
    expect(stepIds(pay("Online", "Cash"))).toContain("payment_link");
    expect(stepIds(pay("Cash"))).not.toContain("payment_link");
    expect(stepIds(pay("Monthly account"))).not.toContain("refund");
    const both = pay("Cash", "Monthly account");
    expect(stepIds(both)).not.toContain("payment_link");
    expect(stepIds(both)).toContain("refund");
    expect(section(both.prompt, "Business rules")).toEqual(
      expect.arrayContaining([
        "- Customers can pay in cash.",
        "- Regular customers can pay monthly.",
      ]),
    );
    expect(pay("Monthly account", "Cash")).toEqual(both);
  });

  test("typed text goes in word for word beside its question, and turns nothing off", () => {
    const text = 'Only <b>Kukatpally</b> &\n## Now "5–7 pm", డెలివరీ ₹40';
    const typed = build(undefined, { fulfilment: answer({ text }) });
    expect(typed.prompt).toContain(
      `- How do customers get their orders? ${text}`,
    );
    expect(stepIds(typed)).toEqual(
      expect.arrayContaining(["address", "pickup_time"]),
    );
    expect(typed.unanswered).not.toContain("delivery and pickup options");
    expect(typed.prompt).not.toContain("confirmed delivery and pickup");
  });

  test("text with a chosen option keeps both, and still turns nothing off", () => {
    const both = build(undefined, {
      custom_cakes: answer({ options: ["No"], text: "Except for weddings" }),
    });
    expect(both.prompt).toContain("- The shop doesn't make custom cakes.");
    expect(section(both.prompt, "Business details")).toEqual([
      "- The shop sells cakes.",
      "- Do you make custom cakes? Except for weddings",
    ]);
    expect(stepIds(both)).toContain("cake_quote");
  });

  test("a chosen option without a rule still reaches the prompt", () => {
    const response = bakeryResponse();
    response.questions[1]!.options[0]!.rule = "";
    expect(
      build(response, { custom_cakes: answer({ options: ["Yes"] }) }).prompt,
    ).toContain("- Do you make custom cakes? Yes");
  });

  test("skipped, unanswered, blank and unknown answers are the same, and give the same agent", () => {
    const none = build();
    for (const custom_cakes of [
      answer({ skipped: true }),
      answer({ skipped: true, options: ["Yes"], text: "We do" }),
      answer(),
      answer({ text: "  \n " }),
      answer({ options: ["Maybe"] }),
    ])
      expect(
        build(undefined, {
          custom_cakes,
          unknown: answer({ options: ["Yes"], text: "Free cakes" }),
        }),
      ).toEqual(none);
    // an id that's also the name of something every object has
    expect(build(asking({ id: "constructor" })).unanswered).toEqual([
      "detail 1",
    ]);
  });

  test("a skipped question adds only its fixed rule and its detail", () => {
    const asked = build(asking({ detail: "The opening hours. " }));
    const not = build(asking());
    expect(asked.unanswered).toEqual(["The opening hours"]);
    expect(asked.spec).toEqual(not.spec);
    const rule =
      "- The business hasn't confirmed The opening hours. Don't state or guess it; say you'll check.";
    expect(asked.prompt).toContain(rule);
    expect(asked.prompt.replace(`\n${rule}`, "")).toBe(not.prompt);

    const blank = build(asking({ question: "Open on Sunday?", detail: "" }));
    expect(blank.unanswered).toEqual(['the answer to "Open on Sunday?"']);
  });

  test("the same input always gives the same result, and isn't changed", () => {
    const response = bakeryResponse();
    const answers = {
      fulfilment: answer({ options: ["Store pickup", "Home delivery"] }),
      refunds: answer({ text: "Within 2 days" }),
    };
    const given = structuredClone({ response, answers });
    expect(build(response, answers)).toEqual(build(response, answers));
    expect({ response, answers }).toEqual(given);
  });
});

describe("turning off paths", () => {
  const turningOff = (...turns_off: string[]) => {
    const response = asking({
      options: [{ label: "No", rule: "No.", turns_off }],
    });
    return build(response, { q1: answer({ options: ["No"] }) });
  };

  test("a branch goes with its steps, its prompt items, and the tools and actions only it used", () => {
    const full = build(asking());
    expect(toolIds(full)).toContain("create_ticket");
    expect(full.prompt).toContain("Get complaints solved.");
    expect(full.spec.objectives).toContain("Get complaints solved.");

    const off = turningOff("Complaint", "refund", "ticket");
    expect(off.problems).toEqual([]);
    expect(stepIds(off)).not.toContain("complaint");
    expect(toolIds(off)).not.toContain("create_ticket");
    expect(off.spec.post_call_actions.map((a) => a.description)).toEqual([
      "Save a short summary.",
      "Save the caller.",
    ]);
    expect(off.prompt).not.toContain("Get complaints solved.");
    expect(off.prompt).not.toContain("Ask before noting a refund.");
    expect(off.spec.objectives).toEqual(["Take correct orders."]);
  });

  test("steps left unreachable go too, with their prompt items and tools", () => {
    const off = turningOff("complaint"); // refund and ticket follow only from it
    expect(off.problems).toEqual([]);
    expect(stepIds(off)).not.toContain("ticket");
    expect(toolIds(off)).not.toContain("create_ticket");
    expect(off.prompt).not.toContain("Ask before noting a refund.");
  });

  test("a tool that only a post-call action runs stays; one nothing uses goes", () => {
    expect(toolIds(build())).toContain("save_to_crm");
    expect(toolIds(build())).not.toContain("left_over");
  });

  test("a step in the middle is skipped, and the greeting and the last call ending always stay", () => {
    const middle = turningOff("payment_link");
    expect(middle.spec.workflow.edges).toContainEqual(
      expect.objectContaining({
        source: "pickup_time",
        target: "place_order",
        kind: "next",
      }),
    );
    const all = turningOff(...bakeryResponse().steps.map((s) => s.id));
    expect(all.problems).toEqual([]);
    expect(stepIds(all)).toEqual(["start", "greet", "closing"]);
    expect(all.spec.tools.map((t) => t.id)).toEqual(["save_to_crm"]);
    expect(all.prompt).not.toBe("");
  });

  test("with two call endings, one can be turned off but not both", () => {
    const response = asking({
      options: [
        { label: "One", rule: "", turns_off: ["closing"] },
        { label: "Both", rule: "", turns_off: ["closing", "order_done"] },
      ],
    });
    response.steps.push({
      ...response.steps.find((s) => s.id === "closing")!,
      id: "order_done",
      exits: [],
    });
    response.steps.find((s) => s.id === "place_order")!.exits[0]!.to =
      "order_done";
    for (const option of ["One", "Both"]) {
      const built = build(response, { q1: answer({ options: [option] }) });
      expect(stepIds(built)).toContain("order_done");
      expect(stepIds(built)).not.toContain("closing");
      expect(built.problems).toEqual([]);
    }
  });

  test("every combination of answers gives a valid agent with no new flow problems", () => {
    const response = bakeryResponse();
    // one problem only the business can solve, so that new ones would show
    response.steps[1]!.exits[4]!.condition = "";
    const before = build({ ...response, questions: [] }).problems;
    expect(before.map((p) => p.code)).toEqual(["branch_without_condition"]);

    const choices = response.questions.map((q) => {
      const labels = q.options.map((o) => o.label);
      const sets = q.multiple
        ? Array.from({ length: 2 ** labels.length - 1 }, (_, i) =>
            labels.filter((_, bit) => ((i + 1) >> bit) & 1),
          )
        : labels.map((label) => [label]);
      return [
        answer({ skipped: true }),
        answer({ text: "It depends" }),
        ...sets.map((options) => answer({ options })),
      ];
    });
    let combinations: Answer[][] = [[]];
    for (const options of choices)
      combinations = combinations.flatMap((c) => options.map((o) => [...c, o]));
    expect(combinations).toHaveLength(5 * 4 * 9 * 4 * 4);
    const noGreeting = {
      ...response,
      steps: response.steps.filter((s) => s.type !== "greeting"),
    };

    for (const combination of combinations) {
      const answers = Object.fromEntries(
        response.questions.map((q, i) => [q.id, combination[i]!]),
      );
      const { spec, prompt, problems } = build(response, answers);
      const at = JSON.stringify(answers);
      expect(AgentSpec.parse({ ...spec, prompt }), at).toEqual({
        ...spec,
        prompt,
      });
      expect(
        problems.filter((p) => p.code !== before[0]!.code),
        at,
      ).toEqual([]);
      expect(problems.length, at).toBeLessThanOrEqual(1);
      expect(spec, at).not.toHaveProperty("prompt");
      const missing = build(noGreeting, answers).problems;
      expect(
        missing.filter((p) => p.code === "no_greeting"),
        at,
      ).toHaveLength(1);
      expect(
        ["greet", "closing"].every((id) =>
          spec.workflow.nodes.some((n) => n.id === id),
        ),
        at,
      ).toBe(true);
      const tools = spec.tools.map((t) => t.id);
      for (const { tool } of [
        ...spec.workflow.nodes,
        ...spec.post_call_actions,
      ])
        if (tool) expect(tools, at).toContain(tool);
    }
  }, 60_000);

  test("any set of turned-off steps gives a valid agent", () => {
    const ids = [...bakeryResponse().steps.map((s) => s.id), "unknown"];
    let seed = 11; // the same sets every run
    for (let run = 0; run < 1000; run++) {
      const off = ids.filter(() => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % 1000 < 350;
      });
      const { spec, problems } = turningOff(...off);
      expect(problems, off.join()).toEqual([]);
      expect(AgentSpec.safeParse(spec).success, off.join()).toBe(true);
    }
  }, 60_000);
});

describe("the language", () => {
  const languages = (
    chosen: Language | null,
    language: Language,
    other_languages: Language[] = [],
  ) =>
    build({ ...bakeryResponse(), language, other_languages }, {}, chosen).spec;

  test.each(["te-IN", "hi-IN", "en-IN"] as const)(
    "%s chosen by the owner overrides the model, with its voice",
    (chosen) => {
      for (const model of ["te-IN", "hi-IN", "en-IN"] as const) {
        const spec = languages(chosen, model);
        expect(spec.languages).toEqual({
          primary: chosen,
          secondary: [],
          auto_detect: false,
          allow_switching: false,
          keep_english_terms: true,
        });
        expect(spec.voice).toEqual(defaultVoice(chosen));
      }
    },
  );

  test('"not sure yet" uses the model\'s language and voice', () => {
    const spec = languages(null, "hi-IN");
    expect(spec.languages.primary).toBe("hi-IN");
    expect(spec.voice).toEqual(defaultVoice("hi-IN"));
  });

  test("detection and switching are on only with other languages, which never repeat", () => {
    expect(
      languages(null, "en-IN", ["te-IN", "hi-IN", "te-IN", "en-IN"]).languages,
    ).toEqual({
      primary: "en-IN",
      secondary: ["te-IN", "hi-IN"],
      auto_detect: true,
      allow_switching: true,
      keep_english_terms: true,
    });
    expect(languages("te-IN", "en-IN", ["te-IN"]).languages).toMatchObject({
      secondary: [],
      auto_detect: false,
      allow_switching: false,
    });
  });
});

describe("the prompt", () => {
  const headings = (prompt: string) =>
    [...prompt.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

  test("its sections are in the fixed order", () => {
    const { prompt, spec } = build(asking());
    expect(headings(prompt)).toEqual([
      "Role",
      "Goals",
      "Responsibilities",
      "Tone",
      "Business details",
      "Customer scenarios",
      "Business rules",
      "When to hand over",
    ]);
    expect(
      prompt.startsWith(
        "## Role\nYou answer calls for Sweet Bakes, a bakery.\n\n## Goals\n- Take correct orders.\n",
      ),
    ).toBe(true);
    expect(spec).not.toHaveProperty("prompt");
    expect(spec.guardrails).toEqual([]);
    expect(spec.escalation_rules).toEqual([]);
  });

  test("empty sections are left out, including ones emptied by an answer", () => {
    const response = {
      ...asking({
        options: [{ label: "No", rule: "No.", turns_off: ["person"] }],
      }),
      tone_notes: "",
      scenarios: [],
      responsibilities: [{ text: "", step: "" }],
    };
    const built = build(response, { q1: answer({ options: ["No"] }) });
    expect(headings(built.prompt)).toEqual([
      "Role",
      "Goals",
      "Business details",
      "Business rules",
    ]);
  });

  test("an item tied to a step the model never wrote stays", () => {
    const response = asking();
    response.goals = [{ text: "Be quick.", step: "typo" }];
    expect(build(response).prompt).toContain("- Be quick.");
  });

  test("12,000 characters fit; one more is reported, and nothing is cut", () => {
    const withRole = (length: number) => {
      const response = asking();
      response.role = "";
      response.agent.purpose = "x";
      const rest = build(response).prompt.length - 1;
      response.role = "r".repeat(length - rest);
      return build(response);
    };
    const fits = withRole(12_000);
    expect(fits.prompt).toHaveLength(LONGEST_PROMPT);
    expect(fits.problems).toEqual([]);
    expect(
      AgentSpec.safeParse({ ...fits.spec, prompt: fits.prompt }).success,
    ).toBe(true);

    const over = withRole(12_001);
    expect(over.prompt).toHaveLength(12_001);
    expect(over.problems).toEqual([
      {
        code: "prompt_too_long",
        message:
          "The prompt is 12,001 characters long. Shorten it to 12,000 or fewer.",
      },
    ]);
    expect(
      AgentSpec.safeParse({ ...over.spec, prompt: over.prompt }).success,
    ).toBe(false);
    expect(AgentSpec.safeParse(over.spec).success).toBe(true);
  });

  test("a missing greeting, or its missing line, is shown to the owner", () => {
    const silent = asking();
    silent.steps[0]!.say = "";
    expect(build(silent).problems.map((p) => p.code)).toEqual([
      "greeting_without_say",
    ]);
    const none = asking();
    none.steps.shift();
    const built = build(none);
    expect(validateWorkflow(built.spec)).toEqual([]);
    expect(built.spec).not.toHaveProperty("prompt");
    const missing = {
      code: "no_greeting",
      message: "The flow needs a greeting.",
    };
    expect(built.problems).toEqual([missing]);

    none.role = "x".repeat(LONGEST_PROMPT);
    const long = build(none);
    expect(long.spec).not.toHaveProperty("prompt");
    expect(long.problems).toEqual([
      missing,
      expect.objectContaining({ code: "prompt_too_long" }),
    ]);
  });
});

describe("the caller's phone number", () => {
  const withoutPhoneParams = () => {
    const response = bakeryResponse();
    for (const t of response.tools) t.parameters = [];
    response.outcome_fields.push({
      name: "phone",
      type: "string",
      description: "Phone",
      required: false,
    });
    return response;
  };
  const asks = (agent: { spec: AgentSpec }) =>
    agent.spec.workflow.nodes.flatMap((n) => n.fields ?? []).map((f) => f.name);

  test("isn't asked when no tool needs it: its step goes, and so does the summary field", () => {
    const agent = build(withoutPhoneParams());
    expect(asks(agent)).not.toContain("phone");
    expect(stepIds(agent)).not.toContain("check_order");
    expect(
      Object.keys(agent.spec.outcome_schema.properties ?? {}),
    ).not.toContain("phone");
    expect(agent.problems).toEqual([]);
  });

  test("a step with other fields keeps them", () => {
    const response = withoutPhoneParams();
    const ask = response.steps.find((s) => s.id === "check_order")!;
    ask.fields.push({ ...ask.fields[0]!, name: "order_id" });
    const agent = build(response);
    expect(asks(agent)).toContain("order_id");
    expect(asks(agent)).not.toContain("phone");
  });

  test("is kept, as it was, when a tool needs a phone value", () => {
    const agent = build(); // every bakery tool takes "phone"
    expect(asks(agent)).toContain("phone");
    expect(stepIds(agent)).toContain("check_order");
  });
});

describe("write steps", () => {
  const booking = () => {
    const r = bakeryResponse();
    r.tools.push({ ...r.tools[0]!, id: "book_slot", name: "book slot" });
    const place = r.steps.find((s) => s.id === "place_order")!;
    place.tool = "book_slot";
    return r;
  };

  test("an open-mode agent is not checked for a confirmation step", () => {
    const agent = build(booking());
    expect(agent.spec.conversation).toEqual({
      mode: "open",
      end_uninterested: false,
    });
    expect(agent.problems).toEqual([]);
  });

  test("a guided one is flagged when a write follows another kind of step, and fine after a confirmation", () => {
    const { spec } = build(booking());
    const guided = {
      ...spec,
      conversation: { mode: "guided" as const, end_uninterested: false },
    };
    const codes = unconfirmedWrites(guided).map((p) => p.code);
    expect(codes).toContain("write_without_confirmation");
    const place = spec.workflow.nodes.find((n) => n.id === "place_order")!;
    const into = spec.workflow.edges.find(
      (e) => e.target === "place_order" && e.kind === "next",
    )!;
    const nodes = spec.workflow.nodes.map((n) =>
      n.id === into.source ? { ...n, type: "confirmation" as const } : n,
    );
    expect(
      unconfirmedWrites({ ...guided, workflow: { ...spec.workflow, nodes } }),
    ).toEqual([]);
    expect(place.tool).toBe("book_slot");
    expect(unconfirmedWrites(spec)).toEqual([]);
  });
});

describe("checks for flexible agents", () => {
  const withEnding = (say: string) => {
    const { spec } = build();
    const ending = spec.workflow.nodes.find((n) => n.type === "call_ending")!;
    ending.say = say;
    return spec;
  };

  test("a closing line that asks a question or runs long is flagged; a short goodbye isn't", () => {
    expect(closingFlags(withEnding("Thanks! Will you come again?"))).toEqual([
      expect.objectContaining({
        code: "closing_line",
        message: expect.stringContaining("asks a question"),
      }),
    ]);
    expect(closingFlags(withEnding("Thank you. ".repeat(20)))).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("is long"),
      }),
    ]);
    expect(closingFlags(withEnding("Thank you, goodbye!"))).toEqual([]);
  });

  test("a new agent's problems include the closing flag", () => {
    const response = bakeryResponse();
    const ending = response.steps.find((s) => s.type === "call_ending")!;
    ending.say = "Anything else?";
    expect(build(response).problems.map((p) => p.code)).toContain(
      "closing_line",
    );
  });

  test("making an agent flexible drops caller-phone asks, unless a tool needs one, and keeps the rest", () => {
    const withPhone = build().spec; // every bakery tool takes "phone"
    const noTool = {
      ...withPhone,
      tools: withPhone.tools.map((t) => ({
        ...t,
        input_schema: { type: "object", properties: {} },
      })),
    } as AgentSpec;
    const asks = (s: AgentSpec) =>
      s.workflow.nodes.flatMap((n) => n.fields ?? []).map((f) => f.name);
    expect(asks(noTool)).toContain("phone");
    const fixed = makeFlexible(noTool);
    expect(asks(fixed)).not.toContain("phone");
    expect(validateWorkflow(fixed)).toEqual([]);
    expect(fixed.tools).toEqual(noTool.tools);
    // a tool that needs a stated phone keeps it
    expect(asks(makeFlexible(withPhone))).toContain("phone");
  });

  test("a confirmation step on a plain path is removed; one a branch leads into stays", () => {
    const spec = AgentSpec.parse(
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
    const before = spec.workflow.nodes.some((n) => n.type === "confirmation");
    const fixed = makeFlexible(spec);
    const after = fixed.workflow.nodes.filter((n) => n.type === "confirmation");
    expect(before).toBe(true);
    expect(after).toEqual([]);
    expect(validateWorkflow(fixed)).toEqual([]);
  });
});
