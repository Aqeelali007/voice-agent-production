import { EMPTY_REQUIREMENTS, Requirements } from "@/server/builder/schemas";

// What must be known before the builder may design the agent, and the checks on what the user said.
// Both run on the stored requirements, without a model call: the builder page shows them, the next
// discovery turn is told about them, and generating is refused while any remain.

/** The critical items, each with why it's needed (the brief: "explain why critical information is needed"). */
const CRITICAL: {
  label: string;
  why: string;
  known: (r: Requirements) => boolean;
}[] = [
  {
    label: "The business",
    why: "The agent introduces itself with it, and its answers depend on what the business does.",
    known: (r) => Boolean(r.business_name?.trim() || r.business_type?.trim()),
  },
  {
    label: "What the agent should do",
    why: "The whole call flow is designed around it.",
    known: (r) => Boolean(r.purpose?.trim()),
  },
  {
    label: "The main language",
    why: "Callers are greeted in it, and it decides which voices fit.",
    known: (r) => r.primary_language !== null,
  },
];

export function stillNeeded(r: Requirements) {
  return CRITICAL.filter((c) => !c.known(r)).map(({ label, why }) => ({
    label,
    why,
  }));
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What the user told the builder that can't be right as it stands. Overnight hours are allowed. */
export function requirementProblems(r: Requirements): string[] {
  const problems: string[] = [];
  if (r.timezone && !validTimezone(r.timezone))
    problems.push(
      `${JSON.stringify(r.timezone)} isn't a time zone the agent can use; say it like Asia/Kolkata.`,
    );
  for (const h of r.opening_hours) {
    // quoted: these lines also go into the builder's prompt
    const when = h.days.trim() ? JSON.stringify(h.days.trim()) : "Some days";
    if (!h.days.trim())
      problems.push("Opening hours need the days they apply to.");
    if (!TIME.test(h.opens) || !TIME.test(h.closes))
      problems.push(
        `${when}: write opening and closing times like 09:00 and 18:30.`,
      );
    else if (h.opens === h.closes)
      problems.push(
        `${when}: it opens and closes at the same time (${h.opens}).`,
      );
  }
  if (
    r.max_call_minutes !== null &&
    !(r.max_call_minutes >= 1 && r.max_call_minutes <= 60)
  )
    problems.push("A call can last between 1 and 60 minutes.");
  return problems;
}

function validTimezone(name: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name.includes("/") || name === "UTC"; // IANA names; not abbreviations like IST
  } catch {
    return false;
  }
}

/** Everything that keeps the agent from being generated, in words. */
export const blockers = (r: Requirements) => [
  ...stillNeeded(r).map((c) => `${c.label} is still unknown.`),
  ...requirementProblems(r),
];

/** Stored requirements, with the empty value for any field missing (stored before it existed) or malformed. */
export const withDefaults = (stored: Requirements): Requirements =>
  Object.fromEntries(
    Object.entries(Requirements.shape).map(([key, schema]) => {
      const value = (stored as Record<string, unknown>)[key];
      return [
        key,
        schema.safeParse(value).success
          ? value
          : EMPTY_REQUIREMENTS[key as keyof Requirements],
      ];
    }),
  ) as Requirements;
