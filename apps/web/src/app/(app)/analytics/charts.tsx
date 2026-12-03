import Link from "next/link";
import { useId } from "react";

import { formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { hourRange, WEEKDAYS } from "@/server/calls/filters";

// The analytics page's charts: plain HTML and inline SVG in the one data colour (--chart-1), every mark a link to
// the calls it counts, every figure also written out as text. Text is never in the data colour.

const callsText = (n: number) => `${n} call${n === 1 ? "" : "s"}`;
const MARK_FOCUS =
  "rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring";

/** A titled group of panels: the heading sits on the page, not in another card, so panels never nest. */
export function ChartGroup({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="grid gap-0.5 px-1">
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        <p className="text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

/** A chart's panel: what it shows, the chart, or what to expect when there's nothing to draw. */
export function ChartPanel({
  title,
  description,
  empty,
  flush = false,
  className,
  children,
}: {
  title: string;
  description: string;
  empty: string | false; // the message, when there's nothing to draw
  flush?: boolean; // a table runs edge to edge
  className?: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-elevated",
        className,
      )}
    >
      <div className="grid gap-0.5 border-b px-4 py-3">
        <h3 id={id} className="text-sm font-semibold">
          {title}
        </h3>
        <p className="text-xs leading-5 text-muted-foreground">{description}</p>
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-4",
          !(flush && !empty) && "p-4",
        )}
      >
        {empty ? (
          <p className="rounded-lg border border-dashed px-3 py-6 text-center text-muted-foreground">
            {empty}
          </p>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** The chart's figures as a table, folded away; a row with an href links to its calls. */
export function Numbers({
  head,
  rows,
}: {
  head: [string, string];
  rows: [string, number, string?][];
}) {
  return (
    <details className="border-t pt-3">
      <summary className="w-fit cursor-pointer rounded-sm text-xs font-medium text-muted-foreground hover:text-foreground">
        Show the numbers
      </summary>
      <table className="mt-2 w-full max-w-sm text-sm">
        <thead>
          <tr className="border-b">
            <th
              scope="col"
              className="py-1 text-left text-xs font-medium text-muted-foreground"
            >
              {head[0]}
            </th>
            <th
              scope="col"
              className="py-1 text-right text-xs font-medium text-muted-foreground"
            >
              {head[1]}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value, href]) => (
            <tr key={label} className="border-b last:border-b-0">
              <td className="py-1">
                {href ? (
                  <Link href={href} className={`hover:underline ${MARK_FOCUS}`}>
                    {label}
                  </Link>
                ) : (
                  label
                )}
              </td>
              <td className="py-1 text-right tabular-nums">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export type Bar = {
  key: string;
  label: string;
  note?: string;
  calls: number;
  href?: string;
};

/** Ranked, one-colour bars, each with its label above and its figures beside it. */
export function BarList({ bars }: { bars: Bar[] }) {
  const total = bars.reduce((sum, b) => sum + b.calls, 0);
  const most = Math.max(...bars.map((b) => b.calls));
  return (
    <ol className="flex flex-col gap-3">
      {bars.map((b) => (
        <li key={b.key} className="flex flex-col gap-1">
          <p className="text-sm wrap-break-word">
            {b.href ? (
              <Link href={b.href} className={`hover:underline ${MARK_FOCUS}`}>
                {b.label}
              </Link>
            ) : (
              b.label
            )}
            {b.note && (
              <span className="text-muted-foreground"> · {b.note}</span>
            )}
          </p>
          <div className="flex items-center gap-2">
            <div
              aria-hidden
              className="h-3 rounded-r-[4px] bg-chart-1"
              style={{
                width: `max(2px, calc((100% - 7rem) * ${b.calls / most}))`,
              }}
            />
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {callsText(b.calls)} · {formatPercent(b.calls / total)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** A histogram: one column per bucket, in order, each count on its cap; a bucket with calls links to them. */
export function Columns({
  columns,
}: {
  columns: { key: string; label: string; calls: number; href: string }[];
}) {
  const most = Math.max(...columns.map((c) => c.calls));
  return (
    <ol className="flex gap-1 sm:gap-3">
      {columns.map((c) => (
        <li key={c.key} className="flex min-w-0 flex-1 flex-col gap-1">
          <div
            aria-hidden
            className="flex h-32 flex-col items-center justify-end gap-1 border-b"
          >
            <span className="text-xs tabular-nums">{c.calls}</span>
            <div
              className="w-full max-w-6 rounded-t-[4px] bg-chart-1"
              style={{ height: `calc((100% - 1.25rem) * ${c.calls / most})` }}
            />
          </div>
          <span className="text-center text-xs wrap-break-word text-muted-foreground">
            {c.calls ? (
              <Link href={c.href} className={`hover:underline ${MARK_FOCUS}`}>
                {c.label}
                <span className="sr-only">: {callsText(c.calls)}</span>
              </Link>
            ) : (
              <>
                {c.label}
                <span className="sr-only">: no calls</span>
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}

const RAMP = ["bg-chart-1/25", "bg-chart-1/50", "bg-chart-1/75", "bg-chart-1"]; // one hue, fewer to more
const CELL = "h-6 min-w-6 p-0"; // a 24px hit target in every hour, with calls or not

/** Calls by weekday and hour: a table whose cells are shaded by count; a cell with calls links to them. */
export function Heatmap({
  grid,
  href,
}: {
  grid: number[][]; // [weekday from Monday][hour]
  href: (weekday: number, hour: number) => string;
}) {
  const most = Math.max(...grid.flat());
  const busiest = grid
    .flatMap((row, w) =>
      row.map((calls, h) => ({
        label: `${WEEKDAYS[w]} ${hourRange(h)}`,
        calls,
      })),
    )
    .filter((c) => c.calls)
    .sort((a, b) => b.calls - a.calls);
  return (
    <div className="flex flex-col gap-3">
      {/* focusable, so a keyboard can scroll it */}
      <div
        role="region"
        aria-label="Calls by weekday and hour (scrolls sideways)"
        tabIndex={0}
        className="relative overflow-x-auto rounded-sm" // relative: clips the sr-only labels too
      >
        {/* fixed layout: every hour column gets an equal share (24px or more), labelled or not */}
        <table className="w-full min-w-3xl table-fixed border-separate border-spacing-0.5 text-xs">
          <caption className="sr-only">
            Calls by weekday (rows) and hour of the day, India time (columns)
          </caption>
          <colgroup>
            <col className="w-10" />
            {grid[0]!.map((_, h) => (
              <col key={h} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <td />
              {grid[0]!.map((_, h) => (
                <th
                  key={h}
                  scope="col"
                  className="text-left font-normal text-muted-foreground"
                >
                  {h % 6 === 0 ? h : <span className="sr-only">{h}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, w) => (
              <tr key={w}>
                <th
                  scope="row"
                  className="pr-2 text-left font-normal text-muted-foreground"
                >
                  {WEEKDAYS[w]!.slice(0, 3)}
                  <span className="sr-only">{WEEKDAYS[w]!.slice(3)}</span>
                </th>
                {row.map((calls, h) =>
                  calls ? (
                    <td key={h} className={CELL}>
                      <Link
                        href={href(w, h)}
                        aria-label={`${WEEKDAYS[w]} ${hourRange(h)}: ${callsText(calls)}`}
                        title={`${WEEKDAYS[w]} ${hourRange(h)}: ${callsText(calls)}`}
                        className={`block h-6 min-w-6 ${MARK_FOCUS} ${RAMP[Math.ceil((calls / most) * RAMP.length) - 1]}`}
                      />
                    </td>
                  ) : (
                    <td key={h} className={`${CELL} rounded-sm bg-muted`}>
                      <span className="sr-only">0</span>
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div
        aria-hidden
        className="flex items-center gap-1 text-xs text-muted-foreground"
      >
        <span className="mr-1">No calls</span>
        <span className="size-3 rounded-sm bg-muted" />
        <span className="mx-1">Fewer</span>
        {RAMP.map((shade) => (
          <span key={shade} className={`size-3 rounded-sm ${shade}`} />
        ))}
        <span className="ml-1">More (up to {callsText(most)})</span>
      </div>
      <Numbers
        head={["Hour (India time)", "Calls"]}
        rows={busiest.map((c) => [c.label, c.calls])}
      />
    </div>
  );
}
