import { and, eq, gte, isNull, lt, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import { calls, type CallStatus } from "@/db/schema";
import type { CallOutcome } from "@/lib/call-events";

// Which calls a view is of: the analytics page's filters, and the call list's drill-down from its charts. They come
// from the URL, so each is checked on its own and an invalid one is dropped. Days and hours are India time.

export const PERIODS = [7, 30, 90] as const;

export const OUTCOMES = {
  ended: "Ended by the agent",
  handoff: "Handed to a person",
  time_limit: "Reached its time limit",
  left: "Caller left",
  failed: "Failed",
  in_progress: "In progress or unreported",
} as const;
export type Outcome = keyof typeof OUTCOMES;

/** Call lengths in seconds: each bucket from its `min` up to the next one's. */
export const DURATIONS = [
  { key: "0-30", label: "Under 30 s", min: 0 },
  { key: "30-60", label: "30 s–1 min", min: 30 },
  { key: "60-120", label: "1–2 min", min: 60 },
  { key: "120-300", label: "2–5 min", min: 120 },
  { key: "300-600", label: "5–10 min", min: 300 },
  { key: "600+", label: "10 min or more", min: 600 },
] as const;

const optional = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);
const int = (max: number) =>
  z
    .string()
    .regex(/^\d{1,2}$/)
    .transform(Number)
    .pipe(z.number().max(max));

/** A language code as the runtime reports it ("te-IN"); the filter's "none" (not detected) never matches it. */
export const LANGUAGE_CODE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export const CallFilters = z.object({
  days: optional(
    z.enum(PERIODS.map(String) as ["7", "30", "90"]).transform(Number),
  ),
  agent: optional(z.uuid()),
  language: optional(
    z.union([z.literal("none"), z.string().regex(LANGUAGE_CODE)]),
  ),
  outcome: optional(z.enum(Object.keys(OUTCOMES) as [Outcome, ...Outcome[]])),
  date: optional(z.iso.date().refine((d) => d >= "2000-01-01")), // an India-time day; earlier ones have no calls
  weekday: optional(int(6)), // 0 is Monday
  hour: optional(int(23)),
  duration: optional(z.enum(DURATIONS.map((d) => d.key))),
});
export type CallFilters = z.infer<typeof CallFilters>;

/** Whether any filter is set (an invalid one is parsed as undefined, so its key may still be there). */
export const isFiltered = (f: CallFilters) =>
  Object.values(f).some((v) => v !== undefined);

export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** "09:00–10:00" for hour 9. */
export const hourRange = (hour: number) =>
  `${String(hour).padStart(2, "0")}:00–${String(hour + 1).padStart(2, "0")}:00`;

export const DAY_MS = 24 * 60 * 60 * 1000;
// shortcut: India time for everyone (as src/lib/format.ts); use the workspace's time zone once there's a setting.
const OFFSET_MS = 330 * 60 * 1000;
const localStart = sql`(${calls.startedAt} at time zone 'UTC' + interval '330 minutes')`;

/** The date in India time, read with getUTC*(). */
export const localTime = (date: Date) => new Date(date.getTime() + OFFSET_MS);

/** When the last `days` days began: midnight India time, today counting as one. */
export function periodStart(days: number, now = new Date()) {
  const today =
    Math.floor((now.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
  return new Date(today - (days - 1) * DAY_MS);
}

/** How the call went, as the outcome filter and callResult() name it. */
export function outcomeOf(call: {
  status: CallStatus;
  outcome: CallOutcome | null;
}): Outcome {
  if (call.status !== "ended") return call.status;
  return call.outcome ?? "left";
}

/** The duration bucket of a call this many seconds long (none for a negative length, as in SQL). */
export const durationOf = (seconds: number) =>
  DURATIONS.findLast((d) => seconds >= d.min)?.key;

const OUTCOME_WHERE: Record<Outcome, SQL | undefined> = {
  ended: and(eq(calls.status, "ended"), eq(calls.outcome, "ended")),
  handoff: and(eq(calls.status, "ended"), eq(calls.outcome, "handoff")),
  time_limit: and(eq(calls.status, "ended"), eq(calls.outcome, "time_limit")),
  left: and(eq(calls.status, "ended"), isNull(calls.outcome)),
  failed: eq(calls.status, "failed"),
  in_progress: eq(calls.status, "in_progress"),
};

/** The SQL condition for these filters, on `calls`. */
export function callsWhere(f: CallFilters, now = new Date()) {
  // to the millisecond, as JavaScript's Dates measure it in summarize()
  const seconds = sql`extract(epoch from date_trunc('milliseconds', ${calls.endedAt}) - date_trunc('milliseconds', ${calls.startedAt}))`;
  const bucket = DURATIONS.findIndex((d) => d.key === f.duration);
  const next = bucket >= 0 ? DURATIONS[bucket + 1] : undefined;
  const day = f.date && new Date(`${f.date}T00:00:00+05:30`);
  return and(
    f.days ? gte(calls.startedAt, periodStart(f.days, now)) : undefined,
    f.agent ? eq(calls.agentId, f.agent) : undefined,
    f.language === "none"
      ? isNull(calls.language)
      : f.language
        ? eq(calls.language, f.language)
        : undefined,
    f.outcome ? OUTCOME_WHERE[f.outcome] : undefined,
    day ? gte(calls.startedAt, day) : undefined,
    day ? lt(calls.startedAt, new Date(day.getTime() + DAY_MS)) : undefined,
    f.weekday !== undefined
      ? sql`extract(isodow from ${localStart}) = ${f.weekday + 1}`
      : undefined,
    f.hour !== undefined
      ? sql`extract(hour from ${localStart}) = ${f.hour}`
      : undefined,
    bucket >= 0 ? sql`${seconds} >= ${DURATIONS[bucket]!.min}` : undefined, // null (unfinished) never matches
    next ? sql`${seconds} < ${next.min}` : undefined,
  );
}

/** The call list, filtered: what a chart's mark links to. A day needs no period. */
export function callsHref(f: CallFilters) {
  const query = new URLSearchParams(
    Object.entries(f.date ? { ...f, days: undefined } : f).flatMap(([k, v]) =>
      v === undefined ? [] : [[k, String(v)]],
    ),
  );
  return `/calls?${query}`;
}
