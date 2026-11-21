import {
  type CallOutcome,
  type SampleCall,
  type SampleLead,
  type Tier,
  TAX_RATE,
  TIERS,
} from "./data";

// Every figure the sample screens show is computed here from ./data, so pages always agree.

const CONNECTED_SECONDS = 15; // a call with this much talk counts as a conversation
const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);
const sum = (calls: SampleCall[], pick: (c: SampleCall) => number) =>
  calls.reduce((total, c) => total + pick(c), 0);

/** Headline numbers for a set of calls. Rates are 0–1. */
export function callTotals(calls: SampleCall[]) {
  const qualified = calls.filter((c) => c.outcome === "Qualified").length;
  const connected = calls.filter(
    (c) => c.talkSeconds >= CONNECTED_SECONDS,
  ).length;
  const talkSeconds = sum(calls, (c) => c.talkSeconds);
  return {
    calls: calls.length,
    qualified,
    noResponse: calls.length - qualified,
    connected,
    talkSeconds,
    avgTalkSeconds:
      calls.length === 0 ? 0 : Math.round(talkSeconds / calls.length),
    credits: sum(calls, (c) => c.credits),
    connectRate: share(connected, calls.length),
    conversion: share(qualified, calls.length),
  };
}

const OUTCOMES: CallOutcome[] = ["Qualified", "No response"];

/** How many calls ended in each outcome, with each one's share of all calls. */
export function outcomeBreakdown(calls: SampleCall[]) {
  return OUTCOMES.map((outcome) => {
    const count = calls.filter((c) => c.outcome === outcome).length;
    return { outcome, count, share: share(count, calls.length) };
  });
}

/** Calls and credits per day for the last `days` days, oldest first and today last. */
export function callsPerDay(calls: SampleCall[], days: number) {
  return Array.from({ length: days }, (_, i) => {
    const daysAgo = days - 1 - i;
    const day = calls.filter((c) => c.daysAgo === daysAgo);
    return { daysAgo, calls: day.length, credits: sum(day, (c) => c.credits) };
  });
}

/** Calls → Connected → Qualified, each with its share of all calls. */
export function funnel(calls: SampleCall[]) {
  const { calls: total, connected, qualified } = callTotals(calls);
  return [
    { stage: "Calls", count: total },
    { stage: "Connected", count: connected },
    { stage: "Qualified", count: qualified },
  ].map((s) => ({ ...s, share: share(s.count, total) }));
}

/** A lead's outcome: that of its latest call. */
export function leadOutcome(lead: SampleLead, calls: SampleCall[]) {
  const last = lead.callIds.at(-1);
  return calls.find((c) => c.id === last)?.outcome;
}

export function leadStats(leads: SampleLead[], calls: SampleCall[]) {
  return {
    total: leads.length,
    qualified: leads.filter((l) => leadOutcome(l, calls) === "Qualified")
      .length,
    pendingCallback: leads.filter((l) => l.pendingCallback).length,
    hot: leads.filter((l) => l.interest === "Hot").length,
  };
}

/** The balance and what the calls spent, from the call list. */
export function creditSummary(
  calls: SampleCall[],
  account: { balance: number; lowThreshold: number },
) {
  return {
    balance: account.balance,
    low: account.balance < account.lowThreshold,
    spent24h: sum(
      calls.filter((c) => c.daysAgo === 0),
      (c) => c.credits,
    ),
    spent30d: sum(
      calls.filter((c) => c.daysAgo < 30),
      (c) => c.credits,
    ),
  };
}

/** Minutes of talk a balance buys at a tier's price. */
export const talkTimeLeft = (credits: number, tier: Tier) =>
  credits / TIERS[tier].creditsPerMinute;

/** A price in ₹ with GST, rounded to whole rupees. */
export const priceWithTax = (rupees: number) =>
  Math.round(rupees * (1 + TAX_RATE));

