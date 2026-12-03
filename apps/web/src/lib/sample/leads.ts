import {
  type CallOutcome,
  type Interest,
  SAMPLE_AGENT,
  type SampleCall,
  type SampleLead,
} from "./data";

// The Leads page's rows and filters, from the sample leads and their calls (no leads backend yet).

export type LeadRow = SampleLead & {
  outcome: CallOutcome | undefined; // its latest call's
  employee: string;
  channel: string;
  calls: number;
  credits: number;
  lastDaysAgo: number;
  lastTime: string;
  captured: string | undefined; // the first field its calls saved, for the card's chip
  summary: string;
};

export const INTERESTS: Interest[] = ["Hot", "Warm", "Cold"];

export const LEAD_SORTS = {
  recent: "Most recent",
  interest: "Most interested",
  calls: "Most calls",
  name: "Name A–Z",
} as const;
export type LeadSort = keyof typeof LEAD_SORTS;

export type LeadFilters = {
  query: string;
  outcome?: CallOutcome;
  hotOnly: boolean;
  callback: boolean;
  sort: LeadSort;
};

export function leadRows(leads: SampleLead[], calls: SampleCall[]): LeadRow[] {
  return leads.map((lead) => {
    const mine = lead.callIds.flatMap((id) => calls.filter((c) => c.id === id));
    const last = mine.at(-1);
    return {
      ...lead,
      outcome: last?.outcome,
      employee: SAMPLE_AGENT.name,
      channel: last?.channel ?? "Phone",
      calls: mine.length,
      credits: mine.reduce((sum, c) => sum + c.credits, 0),
      lastDaysAgo: last?.daysAgo ?? Infinity,
      lastTime: last?.time ?? "",
      captured: mine.flatMap((c) => Object.values(c.captured))[0],
      summary: last?.summary ?? "",
    };
  });
}

// Leads with no calls are Infinity days ago, and Infinity - Infinity is NaN: equal days compare as 0.
const recent = (a: LeadRow, b: LeadRow) =>
  (a.lastDaysAgo === b.lastDaysAgo ? 0 : a.lastDaysAgo - b.lastDaysAgo) ||
  b.lastTime.localeCompare(a.lastTime);
const interestRank = (r: LeadRow) => INTERESTS.indexOf(r.interest);

const SORT_BY: Record<LeadSort, (a: LeadRow, b: LeadRow) => number> = {
  recent,
  interest: (a, b) => interestRank(a) - interestRank(b) || recent(a, b),
  calls: (a, b) => b.calls - a.calls || recent(a, b),
  name: (a, b) => a.name.localeCompare(b.name),
};

const digits = (s: string) => s.replace(/\s+/g, "");

export function filterLeads(rows: LeadRow[], f: LeadFilters) {
  const q = f.query.trim().toLowerCase();
  return rows
    .filter(
      (r) =>
        !q ||
        r.name.toLowerCase().includes(q) ||
        digits(r.phone).includes(digits(q)) ||
        (r.captured?.toLowerCase().includes(q) ?? false),
    )
    .filter((r) => !f.outcome || r.outcome === f.outcome)
    .filter((r) => !f.hotOnly || r.interest === "Hot")
    .filter((r) => !f.callback || r.pendingCallback)
    .sort(SORT_BY[f.sort]);
}

/** Who to call first: hot leads, then those waiting for a callback, then warm, then cold. */
export function priorityOrder(rows: LeadRow[]) {
  const rank = (r: LeadRow) =>
    r.interest === "Hot"
      ? 0
      : r.pendingCallback
        ? 1
        : r.interest === "Warm"
          ? 2
          : 3;
  return [...rows].sort((a, b) => rank(a) - rank(b) || recent(a, b));
}
