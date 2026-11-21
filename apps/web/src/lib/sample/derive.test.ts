import { describe, expect, test } from "vitest";

import {
  callsPerDay,
  callTotals,
  creditSummary,
  funnel,
  leadStats,
  outcomeBreakdown,
  priceWithTax,
  SAMPLE_CALLS,
  SAMPLE_CREDITS,
  SAMPLE_KNOWLEDGE,
  SAMPLE_LEADS,
  SAMPLE_NUMBERS,
  SAMPLE_PACKS,
  SAMPLE_SCRIPT,
  SAMPLE_VOICES,
  talkTimeLeft,
  TAX_RATE,
  TIERS,
  type SampleCall,
} from "@/lib/sample";

const call = (over: Partial<SampleCall>): SampleCall => ({
  id: "c",
  contact: "Test",
  phone: "+91 90000 00000",
  channel: "Phone",
  outcome: "Qualified",
  talkSeconds: 60,
  credits: 6,
  daysAgo: 0,
  time: "10:00",
  summary: "",
  captured: {},
  ...over,
});

describe("the sample data itself", () => {
  test("8 calls from today: 4 qualified, 4 no response, 5–150 s, 3–17 credits", () => {
    expect(SAMPLE_CALLS).toHaveLength(8);
    expect(SAMPLE_CALLS.every((c) => c.daysAgo === 0)).toBe(true);
    expect(SAMPLE_CALLS.filter((c) => c.outcome === "Qualified")).toHaveLength(4);
    expect(SAMPLE_CALLS.filter((c) => c.outcome === "No response")).toHaveLength(4);
    for (const c of SAMPLE_CALLS) {
      expect(c.talkSeconds).toBeGreaterThanOrEqual(5);
      expect(c.talkSeconds).toBeLessThanOrEqual(150);
      expect(c.credits).toBeGreaterThanOrEqual(3);
      expect(c.credits).toBeLessThanOrEqual(17);
    }
  });

  test("ids are unique, and every lead points at real calls", () => {
    const ids = new Set(SAMPLE_CALLS.map((c) => c.id));
    expect(ids.size).toBe(SAMPLE_CALLS.length);
    expect(SAMPLE_LEADS).toHaveLength(8);
    for (const lead of SAMPLE_LEADS) {
      expect(lead.callIds.length).toBeGreaterThan(0);
      for (const id of lead.callIds) expect(ids.has(id)).toBe(true);
    }
  });

  test("the rest of the workspace matches the brief", () => {
    expect(SAMPLE_KNOWLEDGE.filter((k) => k.kind === "fact")).toHaveLength(3);
    expect(SAMPLE_KNOWLEDGE.filter((k) => k.kind === "rule")).toHaveLength(3);
    expect(SAMPLE_SCRIPT.steps).toHaveLength(4);
    expect(SAMPLE_VOICES.length).toBeGreaterThanOrEqual(18);
    expect(new Set(SAMPLE_VOICES.map((v) => v.tier))).toEqual(
      new Set(["Standard", "Premium"]),
    );
    expect(new Set(SAMPLE_VOICES.map((v) => v.code)).size).toBe(
      SAMPLE_VOICES.length,
    );
    expect(SAMPLE_NUMBERS).toHaveLength(50);
    expect(new Set(SAMPLE_NUMBERS.map((n) => n.number)).size).toBe(50);
    expect(SAMPLE_PACKS).toHaveLength(5);
    expect(SAMPLE_CREDITS.balance).toBe(2);
  });
});

describe("callTotals", () => {
  test("adds up the sample day", () => {
    const totals = callTotals(SAMPLE_CALLS);
    expect(totals.calls).toBe(8);
    expect(totals.qualified).toBe(4);
    expect(totals.noResponse).toBe(4);
    expect(totals.credits).toBe(
      SAMPLE_CALLS.reduce((sum, c) => sum + c.credits, 0),
    );
    expect(totals.avgTalkSeconds).toBe(
      Math.round(totals.talkSeconds / totals.calls),
    );
    expect(totals.conversion).toBe(0.5);
  });

  test("an empty list gives zeros, not NaN", () => {
    expect(callTotals([])).toEqual({
      calls: 0,
      qualified: 0,
      noResponse: 0,
      connected: 0,
      talkSeconds: 0,
      avgTalkSeconds: 0,
      credits: 0,
      connectRate: 0,
      conversion: 0,
    });
  });

  test("a call connects at 15 seconds of talk", () => {
    const totals = callTotals([
      call({ talkSeconds: 14, outcome: "No response" }),
      call({ talkSeconds: 15, outcome: "No response" }),
    ]);
    expect(totals.connected).toBe(1);
    expect(totals.connectRate).toBe(0.5);
  });
});

