"use client";

import {
  BookOpenIcon,
  CheckCheckIcon,
  ClipboardListIcon,
  FileTextIcon,
  GitBranchIcon,
  type LucideIcon,
  MessageCircleIcon,
  PhoneOffIcon,
  UserRoundIcon,
  WrenchIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { cn } from "@/lib/utils";

type Kind =
  | "say"
  | "decide"
  | "collect"
  | "tool"
  | "knowledge"
  | "confirm"
  | "handoff"
  | "end"
  | "after";
type Step = [Kind, string];
type Example = {
  business: string;
  language: string;
  brief: string;
  opening: Step[];
  branches: { label: string; steps: Step[] }[];
  closing: Step[];
};

const KINDS: Record<Kind, { icon: LucideIcon; label: string }> = {
  say: { icon: MessageCircleIcon, label: "Says" },
  decide: { icon: GitBranchIcon, label: "Decides" },
  collect: { icon: ClipboardListIcon, label: "Collects" },
  tool: { icon: WrenchIcon, label: "Uses your system" },
  knowledge: { icon: BookOpenIcon, label: "Looks it up" },
  confirm: { icon: CheckCheckIcon, label: "Confirms" },
  handoff: { icon: UserRoundIcon, label: "Hands over" },
  end: { icon: PhoneOffIcon, label: "Ends the call" },
  after: { icon: FileTextIcon, label: "After the call" },
};

// Illustrations of what the builder produces; every agent's flow comes from its own description.
const EXAMPLES: Example[] = [
  {
    business: "Gas supplier",
    language: "Telugu",
    brief:
      "Answer customer calls in Telugu: take cylinder orders, tell people where their delivery is, and log complaints. Gas leaks go straight to our manager.",
    opening: [
      ["say", "Greets the caller in Telugu"],
      ["decide", "What does the caller need?"],
    ],
    branches: [
      {
        label: "Delivery status",
        steps: [
          ["collect", "Phone number, order number"],
          ["tool", "Checks the delivery status"],
          ["say", "Tells the caller only what the system returned"],
        ],
      },
      {
        label: "New order",
        steps: [
          ["collect", "Cylinder size, quantity, address"],
          ["tool", "Gets today's price"],
          ["confirm", "Reads the order back"],
          ["tool", "Places the order"],
        ],
      },
      {
        label: "Complaint",
        steps: [
          ["collect", "What happened, and how serious"],
          ["tool", "Opens a support ticket"],
          ["handoff", "Gas leak: safety advice, then the duty manager"],
        ],
      },
    ],
    closing: [
      ["end", "Closes the call warmly"],
      ["after", "Saves a summary and the outcome"],
    ],
  },
  {
    business: "Clinic front desk",
    language: "Hindi",
    brief:
      "Book, move and cancel appointments for our clinic in Hindi, and answer questions about timings and fees from our price list.",
    opening: [
      ["say", "Greets the caller in Hindi"],
      ["decide", "Booking, change, or a question?"],
    ],
    branches: [
      {
        label: "Book",
        steps: [
          ["collect", "Patient name, doctor, preferred day"],
          ["tool", "Finds free slots"],
          ["confirm", "Confirms the slot"],
          ["tool", "Books it"],
        ],
      },
      {
        label: "Reschedule",
        steps: [
          ["collect", "Patient name and phone"],
          ["tool", "Finds the booking"],
          ["tool", "Moves it to a new slot"],
        ],
      },
      {
        label: "Question",
        steps: [
          ["knowledge", "Searches the clinic's documents"],
          ["say", "Answers, or says it will find out"],
        ],
      },
    ],
    closing: [
      ["end", "Closes the call"],
      ["after", "Sends the booking to the clinic's sheet"],
    ],
  },
  {
    business: "Real estate",
    language: "English",
    brief:
      "Call back people who enquired about our flats, find out their budget, area and timeline, and book a site visit for serious buyers.",
    opening: [
      ["say", "Introduces itself and the enquiry"],
      ["collect", "Budget, preferred area, timeline"],
      ["decide", "How ready is the buyer?"],
    ],
    branches: [
      {
        label: "Ready to visit",
        steps: [
          ["tool", "Offers site-visit slots"],
          ["confirm", "Confirms the visit"],
          ["tool", "Books it with a sales person"],
        ],
      },
      { label: "Later", steps: [["tool", "Schedules a callback"]] },
      { label: "Not interested", steps: [["say", "Thanks them, no pressure"]] },
    ],
    closing: [
      ["end", "Ends the call"],
      ["after", "Updates the lead in the CRM"],
    ],
  },
];

export function ExampleFlows() {
  const [active, setActive] = useState(0);
  const [branch, setBranch] = useState(0);
  const id = useId();
  const example = EXAMPLES[active]!;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="flex flex-col gap-4">
        <div
          role="tablist"
          aria-label="Example businesses"
          className="flex flex-wrap gap-2"
        >
          {EXAMPLES.map((e, i) => (
            <button
              key={e.business}
              type="button"
              role="tab"
              id={`${id}-tab-${i}`}
              aria-selected={i === active}
              aria-controls={`${id}-panel`}
              tabIndex={i === active ? 0 : -1}
              onClick={() => {
                setActive(i);
                setBranch(0);
              }}
              onKeyDown={(event) => {
                const step =
                  event.key === "ArrowRight"
                    ? 1
                    : event.key === "ArrowLeft"
                      ? -1
                      : 0;
                if (!step) return;
                const next =
                  (active + step + EXAMPLES.length) % EXAMPLES.length;
                setActive(next);
                setBranch(0);
                document.getElementById(`${id}-tab-${next}`)?.focus();
              }}
              className={cn(
                "rounded-md border px-3 py-1.5 transition-colors focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                i === active
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card hover:bg-muted",
              )}
            >
              {e.business}
            </button>
          ))}
        </div>
        <blockquote className="rounded-xl border-gradient p-5 shadow-elevated">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            What the owner typed · agent speaks {example.language}
          </p>
          <p className="text-base text-pretty">“{example.brief}”</p>
        </blockquote>
      </div>

      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${active}`}
        className="rounded-xl border bg-card p-5 shadow-elevated"
      >
        <p className="mb-3 text-xs font-medium text-muted-foreground">
          The call flow it designs
        </p>
        <ol className="flex flex-col gap-2.5">
          {example.opening.map((step) => (
            <FlowStep key={step[1]} step={step} />
          ))}
          <li>
            <div
              role="group"
              aria-label="Show a branch"
              className="flex flex-wrap gap-1.5 pl-9"
            >
              {example.branches.map((b, i) => (
                <button
                  key={b.label}
                  type="button"
                  aria-pressed={i === branch}
                  onClick={() => setBranch(i)}
                  className={cn(
                    "rounded-md border px-2 py-1 text-xs transition-colors focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none",
                    i === branch
                      ? "border-primary text-primary"
                      : "text-muted-foreground hover:bg-muted",
                  )}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </li>
          {example.branches[branch]!.steps.map((step) => (
            <FlowStep key={step[1]} step={step} indent />
          ))}
          {example.closing.map((step) => (
            <FlowStep key={step[1]} step={step} />
          ))}
        </ol>
      </div>
    </div>
  );
}

function FlowStep({
  step: [kind, text],
  indent = false,
}: {
  step: Step;
  indent?: boolean;
}) {
  const { icon: Icon, label } = KINDS[kind];
  return (
    <li className={cn("flex items-start gap-3", indent && "pl-6")}>
      <span className="grid size-7 shrink-0 place-items-center rounded-md bg-highlight-soft text-highlight-foreground">
        <Icon className="size-3.5" aria-hidden />
      </span>
      <span className="flex flex-col">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span>{text}</span>
      </span>
    </li>
  );
}
