import type { Requirements } from "@/server/builder/schemas";

// The requirements the user can read and correct on the builder page, in plain words. The panel, the
// edit form and the save action all use these, so a field is named the same everywhere.

type Keys<T> = {
  [K in keyof Requirements]: Requirements[K] extends T ? K : never;
}[keyof Requirements];

export const TEXT_FIELDS: Partial<Record<Keys<string | null>, string>> = {
  agent_name: "Agent name",
  business_name: "Business name",
  business_type: "Industry",
  purpose: "What the agent should do",
  target_customers: "Who calls",
  service_area: "Area served",
  communication_style: "Style",
  timezone: "Time zone",
  handoff_contact: "Who takes over from the agent",
};

export const LIST_FIELDS: Partial<Record<Keys<string[]>, string>> = {
  responsibilities: "Handles",
  products_services: "Products and services",
  business_info: "Prices and important information",
  customer_information: "Asks callers for",
  qualification_criteria: "How it qualifies a caller",
  faqs: "Common questions and objections",
  expected_outcomes: "Records after each call",
  follow_up: "Follow-up",
  escalation: "Hands over when",
  external_systems: "Connects to",
  restrictions: "Never",
};

/** The form's other fields. */
export const OTHER_FIELDS = {
  agent_type: "Kind of agent",
  primary_language: "Main language",
  other_languages: "Other languages",
  language_switching: "Callers can switch language",
  opening_hours: "Opening hours",
  max_call_minutes: "Longest call (minutes)",
} satisfies Partial<Record<keyof Requirements, string>>;

/** "Mon–Sat 09:00–18:00", one line per set of days. */
export const hoursLine = (h: Requirements["opening_hours"][number]) =>
  `${h.days} ${h.opens}–${h.closes}`;

/** The reverse of hoursLine; undefined if the line isn't "days opens–closes". */
export function parseHoursLine(line: string) {
  const match = /^(.+?)\s+(\S+)\s*[-–]\s*(\S+)$/.exec(line.trim());
  return match
    ? { days: match[1]!, opens: match[2]!, closes: match[3]! }
    : undefined;
}
