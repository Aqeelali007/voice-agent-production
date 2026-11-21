import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { summarize } from "@/server/calls/analytics";
import { periodStart } from "@/server/calls/filters";

import { Heatmap } from "./charts";
import { Breakdowns, Quality, Technical } from "./sections";

// Layout guards for the heatmap, without a browser: what the markup must carry for every hour to keep its width.

describe("heatmap", () => {
  const grid = Array.from({ length: 7 }, (_, w) =>
    Array.from({ length: 24 }, (_, h) => ((w + h) % 5 === 0 ? w + 1 : 0)),
  );
  const html = renderToStaticMarkup(
    <Heatmap grid={grid} href={(w, h) => `/calls?weekday=${w}&hour=${h}`} />,
  );
  const heatmap = html.slice(0, html.indexOf("</table>")); // not the numbers table below it
  const classes = (tag: string) =>
    [...heatmap.matchAll(new RegExp(`<${tag}[^>]*class="([^"]*)"`, "g"))].map(
      (m) => m[1]!.split(" "),
    );

  test("every hour gets a column of its own, labelled or not, in a fixed layout", () => {
    expect(classes("table")[0]).toEqual(
      expect.arrayContaining(["table-fixed", "w-full"]),
    );
    expect(heatmap.match(/<col[ />]/g)).toHaveLength(25); // the weekday column and 24 hours
  });

  test("every cell, with calls or not, is at least 24px each way, and each link fills its cell", () => {
    const cells = classes("td");
    expect(cells).toHaveLength(7 * 24);
    for (const cell of cells)
      expect(cell).toEqual(expect.arrayContaining(["h-6", "min-w-6"]));
    const links = classes("a");
    expect(links).toHaveLength(grid.flat().filter(Boolean).length);
    for (const link of links)
      expect(link).toEqual(expect.arrayContaining(["block", "h-6", "min-w-6"]));
  });

  test("the scrolling region is positioned, so it clips its screen-reader-only labels too", () => {
    const region = html.match(/<div role="region"[^>]*class="([^"]*)"/)?.[1];
    expect(region?.split(" ")).toEqual(
      expect.arrayContaining(["relative", "overflow-x-auto"]),
    );
  });
});

describe("an analytics view with nothing to chart yet", () => {
  test("one call still in progress: each empty panel says so, and no figure reads NaN or Infinity", () => {
    const startedAt = new Date();
    const stats = summarize(
      [
        {
          agentId: "a1",
          agent: "Lakshmi Gas helpline",
          versionId: "v1",
          status: "in_progress",
          outcome: null,
          startedAt,
          endedAt: null,
          language: null,
          heard: false,
          latency: null,
          tools: null,
          steps: null,
          signals: null,
          evaluation: null,
          followUps: null,
        },
      ],
      new Map(),
      { start: periodStart(7, startedAt), days: 7 },
    );
    const html = renderToStaticMarkup(
      // the charts navigate on click, so they need the app router
      <AppRouterContext.Provider value={{} as AppRouterInstance}>
        <Breakdowns stats={stats} slice={{}} showAgent />
        <Quality stats={stats} />
        <Technical stats={stats} />
      </AppRouterContext.Provider>,
    );
    expect(html).toContain("No call in this view has finished yet.");
    expect(html).toContain("No call got past an intent step in this view.");
    expect(html).toContain("No check applied to these calls yet.");
    expect(html).toContain("No call in this view has the AI");
    expect(html).toContain("AI provider first output, plain turns");
    expect(html).toContain("AI provider first output, tool turns");
    expect(html).toContain("Tool execution wait");
    expect(html).not.toContain("AI, first token");
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  });
});
