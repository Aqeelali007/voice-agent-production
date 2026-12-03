import type { GeneratedAgent } from "@/server/builder/schemas";

// For tests only: a realistic response to "We're a bakery in [your city]. Take cake orders in Telugu."

type Step = GeneratedAgent["steps"][number];
const step = (
  id: string,
  type: Step["type"],
  exits: string[],
  more: Partial<Step> = {},
): Step => ({
  id,
  type,
  name: id.replaceAll("_", " "),
  purpose: "",
  instructions: "",
  say: "",
  expects: "",
  fields: [],
  tool: "",
  timeout_secs: 0,
  max_retries: 0,
  exits: exits.map((line) => {
    const [link, condition = ""] = line.split(": ");
    const [kind, to] = link!.split(" ");
    return {
      to: to!,
      kind: kind as Step["exits"][number]["kind"],
      condition,
    };
  }),
  ...more,
});
const field = (name: string): Step["fields"][number] => ({
  name,
  description: name.replaceAll("_", " "),
  type: "text",
  required: true,
});
const tool = (id: string) => ({
  id,
  name: id.replaceAll("_", " "),
  description: `Runs ${id}`,
  parameters: [
    {
      name: "phone",
      type: "string" as const,
      description: "Phone",
      required: true,
    },
  ],
});
const item = (text: string, depends = "") => ({ text, step: depends });

const DELIVERY = ["address", "check_area", "sorry_area"];

