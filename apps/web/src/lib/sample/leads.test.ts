import { describe, expect, test } from "vitest";

import { SAMPLE_CALLS, SAMPLE_LEADS } from "./data";
import { leadStats } from "./derive";
import {
  filterLeads,
  type LeadFilters,
  leadRows,
  priorityOrder,
} from "./leads";

const rows = leadRows(SAMPLE_LEADS, SAMPLE_CALLS);
const none: LeadFilters = {
  query: "",
  hotOnly: false,
  callback: false,
  sort: "recent",
};
const names = (f: Partial<LeadFilters>) =>
  filterLeads(rows, { ...none, ...f }).map((r) => r.name);

describe("leadRows", () => {
  test("each lead carries its latest call's outcome, credits and first captured field", () => {
    const priya = rows.find((r) => r.name === "Priya Raman")!;
    expect(priya).toMatchObject({
      outcome: "Qualified",
      credits: 15,
      calls: 1,
      captured: "Cleaning",
      lastTime: "09:12",
    });
    expect(
      rows.find((r) => r.name === "Arjun Mehta")!.captured,
    ).toBeUndefined();
  });

  test("agrees with the shared lead stats", () => {
    const stats = leadStats(SAMPLE_LEADS, SAMPLE_CALLS);
    expect(rows).toHaveLength(stats.total);
    expect(rows.filter((r) => r.outcome === "Qualified")).toHaveLength(
      stats.qualified,
    );
    expect(rows.filter((r) => r.interest === "Hot")).toHaveLength(stats.hot);
  });
});

describe("filterLeads", () => {
  test("no filters: every lead, the most recent first", () => {
    expect(names({})).toHaveLength(SAMPLE_LEADS.length);
    expect(names({})[0]).toBe("Suresh Kumar"); // 16:57, the day's last call
  });

  test("search matches name, phone (spaces ignored) and captured fields, any case", () => {
    expect(names({ query: "meera" })).toEqual(["Meera Iyer"]);
    expect(names({ query: "9845021" })).toEqual(["Priya Raman"]);
    expect(names({ query: "  BRACES " })).toEqual(["Meera Iyer"]);
    expect(names({ query: "nobody" })).toEqual([]);
  });

  test("outcome, hot only and pending callback narrow it, together too", () => {
    expect(names({ outcome: "Qualified" })).toHaveLength(4);
    expect(names({ outcome: "No response" })).toHaveLength(4);
    const hot = names({ hotOnly: true });
    expect(hot.length).toBeGreaterThan(0);
    expect(
      hot.every((n) => rows.find((r) => r.name === n)!.interest === "Hot"),
    ).toBe(true);
    expect(names({ callback: true }).sort()).toEqual([
      "Rahul Nair",
      "Suresh Kumar",
    ]);
    expect(names({ callback: true, outcome: "Qualified" })).toEqual([]);
  });

  test("sorts by name, calls or interest", () => {
    const byName = names({ sort: "name" });
    expect(byName).toEqual([...byName].sort((a, b) => a.localeCompare(b)));
    const byInterest = filterLeads(rows, { ...none, sort: "interest" }).map(
      (r) => r.interest,
    );
    expect(byInterest.indexOf("Cold")).toBeGreaterThan(
      byInterest.lastIndexOf("Warm"),
    );
    expect(byInterest.indexOf("Warm")).toBeGreaterThan(
      byInterest.lastIndexOf("Hot"),
    );
  });
});

describe("leads with no calls yet", () => {
  test("sort after those with calls, in their own order, by recency and by interest", () => {
    const fresh = SAMPLE_LEADS.slice(0, 2).map((l, i) => ({
      ...l,
      id: `new-${i}`,
      name: `New lead ${i}`,
      callIds: [],
    }));
    const all = leadRows([fresh[0]!, ...SAMPLE_LEADS, fresh[1]!], SAMPLE_CALLS);
    const recent = filterLeads(all, none).map((r) => r.name);
    expect(recent.slice(-2)).toEqual(["New lead 0", "New lead 1"]);
    expect(recent.slice(0, -2)).toEqual(names({}));
    for (const sort of ["interest", "calls"] as const)
      expect(filterLeads(all, { ...none, sort })).toHaveLength(all.length);
  });
});

describe("priorityOrder", () => {
  test("hot leads first, then those waiting for a callback, then warm, then cold", () => {
    const order = priorityOrder(rows);
    const rank = order.map((r) =>
      r.interest === "Hot"
        ? 0
        : r.pendingCallback
          ? 1
          : r.interest === "Warm"
            ? 2
            : 3,
    );
    expect(rank).toEqual([...rank].sort((a, b) => a - b));
    expect(order).toHaveLength(rows.length);
  });
});
