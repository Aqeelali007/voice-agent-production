// The workspace's setup on Home, derived from its real agents and calls: hire, finish setup, go online,
// take a real (phone) call. Never stored; recomputed on every visit.

export type HomeStepId = "hire" | "setup" | "online" | "call";

export type HomeStep = {
  id: HomeStepId;
  label: string;
  href: string;
  done: boolean;
};

/** Statuses of an agent that is still being described, designed or reviewed. */
const IN_SETUP = new Set(["DRAFT", "CONFIGURING", "READY_FOR_REVIEW"]);

export function homeSteps({
  agents,
  realCall,
}: {
  /** Each agent's status and its STATUS_INFO group (archived agents left out). */
  agents: { status: string; group: string }[];
  /** At least one call came in over the phone (not a test call from the dashboard). */
  realCall: boolean;
}): HomeStep[] {
  return [
    {
      id: "hire",
      label: "Hire an employee",
      href: "/agents/new",
      done: agents.length > 0,
    },
    {
      id: "setup",
      label: "Finish its setup",
      href: "/agents",
      done: agents.some((a) => !IN_SETUP.has(a.status)),
    },
    {
      id: "online",
      label: "Put it online",
      href: "/agents",
      done: agents.some((a) => a.group === "online"),
    },
    { id: "call", label: "Take a real call", href: "/calls", done: realCall },
  ];
}