describe("outcomeBreakdown", () => {
  test("counts and shares per outcome, summing to all calls", () => {
    const rows = outcomeBreakdown(SAMPLE_CALLS);
    expect(rows).toEqual([
      { outcome: "Qualified", count: 4, share: 0.5 },
      { outcome: "No response", count: 4, share: 0.5 },
    ]);
  });
});

describe("callsPerDay", () => {
  test("one entry per day, oldest first, today last", () => {
    const days = callsPerDay(SAMPLE_CALLS, 7);
    expect(days.map((d) => d.daysAgo)).toEqual([6, 5, 4, 3, 2, 1, 0]);
    expect(days.at(-1)).toEqual({
      daysAgo: 0,
      calls: 8,
      credits: callTotals(SAMPLE_CALLS).credits,
    });
    expect(days.slice(0, -1).every((d) => d.calls === 0)).toBe(true);
  });

  test("calls older than the range are left out", () => {
    const days = callsPerDay([call({ daysAgo: 1 }), call({ daysAgo: 9 })], 3);
    expect(days.map((d) => d.calls)).toEqual([0, 1, 0]);
  });
});

describe("funnel", () => {
  test("each stage is a subset of the one before, with its share of calls", () => {
    const stages = funnel(SAMPLE_CALLS);
    expect(stages.map((s) => s.stage)).toEqual([
      "Calls",
      "Connected",
      "Qualified",
    ]);
    expect(stages[0]).toMatchObject({ count: 8, share: 1 });
    expect(stages[2]).toMatchObject({ count: 4, share: 0.5 });
    for (let i = 1; i < stages.length; i++)
      expect(stages[i]!.count).toBeLessThanOrEqual(stages[i - 1]!.count);
  });

  test("no calls gives zero shares", () => {
    expect(funnel([]).every((s) => s.count === 0 && s.share === 0)).toBe(true);
  });
});

describe("leadStats", () => {
  test("a lead's outcome is its latest call's, so lead and call numbers agree", () => {
    const stats = leadStats(SAMPLE_LEADS, SAMPLE_CALLS);
    expect(stats.total).toBe(8);
    expect(stats.qualified).toBe(callTotals(SAMPLE_CALLS).qualified);
    expect(stats.hot).toBe(SAMPLE_LEADS.filter((l) => l.interest === "Hot").length);
    expect(stats.pendingCallback).toBe(
      SAMPLE_LEADS.filter((l) => l.pendingCallback).length,
    );
  });
});

describe("credits", () => {
  test("a balance of 2 is low, and spending comes from the calls", () => {
    const summary = creditSummary(SAMPLE_CALLS, SAMPLE_CREDITS);
    expect(summary.balance).toBe(2);
    expect(summary.low).toBe(true);
    expect(summary.spent24h).toBe(callTotals(SAMPLE_CALLS).credits);
    expect(summary.spent30d).toBe(summary.spent24h);
  });

  test("talk time left depends on the tier's price per minute", () => {
    expect(talkTimeLeft(12, "Standard")).toBe(12 / TIERS.Standard.creditsPerMinute);
    expect(talkTimeLeft(12, "Premium")).toBeLessThan(talkTimeLeft(12, "Standard"));
    expect(talkTimeLeft(0, "Premium")).toBe(0);
  });

  test("price with tax rounds to whole rupees", () => {
    expect(TAX_RATE).toBe(0.18);
    expect(priceWithTax(1000)).toBe(1180);
    expect(priceWithTax(499)).toBe(589);
  });
});
