import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import {
  buildCallUrl,
  CallDrawerBody,
  CallsView,
  selectCallRows,
  visibleCallColumns,
  type CallRow,
} from "./calls-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/calls",
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("agent=agent-1"),
}));

const rows: CallRow[] = [
  {
    id: "call-older",
    agent: "Reception",
    version: 2,
    user: "Asha",
    kind: "Test call, typed",
    phone: false,
    result: "Ended by the agent",
    outcome: "ended",
    when: "20 Nov 2026, 09:00",
    startedAt: 100,
    seconds: 30,
    length: "30 sec",
    language: "English",
  },
  {
    id: "call-newer",
    agent: "Support",
    version: 3,
    user: null,
    kind: "Phone call",
    phone: true,
    result: "Handed to a person",
    outcome: "handoff",
    when: "21 Nov 2026, 10:00",
    startedAt: 200,
    seconds: 180,
    length: "3 min",
    language: "Hindi",
  },
  {
    id: "call-progress",
    agent: "Support",
    version: 3,
    user: "Ravi",
    kind: "Phone call",
    phone: true,
    result: "In progress",
    outcome: "in_progress",
    when: "21 Nov 2026, 11:00",
    startedAt: 300,
    seconds: null,
    length: "",
    language: "",
  },
];

describe("call row interactions", () => {
  test("searches loaded rows across their operational fields", () => {
    expect(
      selectCallRows(rows, { query: "asha", kind: "all", sort: "newest" }),
    ).toEqual([rows[0]]);
    expect(
      selectCallRows(rows, { query: "hindi", kind: "all", sort: "newest" }),
    ).toEqual([rows[1]]);
    expect(
      selectCallRows(rows, { query: "handed", kind: "all", sort: "newest" }),
    ).toEqual([rows[1]]);
  });

  test("combines kind and sort without changing the source rows", () => {
    const original = rows.map((row) => row.id);

    expect(
      selectCallRows(rows, { query: "", kind: "phone", sort: "oldest" }).map(
        (row) => row.id,
      ),
    ).toEqual(["call-newer", "call-progress"]);
    expect(
      selectCallRows(rows, { query: "", kind: "test", sort: "newest" }).map(
        (row) => row.id,
      ),
    ).toEqual(["call-older"]);
    expect(
      selectCallRows(rows, { query: "", kind: "all", sort: "longest" }).map(
        (row) => row.id,
      ),
    ).toEqual(["call-newer", "call-older", "call-progress"]);
    expect(rows.map((row) => row.id)).toEqual(original);
  });

  test("preserves visible columns and the default hidden version column", () => {
    expect(
      visibleCallColumns(new Set(["version"])).map((column) => column.key),
    ).toEqual(["kind", "result", "length", "language", "user"]);
    expect(
      visibleCallColumns(new Set(["kind", "result", "language"])).map(
        (column) => column.key,
      ),
    ).toEqual(["length", "version", "user"]);
  });

  test("adds and removes only the selected call URL parameter", () => {
    const current = new URLSearchParams("agent=agent-1&call=old&days=30");

    expect(buildCallUrl("/calls", current, "new")).toBe(
      "/calls?agent=agent-1&call=new&days=30",
    );
    expect(buildCallUrl("/calls", current, null)).toBe(
      "/calls?agent=agent-1&days=30",
    );
    expect(buildCallUrl("/calls", new URLSearchParams("call=old"), null)).toBe(
      "/calls",
    );
  });
});

describe("calls view presentation", () => {
  test("renders dedicated mobile cards and desktop rows from the same data", () => {
    const html = renderToStaticMarkup(
      <CallsView
        rows={rows}
        filters={<form>Filters</form>}
        notes={<p>Notes</p>}
        detail={null}
      />,
    );

    expect(html).toContain('aria-label="Calls on mobile"');
    expect(html).toContain('aria-label="Calls on desktop"');
    expect(html).toContain("md:hidden");
    expect(html).toContain("hidden md:block");
    expect(html).toContain("w-full");
    expect(html).toContain("basis-full");
    expect(html).toContain("sm:basis-auto");
    expect(html).toContain("sm:w-auto");
    expect(html.match(/Reception/g)!.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain("Phone call");
    expect(html).toContain("Ended by the agent");
    expect(html).toContain("min-w-0");
    expect(html).toContain("min-h-11");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  test("distinguishes successful detail and pending server detail states", () => {
    const ready = renderToStaticMarkup(
      <CallDrawerBody
        selected="call-newer"
        detail={{ id: "call-newer", node: <p>Server call detail</p> }}
      />,
    );
    const pending = renderToStaticMarkup(
      <CallDrawerBody
        selected="call-newer"
        detail={{ id: "call-older", node: <p>Old server detail</p> }}
      />,
    );

    expect(ready).toContain("Server call detail");
    expect(pending).toContain('aria-label="Loading the call"');
    expect(pending).toContain("Loading call details");
    expect(pending).not.toContain("Old server detail");
  });
});