/** A new copy each time, so a test can change it. */
export const bakeryResponse = (): GeneratedAgent => ({
  questions: [
    {
      id: "fulfilment",
      topic: "order_process",
      question: "How do customers get their orders?",
      detail: "delivery and pickup options",
      multiple: true,
      options: [
        {
          label: "Home delivery",
          rule: "Orders can be delivered to the customer's home.",
          turns_off: ["pickup_time"],
        },
        {
          label: "Store pickup",
          rule: "Customers can collect orders from the shop.",
          turns_off: DELIVERY,
        },
      ],
      skip_turns_off: DELIVERY,
    },
    {
      id: "custom_cakes",
      topic: "products",
      question: "Do you make custom cakes?",
      detail: "custom cakes",
      multiple: false,
      options: [
        { label: "Yes", rule: "The shop makes custom cakes.", turns_off: [] },
        {
          label: "No",
          rule: "The shop doesn't make custom cakes.",
          turns_off: ["custom_cake", "cake_quote"],
        },
      ],
      skip_turns_off: ["custom_cake", "cake_quote"],
    },
    {
      id: "payment",
      topic: "policies",
      question: "How do customers pay?",
      detail: "payment methods",
      multiple: true,
      options: [
        { label: "Online", rule: "Customers can pay online.", turns_off: [] },
        {
          label: "Cash",
          rule: "Customers can pay in cash.",
          turns_off: ["payment_link"],
        },
        {
          label: "Monthly account",
          rule: "Regular customers can pay monthly.",
          turns_off: ["payment_link", "refund"],
        },
      ],
      skip_turns_off: ["payment_link"],
    },
    {
      id: "refunds",
      topic: "policies",
      question: "What happens when a customer has a problem with an order?",
      detail: "refund policy",
      multiple: false,
      options: [
        {
          label: "Refund",
          rule: "A refund can be requested.",
          turns_off: [],
        },
        {
          label: "No refunds",
          rule: "Orders aren't refunded.",
          turns_off: ["refund"],
        },
      ],
      skip_turns_off: ["refund"],
    },
    {
      id: "who_handles",
      topic: "responsibilities",
      question: "Should the agent handle complaints itself?",
      detail: "who handles complaints",
      multiple: false,
      options: [
        {
          label: "Yes, note them down",
          rule: "The agent notes down complaints.",
          turns_off: [],
        },
        {
          label: "No, only orders",
          rule: "The agent only takes orders.",
          turns_off: ["complaint", "refund", "ticket", "person"],
        },
      ],
      skip_turns_off: [],
    },
  ],
  agent: {
    name: "Sweet Bakes orders",
    type: "order_management",
    description: "Answers calls for a bakery.",
    purpose: "Take orders and answer questions.",
  },
  personality: {
    tone: "warm",
    style: "short and friendly",
    formality: "neutral",
  },
  language: "te-IN",
  other_languages: [],
  steps: [
    step("greet", "greeting", ["next need"], {
      say: "నమస్తే అండి, Sweet Bakes నుంచి మాట్లాడుతున్నాను. చెప్పండి అండి.",
    }),
    step("need", "intent_classification", [
      "branch order: Caller wants to order",
      "branch custom_cake: Caller wants a custom cake",
      "branch check_order: Caller asks about an order",
      "branch complaint: Caller has a complaint",
      "branch faq: Anything else",
      "escalation person: Caller asks for a person",
    ]),
    step("order", "information_collection", ["next fulfilment"], {
      say: "మీకు ఏ item కావాలి అండి?",
      fields: [field("item"), field("quantity")],
    }),
    step("fulfilment", "decision_branch", [
      "branch address: Caller wants it delivered",
      "branch pickup_time: Caller will collect it",
    ]),
    step("address", "information_collection", ["next check_area"], {
      say: "మీ delivery address చెప్పండి అండి.",
      fields: [field("address")],
    }),
    step(
      "check_area",
      "tool_execution",
      ["next payment_link", "fallback sorry_area"],
      { tool: "check_area", timeout_secs: 8, max_retries: 1 },
    ),
    step("sorry_area", "error_handling", ["next closing"], {
      say: "Sorry అండి, ఆ area కి delivery లేదు.",
    }),
    step("pickup_time", "information_collection", ["next payment_link"], {
      fields: [field("pickup_time")],
    }),
    step(
      "payment_link",
      "tool_execution",
      ["next confirm", "fallback confirm"],
      { tool: "send_payment_link" },
    ),
    step("confirm", "confirmation", [
      "next place_order",
      "fallback order: Caller wants to change something",
    ]),
    step("place_order", "tool_execution", ["next closing", "fallback person"], {
      tool: "create_order",
    }),
    step("custom_cake", "information_collection", ["next cake_quote"], {
      fields: [field("design")],
    }),
    step("cake_quote", "llm_response", ["next closing"], {
      instructions: "Say someone will check the design and share the price.",
    }),
    step("check_order", "customer_identification", ["next find_order"], {
      fields: [field("phone")],
    }),
    step("find_order", "tool_execution", ["next closing", "fallback person"], {
      tool: "find_order",
    }),
    step("complaint", "information_collection", ["next refund"], {
      fields: [field("details")],
    }),
    step("refund", "llm_response", ["next ticket"], {
      instructions: "Ask if the caller wants a refund.",
    }),
    step("ticket", "tool_execution", ["next closing", "fallback person"], {
      tool: "create_ticket",
    }),
    step("faq", "knowledge_retrieval", ["next closing"]),
    step("person", "human_handoff", []),
    step("closing", "call_ending", ["next save"], { say: "Thank you అండి!" }),
    step("save", "post_call_action", []),
  ],
  tools: [
    tool("check_area"),
    tool("send_payment_link"),
    tool("create_order"),
    tool("find_order"),
    tool("create_ticket"),
    tool("save_to_crm"), // only a post-call action runs it
    tool("left_over"), // nothing uses it
  ],
  role: "You answer calls for Sweet Bakes, a bakery.",
  tone_notes: "Be warm and quick.",
  goals: [
    item("Take correct orders."),
    item("Get complaints solved.", "complaint"),
  ],
  responsibilities: [
    item("Take orders."),
    item("Note custom cake designs.", "custom_cake"),
  ],
  business_details: [item("The shop sells cakes.")],
  scenarios: [
    item("The caller isn't sure: suggest a popular cake."),
    item("The address is outside the area: offer nothing.", "sorry_area"),
  ],
  business_rules: [
    item("Never quote a price you haven't been given."),
    item("Ask before noting a refund.", "refund"),
  ],
  handover: [item("The caller asks for a person.", "person")],
  post_call_actions: [
    { type: "summary", description: "Save a short summary.", tool: "" },
    { type: "tool", description: "Save the caller.", tool: "save_to_crm" },
    { type: "tool", description: "Log the complaint.", tool: "create_ticket" },
  ],
  outcome_fields: [
    {
      name: "ordered",
      type: "boolean",
      description: "Whether an order was placed",
      required: true,
    },
  ],
});
