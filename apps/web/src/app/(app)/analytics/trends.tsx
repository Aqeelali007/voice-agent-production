"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { OUTCOME_FILL } from "@/app/(app)/calls/outcome-tone";
import { formatPercent } from "@/lib/format";
import type { Outcome } from "@/server/calls/filters";

// Performance's Recharts charts: one data colour (--chart-1), status colours only for outcomes, each mark a link
// to the calls it counts. The SVG is for the eye; every figure is also written out beside or below it as text.

const TICK = { fill: "var(--text-muted)", fontSize: 12 };
const TIP = {
  contentStyle: {
    background: "var(--surface-raised)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    fontSize: 12,
  },
  labelStyle: { color: "var(--text)", fontWeight: 500 },
  itemStyle: { color: "var(--text)" },
  cursor: { fill: "var(--surface-sunken)" },
};
const callsText = (n: number) => `${n} call${n === 1 ? "" : "s"}`;

/** Calls per day as columns; a day's column opens its calls. */
export function CallsOverTime({
  days,
}: {
  days: { label: string; calls: number; href: string }[];
}) {
  const router = useRouter();
  return (
    <div aria-hidden className="h-52 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          accessibilityLayer={false}
          data={days}
          margin={{ top: 8, right: 8, bottom: 0, left: -20 }}
        >
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            dataKey="label"
            tick={TICK}
            tickLine={false}
            axisLine={{ stroke: "var(--border)" }}
            minTickGap={24}
          />
          <YAxis
            allowDecimals={false}
            tick={TICK}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip {...TIP} formatter={(v) => [callsText(Number(v)), null]} />
          <Bar
            dataKey="calls"
            fill="var(--chart-1)"
            radius={[4, 4, 0, 0]}
            maxBarSize={28}
            cursor="pointer"
            isAnimationActive={false}
            onClick={(_, i) => {
              const day = days[i];
              if (day?.calls) router.push(day.href);
            }}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export type Stage = {
  stage: string;
  count: number;
  share: number | null;
  href?: string;
};

/** Calls → connected → successful, each bar with its count and share of all calls. */
export function Funnel({ stages }: { stages: Stage[] }) {
  const router = useRouter();
  const data = stages.map((s) => ({
    ...s,
    text: `${s.count} · ${formatPercent(s.share)}`,
  }));
  return (
    <div aria-hidden className="w-full" style={{ height: stages.length * 44 }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          accessibilityLayer={false}
          layout="vertical"
          data={data}
          margin={{ top: 0, right: 72, bottom: 0, left: 0 }}
        >
          <XAxis type="number" hide domain={[0, "dataMax"]} />
          <YAxis
            type="category"
            dataKey="stage"
            width={96}
            tick={TICK}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip {...TIP} formatter={(v) => [callsText(Number(v)), null]} />
          <Bar
            dataKey="count"
            fill="var(--chart-1)"
            radius={[0, 4, 4, 0]}
            barSize={20}
            isAnimationActive={false}
            cursor="pointer"
            onClick={(_, i) => {
              const href = stages[i]?.href;
              if (href) router.push(href);
            }}
          >
            <LabelList dataKey="text" position="right" style={TICK} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export type OutcomeSlice = {
  outcome: Outcome;
  label: string;
  calls: number;
  href: string;
};

/** How calls ended, as one stacked bar in status colours, with a legend that names, counts and links each. */
export function OutcomesBar({ outcomes }: { outcomes: OutcomeSlice[] }) {
  const router = useRouter();
  const total = outcomes.reduce((sum, o) => sum + o.calls, 0);
  const row = Object.fromEntries(outcomes.map((o) => [o.outcome, o.calls]));
  return (
    <div className="flex flex-col gap-3">
      <div aria-hidden className="h-10 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            accessibilityLayer={false}
            layout="vertical"
            data={[row]}
            margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
          >
            <XAxis type="number" hide domain={[0, total]} />
            <YAxis type="category" hide />
            <Tooltip
              {...TIP}
              cursor={false}
              labelFormatter={() => "Outcomes"}
            />
            {outcomes.map((o, i) => (
              <Bar
                key={o.outcome}
                dataKey={o.outcome}
                name={o.label}
                stackId="outcomes"
                fill={OUTCOME_FILL[o.outcome]}
                stroke="var(--surface-raised)"
                strokeWidth={2}
                radius={
                  outcomes.length === 1
                    ? 4
                    : i === 0
                      ? [4, 0, 0, 4]
                      : i === outcomes.length - 1
                        ? [0, 4, 4, 0]
                        : 0
                }
                isAnimationActive={false}
                cursor="pointer"
                onClick={() => router.push(o.href)}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {outcomes.map((o) => (
          <li key={o.outcome} className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={{ background: OUTCOME_FILL[o.outcome] }}
            />
            <Link
              href={o.href}
              className="rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {o.label}
            </Link>
            <span className="ml-auto text-muted-foreground tabular-nums">
              {callsText(o.calls)} ·{" "}
              {formatPercent(total ? o.calls / total : null)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
