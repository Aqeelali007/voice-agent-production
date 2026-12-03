import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import {
  getIntegrationAction,
  normalizeLocalTime,
} from "@/server/integrations/catalog";
import {
  integrationOAuthConfig,
  loadOAuthCredential,
  rotateOAuthCredential,
  validateOAuthScopes,
} from "@/server/integrations/oauth";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Official endpoints and scopes verified 2026-12-01:
// https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query
// https://developers.google.com/workspace/calendar/api/v3/reference/events
// https://developers.google.com/workspace/calendar/api/v3/reference/events/insert
// https://developers.google.com/workspace/calendar/api/v3/reference/events/list (privateExtendedProperty filter)
// https://developers.google.com/workspace/calendar/api/v3/reference/events/get
// https://developers.google.com/workspace/calendar/api/v3/reference/events/patch (If-Match etag, sendUpdates)
// https://developers.google.com/workspace/calendar/api/v3/reference/events/delete
// https://developers.google.com/workspace/calendar/api/guides/extended-properties
// list/get/patch/delete are all covered by the calendar.events scope the connection already requires.
// https://developers.google.com/workspace/calendar/api/auth
// https://developers.google.com/identity/protocols/oauth2/web-server#refreshing-an-access-token
export const GOOGLE_CALENDAR_ENDPOINTS = Object.freeze({
  freeBusy: "https://www.googleapis.com/calendar/v3/freeBusy",
  events: "https://www.googleapis.com/calendar/v3/calendars",
  token: "https://oauth2.googleapis.com/token",
});

const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
const MAX_BUSY_PERIODS = 100;
const MAX_RESPONSE_BYTES = 128 * 1024;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

export const CALENDAR_ACTION_IDS = [
  "check_availability",
  "find_free_slots",
  "create_event",
  "list_events",
  "reschedule_event",
  "cancel_event",
] as const;
export type CalendarActionId = (typeof CALENDAR_ACTION_IDS)[number];
/** The private extended property binding an event to the caller it was booked for (a keyed hash, never the number). */
export const CALLER_PROPERTY = "vaCaller";
const MAX_LISTED_EVENTS = 25;
type CalendarErrorCode =
  | "invalid_action"
  | "invalid_input"
  | "configuration_error"
  | "invalid_connection"
  | "insufficient_scope"
  | "invalid_credential"
  | "not_found"
  | "caller_unverified"
  | "slot_unavailable"
  | "provider_error"
  | "rate_limited"
  | "timeout"
  | "internal_error";

interface CalendarTimeInput {
  calendarId: string;
  startAt: string;
  endAt: string;
  timeZone: string;
}

const DAY_MS = 86_400_000;
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const OpenHours = z
  .strictObject({ open: HHMM, close: HHMM })
  .refine((hours) => hours.open < hours.close, "Closing must be after opening.")
  .nullable();
/** When and how appointments can be booked; saved as JSON text in the connection settings (they hold flat values). */
export const BookingRules = z.strictObject({
  hours: z.array(OpenHours).length(7), // Sunday first; null = closed
  slotMinutes: z.number().int().min(5).max(240),
  bufferMinutes: z.number().int().min(0).max(120),
  minNoticeMinutes: z.number().int().min(0).max(10_080),
  maxDaysAhead: z.number().int().min(1).max(365),
});
export type BookingRules = z.infer<typeof BookingRules>;
export const DEFAULT_BOOKING_RULES: BookingRules = {
  hours: [
    null,
    ...Array.from({ length: 6 }, () => ({ open: "09:00", close: "18:00" })),
  ],
  slotMinutes: 30,
  bufferMinutes: 0,
  minNoticeMinutes: 60,
  maxDaysAhead: 30,
};
/** The saved rules, or the defaults when none are saved (or the saved text is unreadable). */
export function bookingRulesOf(settings: Record<string, unknown>) {
  try {
    const parsed = BookingRules.safeParse(
      JSON.parse(String(settings.bookingRules)),
    );
    return parsed.success ? parsed.data : DEFAULT_BOOKING_RULES;
  } catch {
    return DEFAULT_BOOKING_RULES;
  }
}

interface CreateEventInput extends CalendarTimeInput {
  summary: string;
  description?: string;
  attendeeEmail?: string;
}

export interface GoogleCalendarActionMetadata {
  idempotencyKey?: string;
}

export interface GoogleCalendarAdapterRequest {
  scope: OrgScope;
  /** The caller's keyed number hash from the trusted call session (never from the model). */
  callerKey?: string;
  /** "phone" when the trusted session is a phone call (a booking then needs the caller's number). */
  channel?: "phone";
  integrationId: string;
  actionId: CalendarActionId;
  input: unknown;
  metadata?: GoogleCalendarActionMetadata;
  fetch?: typeof fetch;
  now?: Date;
  timeoutMs?: number;
}

export type GoogleCalendarReference =
  | {
      provider: "google_calendar";
      resourceType: "freebusy";
      calendarId: string;
    }
  | {
      provider: "google_calendar";
      resourceType: "event";
      resourceId: string;
      calendarId: string;
    };

export type GoogleCalendarActionResult =
  | {
      ok: true;
      outcome: "completed";
      actionId: CalendarActionId;
      result: unknown;
      reference: GoogleCalendarReference;
    }
  | {
      ok: false;
      outcome: "failed" | "unknown";
      actionId: string;
      error: {
        code: CalendarErrorCode;
        message: string;
        retryable: boolean;
      };
      reference?: GoogleCalendarReference;
    };

class AdapterFailure extends Error {
  constructor(
    readonly code: CalendarErrorCode,
    message: string,
    readonly retryable = false,
    readonly outcome: "failed" | "unknown" = "failed",
    readonly reference?: GoogleCalendarReference,
  ) {
    super(message);
    this.name = "AdapterFailure";
  }
}

class DuplicateEventId extends Error {}

const RefreshResponse = z.object({
  access_token: z.string().trim().min(1).max(16_384),
  expires_in: z.number().int().min(1).max(31_536_000),
  scope: z.string().trim().min(1).max(64_000).optional(),
  token_type: z
    .string()
    .trim()
    .refine((value) => value.toLowerCase() === "bearer"),
});

const FreeBusyResponse = z.object({
  calendars: z.record(
    z.string(),
    z.object({
      errors: z.array(z.unknown()).optional(),
      busy: z.array(
        z.object({
          start: z.iso.datetime({ offset: true }),
          end: z.iso.datetime({ offset: true }),
        }),
      ),
    }),
  ),
});

const EventResponse = z.object({
  id: z.string().trim().min(1).max(500),
  status: z.string().optional(),
  etag: z.string().max(200).optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  attendees: z.array(z.object({ email: z.string().optional() })).optional(),
  start: z.object({
    dateTime: z.iso.datetime({ offset: true }),
  }),
  end: z.object({
    dateTime: z.iso.datetime({ offset: true }),
  }),
  extendedProperties: z
    .object({
      private: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

function failure(
  actionId: string,
  error: AdapterFailure,
): GoogleCalendarActionResult {
  return {
    ok: false,
    outcome: error.outcome,
    actionId,
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    },
    ...(error.reference ? { reference: error.reference } : {}),
  };
}

function timeoutSignal(timeoutMs: number) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000)
    throw new AdapterFailure(
      "configuration_error",
      "The provider request timeout is invalid.",
    );
  return AbortSignal.timeout(timeoutMs);
}

function isAbortError(error: unknown) {
  return (
    error instanceof DOMException &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function abortable<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted)
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError"),
    );
  return new Promise((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    value.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function responseJson(response: Response, signal: AbortSignal) {
  const declaredLength = response.headers.get("content-length");
  if (
    declaredLength !== null &&
    (!/^\d+$/.test(declaredLength) ||
      BigInt(declaredLength) > BigInt(MAX_RESPONSE_BYTES))
  )
    throw new Error("Response body is too large.");
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const read = await abortable(reader.read(), signal);
      if (read.done) break;
      size += read.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("Response body is too large.");
      }
      chunks.push(read.value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text) as unknown;
}

async function loadConnection(
  scope: OrgScope,
  integrationId: string,
): Promise<{
  calendarId: string;
  grantedScopes: string[];
  rules: BookingRules;
}> {
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        provider: integrations.provider,
        status: integrations.connectionStatus,
        settings: integrations.connectionSettings,
        grantedScopes: integrations.grantedScopes,
      })
      .from(integrations)
      .where(eq(integrations.id, integrationId)),
  );
  if (!connection || connection.provider !== "google_calendar")
    throw new AdapterFailure(
      "invalid_connection",
      "The Google Calendar connection is not available.",
    );
  if (connection.status !== "connected")
    throw new AdapterFailure(
      "invalid_connection",
      "The Google Calendar connection must be reconnected.",
    );
  const calendarId = connection.settings.calendarId;
  if (typeof calendarId !== "string" || !calendarId.trim())
    throw new AdapterFailure(
      "configuration_error",
      "A Google Calendar must be configured for this connection.",
    );
  return {
    calendarId: calendarId.trim(),
    grantedScopes: connection.grantedScopes,
    rules: bookingRulesOf(connection.settings),
  };
}

interface EventTargetInput {
  calendarId: string;
  eventId: string;
}
interface FreeSlotsInput {
  calendarId: string;
  timeZone: string;
  date?: string;
  partOfDay?: "morning" | "afternoon" | "evening" | "any";
  after?: string;
  limit?: number;
}
const TIMED = new Set<string>([
  "check_availability",
  "create_event",
  "list_events",
  "reschedule_event",
]);
interface RescheduleInput extends CalendarTimeInput, EventTargetInput {}

// Times from the model are local wall-clock time in `timeZone`; Google's freeBusy/list need real instants.
function zoneOffsetMs(ms: number, timeZone: string) {
  const whole = Math.floor(ms / 1000) * 1000;
  return Date.parse(`${localTime(whole, timeZone)}Z`) - whole;
}
/** "YYYY-MM-DDTHH:MM:SS" wall-clock time of an instant in the zone. */
function localTime(ms: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(ms)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}
/** The instant a local wall-clock time is in the zone (DST-safe; a time skipped by a clock change moves forward). */
function instantOf(local: string, timeZone: string) {
  const asUtc = Date.parse(`${normalizeLocalTime(local)}Z`);
  return asUtc - zoneOffsetMs(asUtc - zoneOffsetMs(asUtc, timeZone), timeZone);
}
const localOfOffset = (value: string, timeZone: string) =>
  localTime(Date.parse(value), timeZone);

function parseInput(actionId: CalendarActionId, input: unknown) {
  const action = getIntegrationAction("google_calendar", actionId);
  const parsed = action.inputSchema.schema.safeParse(input);
  if (!parsed.success)
    throw new AdapterFailure(
      "invalid_input",
      "The calendar action input is invalid.",
    );
  const value = parsed.data as CalendarTimeInput &
    CreateEventInput &
    EventTargetInput &
    FreeSlotsInput;
  if (!TIMED.has(actionId)) return value;
  value.startAt = normalizeLocalTime(value.startAt);
  // Seconds never count: 17:30:59 must not run past a 18:00 closing, and a booking is whole minutes.
  if (actionId !== "list_events")
    value.startAt = `${value.startAt.slice(0, 16)}:00`;
  // create/reschedule may omit endAt: the business's slot length sets it once the connection is loaded.
  if (value.endAt !== undefined) value.endAt = normalizeLocalTime(value.endAt);
  if (
    value.endAt !== undefined &&
    instantOf(value.endAt, value.timeZone) -
      instantOf(value.startAt, value.timeZone) >
      MAX_RANGE_MS
  )
    throw new AdapterFailure(
      "invalid_input",
      "The requested calendar interval is too long.",
    );
  return value;
}

function requireCreateMetadata(
  value: CalendarTimeInput | CreateEventInput,
  metadata?: GoogleCalendarActionMetadata,
) {
  const event = value as CreateEventInput;
  if (
    typeof metadata?.idempotencyKey !== "string" ||
    !metadata.idempotencyKey.trim() ||
    metadata.idempotencyKey.length > 500
  )
    throw new AdapterFailure(
      "invalid_input",
      "An idempotency key is required to create an event.",
    );
  return event;
}

async function providerRequest(
  request: GoogleCalendarAdapterRequest,
  accessToken: string,
  url: string,
  init: RequestInit,
  mayHaveWritten = false,
  reconcileDuplicateEventId = false,
  missingIsNotOurs = false, // event get/patch/delete only: a missing event is "not found"
) {
  try {
    const signal = timeoutSignal(request.timeoutMs ?? 15_000);
    const response = await abortable(
      (request.fetch ?? fetch)(url, {
        ...init,
        headers: {
          accept: "application/json",
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          ...init.headers,
        },
        cache: "no-store",
        redirect: "error",
        signal,
      }),
      signal,
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 409 && reconcileDuplicateEventId)
        throw new DuplicateEventId();
      providerHttpFailure(response.status, mayHaveWritten, missingIsNotOurs);
    }
    try {
      return await responseJson(response, signal);
    } catch (error) {
      if (isAbortError(error)) throw error;
      throw new AdapterFailure(
        "provider_error",
        "Google Calendar returned an invalid response.",
        false,
        mayHaveWritten ? "unknown" : "failed",
      );
    }
  } catch (error) {
    if (error instanceof AdapterFailure || error instanceof DuplicateEventId)
      throw error;
    const timeout = isAbortError(error);
    throw new AdapterFailure(
      timeout ? "timeout" : "provider_error",
      timeout
        ? "Google Calendar did not respond before the timeout."
        : "Google Calendar could not be reached.",
      !mayHaveWritten,
      mayHaveWritten ? "unknown" : "failed",
    );
  }
}

function providerHttpFailure(
  status: number,
  mayHaveWritten: boolean,
  missingIsNotOurs: boolean,
): never {
  if (missingIsNotOurs && (status === 404 || status === 410)) throw notOurs();
  if (status === 401)
    throw new AdapterFailure(
      "invalid_credential",
      "The Google Calendar connection must be reconnected.",
    );
  if (status === 429)
    throw new AdapterFailure(
      "rate_limited",
      "Google Calendar is temporarily rate limiting this request.",
      true,
    );
  if (status === 408 || status >= 500)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar temporarily could not complete the request.",
      !mayHaveWritten,
      mayHaveWritten ? "unknown" : "failed",
    );
  throw new AdapterFailure(
    "provider_error",
    "Google Calendar rejected the request.",
  );
}

async function accessToken(
  request: GoogleCalendarAdapterRequest,
  connection: { calendarId: string; grantedScopes: string[] },
) {
  const action = getIntegrationAction("google_calendar", request.actionId);
  const scopes = validateOAuthScopes(
    connection.grantedScopes,
    action.requiredScopes,
  );
  if (!scopes.ok)
    throw new AdapterFailure(
      "insufficient_scope",
      "The Google Calendar connection has not granted this permission.",
    );
  const credential = await loadOAuthCredential(
    request.scope,
    request.integrationId,
  );
  if (!credential?.accessToken)
    throw new AdapterFailure(
      "invalid_credential",
      "The saved Google Calendar credential cannot be read.",
    );
  const tokenScopes = validateOAuthScopes(
    credential.scopes,
    action.requiredScopes,
  );
  if (!tokenScopes.ok)
    throw new AdapterFailure(
      "insufficient_scope",
      "The saved Google Calendar credential lacks this permission.",
    );
  const expiresAt = credential.expiresAt
    ? Date.parse(credential.expiresAt)
    : Number.POSITIVE_INFINITY;
  const now = request.now ?? new Date();
  if (expiresAt - now.getTime() > TOKEN_EXPIRY_BUFFER_MS)
    return credential.accessToken;
  if (!credential.refreshToken)
    throw new AdapterFailure(
      "invalid_credential",
      "The Google Calendar connection must be reconnected.",
    );
  const config = await integrationOAuthConfig(request.scope, "google_calendar");
  if (!config)
    throw new AdapterFailure(
      "configuration_error",
      "Google integration OAuth is not configured.",
    );

  const refreshValue = await providerRequest(
    request,
    "",
    GOOGLE_CALENDAR_ENDPOINTS.token,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "refresh_token",
        refresh_token: credential.refreshToken,
      }),
    },
  );
  const refreshed = RefreshResponse.safeParse(refreshValue);
  if (!refreshed.success)
    throw new AdapterFailure(
      "invalid_credential",
      "Google could not refresh the saved calendar credential.",
    );
  const refreshedScopes = refreshed.data.scope
    ? refreshed.data.scope.split(/\s+/).filter(Boolean)
    : credential.scopes;
  const refreshedScopeCheck = validateOAuthScopes(
    refreshedScopes,
    action.requiredScopes,
  );
  if (!refreshedScopeCheck.ok)
    throw new AdapterFailure(
      "insufficient_scope",
      "The refreshed Google Calendar credential lacks this permission.",
    );
  const rotated = await rotateOAuthCredential(
    request.scope,
    request.integrationId,
    "google_calendar",
    {
      accessToken: refreshed.data.access_token,
      expiresIn: refreshed.data.expires_in,
      scopes: refreshedScopes,
    },
    now,
  );
  return rotated.accessToken;
}

function freeSlots(
  rangeStart: number,
  rangeEnd: number,
  busyValues: readonly { start: string | number; end: string | number }[],
) {
  const busy = busyValues
    .map((period) => ({
      start: Math.max(new Date(period.start).getTime(), rangeStart),
      end: Math.min(new Date(period.end).getTime(), rangeEnd),
    }))
    .filter((period) => period.end > period.start && period.start < rangeEnd)
    .sort((left, right) => left.start - right.start)
    .reduce<Array<{ start: number; end: number }>>((periods, period) => {
      const previous = periods.at(-1);
      if (!previous || period.start > previous.end) periods.push(period);
      else if (period.end > previous.end) previous.end = period.end;
      return periods;
    }, []);
  const slots: Array<{ start: number; end: number }> = [];
  let cursor = rangeStart;
  for (const period of busy) {
    if (period.start > cursor) slots.push({ start: cursor, end: period.start });
    cursor = Math.max(cursor, period.end);
  }
  if (cursor < rangeEnd) slots.push({ start: cursor, end: rangeEnd });
  return { busy, slots };
}

type Period = { start: number; end: number };
const MINUTE_MS = 60_000;

/** One freeBusy query: the calendar's busy periods overlapping [from, to]. */
async function fetchBusy(
  request: GoogleCalendarAdapterRequest,
  token: string,
  input: { calendarId: string; timeZone: string },
  from: number,
  to: number,
): Promise<Period[]> {
  const value = await providerRequest(
    request,
    token,
    GOOGLE_CALENDAR_ENDPOINTS.freeBusy,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        timeMin: new Date(from).toISOString(),
        timeMax: new Date(to).toISOString(),
        timeZone: input.timeZone,
        items: [{ id: input.calendarId }],
      }),
    },
  );
  const parsed = FreeBusyResponse.safeParse(value);
  const calendar = parsed.success
    ? parsed.data.calendars[input.calendarId]
    : undefined;
  if (!parsed.success || !calendar || calendar.errors?.length)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar could not report availability for this calendar.",
    );
  if (calendar.busy.length > MAX_BUSY_PERIODS)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned too many availability periods.",
    );
  return calendar.busy.map((period) => ({
    start: Date.parse(period.start),
    end: Date.parse(period.end),
  }));
}

/** Busy periods with the event being moved cut out, so it doesn't block its own new time. */
function without(busy: Period[], own?: Period) {
  if (!own) return busy;
  return busy.flatMap((period) =>
    period.end <= own.start || period.start >= own.end
      ? [period]
      : [
          ...(period.start < own.start
            ? [{ start: period.start, end: own.start }]
            : []),
          ...(period.end > own.end
            ? [{ start: own.end, end: period.end }]
            : []),
        ],
  );
}

const minutesOf = (hhmm: string) =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "Friday 4 December" for a local YYYY-MM-DD. */
function spokenDate(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  return `${WEEKDAYS[day.getUTCDay()]} ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}`;
}
/** "Friday 4 December, 4:30 pm" for a local "YYYY-MM-DDTHH:MM:SS". */
function spokenTime(local: string) {
  const hour = Number(local.slice(11, 13));
  return `${spokenDate(local.slice(0, 10))}, ${hour % 12 || 12}:${local.slice(14, 16)} ${hour < 12 ? "am" : "pm"}`;
}

/** Why a start can't be booked under the rules alone (before looking at the calendar). */
function ruleReason(
  rules: BookingRules,
  timeZone: string,
  nowMs: number,
  start: number,
  end: number,
) {
  if (start < nowMs + rules.minNoticeMinutes * MINUTE_MS) return "too_soon";
  if (start > nowMs + rules.maxDaysAhead * DAY_MS) return "too_far";
  const local = localTime(start, timeZone);
  const hours =
    rules.hours[new Date(`${local.slice(0, 10)}T00:00:00Z`).getUTCDay()];
  const finish = localTime(end, timeZone);
  // The whole window must sit inside one open day: a window past closing or onto another day is outside hours.
  return hours &&
    finish.slice(0, 10) === local.slice(0, 10) &&
    minutesOf(local.slice(11, 16)) >= minutesOf(hours.open) &&
    minutesOf(finish.slice(11, 16)) <= minutesOf(hours.close)
    ? undefined
    : "outside_hours";
}

const PARTS = {
  morning: [0, 720],
  afternoon: [720, 960],
  evening: [960, 1440],
  any: [0, 1440],
} as const;

/**
 * The next open slots from `date`: one freeBusy query over at most 7 days, slots on the slot-length grid from each
 * day's opening, wholly inside open hours, clear of busy time plus the buffer, and inside the notice/horizon rules.
 * With `around`, the same day comes first (nearest that time), then later days in order.
 */
async function searchSlots(
  request: GoogleCalendarAdapterRequest,
  token: string,
  rules: BookingRules,
  input: { calendarId: string; timeZone: string },
  options: {
    date: string;
    limit: number;
    partOfDay?: keyof typeof PARTS;
    after?: string;
    around?: number;
    ignore?: Period;
  },
) {
  const zone = input.timeZone;
  const nowMs = (request.now ?? new Date()).getTime();
  const earliest = nowMs + rules.minNoticeMinutes * MINUTE_MS;
  const latest = nowMs + rules.maxDaysAhead * DAY_MS;
  const days = Math.min(7, rules.maxDaysAhead + 1);
  const [partFrom, partTo] = PARTS[options.partOfDay ?? "any"];
  const afterMinute = options.after ? minutesOf(options.after) : 0;
  const candidates: Array<Period & { date: string }> = [];
  for (let index = 0; index < days; index++) {
    const date = addDays(options.date, index);
    const hours = rules.hours[new Date(`${date}T00:00:00Z`).getUTCDay()];
    if (!hours) continue;
    for (
      let minute = minutesOf(hours.open);
      minute + rules.slotMinutes <= minutesOf(hours.close);
      minute += rules.slotMinutes
    ) {
      const hh = String(Math.floor(minute / 60)).padStart(2, "0");
      const start = instantOf(
        `${date}T${hh}:${String(minute % 60).padStart(2, "0")}:00`,
        zone,
      );
      if (
        start >= earliest &&
        start <= latest &&
        minute >= partFrom &&
        minute < partTo &&
        minute >= afterMinute
      )
        candidates.push({
          date,
          start,
          end: start + rules.slotMinutes * MINUTE_MS,
        });
    }
  }
  const through = addDays(options.date, days - 1);
  if (!candidates.length) return { slots: [], through };
  const buffer = rules.bufferMinutes * MINUTE_MS;
  const from = instantOf(`${options.date}T00:00:00`, zone);
  const to = instantOf(`${addDays(options.date, days)}T00:00:00`, zone);
  const busy = without(
    await fetchBusy(request, token, input, from - buffer, to + buffer),
    options.ignore,
  ).map((period) => ({
    start: period.start - buffer,
    end: period.end + buffer,
  }));
  const gaps = freeSlots(from, to, busy).slots;
  const aroundDate =
    options.around === undefined
      ? undefined
      : localTime(options.around, zone).slice(0, 10);
  const rank = (slot: Period & { date: string }) =>
    slot.date === aroundDate
      ? [0, Math.abs(slot.start - options.around!)]
      : [1, slot.start];
  const slots = candidates
    .filter((slot) =>
      gaps.some((gap) => gap.start <= slot.start && slot.end <= gap.end),
    )
    .sort((a, b) => rank(a)[0]! - rank(b)[0]! || rank(a)[1]! - rank(b)[1]!)
    .slice(0, options.limit)
    .map((slot) => {
      const startAt = localTime(slot.start, zone);
      return {
        startAt,
        endAt: localTime(slot.end, zone),
        spoken: spokenTime(startAt),
      };
    });
  return { slots, through };
}

const today = (request: GoogleCalendarAdapterRequest, timeZone: string) =>
  localTime((request.now ?? new Date()).getTime(), timeZone).slice(0, 10);

async function findFreeSlots(
  request: GoogleCalendarAdapterRequest,
  input: FreeSlotsInput,
  token: string,
  rules: BookingRules,
) {
  const now = today(request, input.timeZone);
  const date = input.date && input.date > now ? input.date : now;
  const found = await searchSlots(request, token, rules, input, {
    date,
    limit: input.limit ?? 3,
    partOfDay: input.partOfDay,
    after: input.after,
  });
  const result = {
    kind: "free_slots" as const,
    timeZone: input.timeZone,
    slots: found.slots,
    ...(found.slots.length
      ? {}
      : {
          note: `No free slots found between ${spokenDate(date)} and ${spokenDate(found.through)}. Offer to look at another day or part of the day.`,
        }),
  };
  const normalized = getIntegrationAction(
    "google_calendar",
    "find_free_slots",
  ).outputSchema.schema.safeParse(result);
  if (!normalized.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned invalid availability information.",
    );
  return normalized.data;
}

/** The 3 open slots nearest `start` (same day first), or none when the search itself fails. */
async function alternativesFor(
  request: GoogleCalendarAdapterRequest,
  token: string,
  rules: BookingRules,
  input: { calendarId: string; timeZone: string },
  requested: number,
  reason?: string,
  ignore?: Period,
) {
  try {
    // Beyond the booking horizon nothing near the requested time exists: offer the soonest instead.
    const start =
      reason === "too_far" ? (request.now ?? new Date()).getTime() : requested;
    const date = localTime(start, input.timeZone).slice(0, 10);
    const now = today(request, input.timeZone);
    return (
      await searchSlots(request, token, rules, input, {
        date: date > now ? date : now,
        limit: 3,
        around: start,
        ignore,
      })
    ).slots;
  } catch {
    return [];
  }
}

const WHY = {
  busy: "That time is already taken.",
  outside_hours: "That time is outside the business's booking hours.",
  too_soon: "That time is too soon to book.",
  too_far: "That time is too far ahead to book.",
};

/**
 * Refuses a start that can't be booked (rules, then a fresh freeBusy over the slot plus its buffer), with the
 * nearest open times written into the message: that text is all the model receives of a failed action.
 */
async function requireBookable(
  request: GoogleCalendarAdapterRequest,
  token: string,
  rules: BookingRules,
  input: {
    calendarId: string;
    timeZone: string;
    startAt: string;
    endAt: string;
  },
  ignore?: Period,
) {
  const nowMs = (request.now ?? new Date()).getTime();
  const start = instantOf(input.startAt, input.timeZone);
  const end = instantOf(input.endAt, input.timeZone);
  const buffer = rules.bufferMinutes * MINUTE_MS;
  let reason: keyof typeof WHY | undefined = ruleReason(
    rules,
    input.timeZone,
    nowMs,
    start,
    end,
  );
  if (!reason) {
    const from = start - buffer;
    const to = end + buffer;
    const busy = without(
      await fetchBusy(request, token, input, from, to),
      ignore,
    );
    if (busy.some((period) => period.start < to && period.end > from))
      reason = "busy";
  }
  if (!reason) return;
  const alternatives = await alternativesFor(
    request,
    token,
    rules,
    input,
    start,
    reason,
    ignore,
  );
  throw new AdapterFailure(
    "slot_unavailable",
    `${WHY[reason]} Nothing was booked. ${
      alternatives.length
        ? `Offer the caller one of these open times instead: ${alternatives
            .map((slot) => `${slot.spoken} (startAt ${slot.startAt})`)
            .join("; ")}.`
        : "No other open times were found nearby; ask the caller for another day."
    }`,
  );
}

async function checkAvailability(
  request: GoogleCalendarAdapterRequest,
  input: CalendarTimeInput,
  token: string,
  rules: BookingRules,
) {
  const rangeStart = instantOf(input.startAt, input.timeZone);
  const rangeEnd = instantOf(input.endAt, input.timeZone);
  const buffer = rules.bufferMinutes * MINUTE_MS;
  const busy = await fetchBusy(
    request,
    token,
    input,
    rangeStart - buffer,
    rangeEnd + buffer,
  );
  const computed = freeSlots(rangeStart, rangeEnd, busy);
  if (computed.slots.length > MAX_BUSY_PERIODS)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned too many availability alternatives.",
    );
  const reason =
    ruleReason(
      rules,
      input.timeZone,
      (request.now ?? new Date()).getTime(),
      rangeStart,
      rangeEnd,
    ) ?? (busy.length ? ("busy" as const) : undefined);
  const action = getIntegrationAction("google_calendar", "check_availability");
  const alternatives = reason
    ? await alternativesFor(request, token, rules, input, rangeStart, reason)
    : [];
  const result = {
    kind: "availability" as const,
    timeZone: input.timeZone,
    available: !reason,
    slots: computed.slots.map((slot) => ({
      startAt: localTime(slot.start, input.timeZone),
      endAt: localTime(slot.end, input.timeZone),
    })),
    ...(reason ? { reason, alternatives } : {}),
  };
  const normalized = action.outputSchema.schema.safeParse(result);
  if (!normalized.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned invalid availability information.",
    );
  return normalized.data;
}

async function createEvent(
  request: GoogleCalendarAdapterRequest,
  input: CreateEventInput,
  token: string,
  rules: BookingRules,
) {
  // shortcut: a retry of a create whose first attempt landed would see its own event as busy and be refused;
  // execute.ts never retries an unknown create, so the duplicate-id reconcile below only runs on a lost reply.
  await requireBookable(request, token, rules, input);
  const metadata = request.metadata!;
  const idempotencyHash = createHash("sha256")
    .update(metadata.idempotencyKey!.trim())
    .digest("hex");
  // Google event IDs accept lowercase base32hex, 5-1024 characters; SHA-256 hex fits this contract.
  const eventId = idempotencyHash;
  const url = new URL(
    `${GOOGLE_CALENDAR_ENDPOINTS.events}/${encodeURIComponent(input.calendarId)}/events`,
  );
  // Invite only a caller-supplied attendee; with no attendee there is nobody to notify.
  url.searchParams.set("sendUpdates", input.attendeeEmail ? "all" : "none");
  let value: unknown;
  let reconciled = false;
  try {
    value = await providerRequest(
      request,
      token,
      url.toString(),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: eventId,
          summary: input.summary,
          ...(input.description ? { description: input.description } : {}),
          ...(input.attendeeEmail
            ? { attendees: [{ email: input.attendeeEmail }] }
            : {}),
          start: { dateTime: input.startAt, timeZone: input.timeZone },
          end: { dateTime: input.endAt, timeZone: input.timeZone },
          extendedProperties: {
            private: {
              idempotencyKey: idempotencyHash,
              ...(request.callerKey
                ? { [CALLER_PROPERTY]: request.callerKey }
                : {}),
            },
          },
        }),
      },
      true,
      true,
    );
  } catch (error) {
    if (!(error instanceof DuplicateEventId)) throw error;
    reconciled = true;
    try {
      value = await providerRequest(
        request,
        token,
        `${GOOGLE_CALENDAR_ENDPOINTS.events}/${encodeURIComponent(input.calendarId)}/events/${eventId}`,
        { method: "GET" },
        true,
      );
    } catch (reconcileError) {
      throw new AdapterFailure(
        reconcileError instanceof AdapterFailure
          ? reconcileError.code
          : "provider_error",
        reconcileError instanceof AdapterFailure
          ? reconcileError.message
          : "Google Calendar could not reconcile the existing event.",
        false,
        "unknown",
      );
    }
  }
  const parsed = EventResponse.safeParse(value);
  if (!parsed.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned an invalid event.",
      false,
      "unknown",
    );
  if (
    parsed.data.id !== eventId ||
    (reconciled &&
      (parsed.data.summary !== input.summary ||
        parsed.data.description !== input.description ||
        (parsed.data.attendees?.length ?? 0) !==
          (input.attendeeEmail ? 1 : 0) ||
        parsed.data.attendees?.[0]?.email?.toLowerCase() !==
          input.attendeeEmail?.toLowerCase() ||
        Date.parse(parsed.data.start.dateTime) !==
          instantOf(input.startAt, input.timeZone) ||
        Date.parse(parsed.data.end.dateTime) !==
          instantOf(input.endAt, input.timeZone) ||
        parsed.data.extendedProperties?.private?.idempotencyKey !==
          idempotencyHash))
  )
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar could not safely reconcile the event.",
      false,
      "failed",
    );
  const action = getIntegrationAction("google_calendar", "create_event");
  const result = {
    kind: "calendar_event" as const,
    eventId: parsed.data.id,
    calendarId: input.calendarId,
    timeZone: input.timeZone,
    startAt: localOfOffset(parsed.data.start.dateTime, input.timeZone),
    endAt: localOfOffset(parsed.data.end.dateTime, input.timeZone),
  };
  const normalized = action.outputSchema.schema.safeParse(result);
  if (!normalized.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned invalid event timing.",
      false,
      "unknown",
    );
  return normalized.data;
}

// One answer for "missing", "someone else's" and "cancelled", so a caller can't probe for other people's events.
function notOurs() {
  return new AdapterFailure(
    "not_found",
    "No matching appointment was found for this caller.",
  );
}

function requireCaller(request: GoogleCalendarAdapterRequest) {
  if (!request.callerKey)
    throw new AdapterFailure(
      "caller_unverified",
      "Appointments can only be looked up or changed on a phone call from the caller's own number.",
    );
  return request.callerKey;
}

const eventUrl = (calendarId: string, eventId: string) =>
  `${GOOGLE_CALENDAR_ENDPOINTS.events}/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;

/** Fetches an event and refuses (as "not found") anything not booked for this caller. */
async function getOwnedEvent(
  request: GoogleCalendarAdapterRequest,
  input: EventTargetInput,
  token: string,
  callerKey: string,
) {
  const value = await providerRequest(
    request,
    token,
    eventUrl(input.calendarId, input.eventId),
    { method: "GET" },
    false,
    false,
    true,
  );
  const parsed = EventResponse.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.id !== input.eventId ||
    parsed.data.status === "cancelled" ||
    parsed.data.extendedProperties?.private?.[CALLER_PROPERTY] !== callerKey
  )
    throw notOurs();
  return parsed.data;
}

async function listEvents(
  request: GoogleCalendarAdapterRequest,
  input: CalendarTimeInput,
  token: string,
) {
  const callerKey = requireCaller(request);
  const url = new URL(
    `${GOOGLE_CALENDAR_ENDPOINTS.events}/${encodeURIComponent(input.calendarId)}/events`,
  );
  url.searchParams.set(
    "timeMin",
    new Date(instantOf(input.startAt, input.timeZone)).toISOString(),
  );
  url.searchParams.set(
    "timeMax",
    new Date(instantOf(input.endAt, input.timeZone)).toISOString(),
  );
  url.searchParams.set("timeZone", input.timeZone);
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  url.searchParams.set("showDeleted", "false");
  url.searchParams.set("maxResults", String(MAX_LISTED_EVENTS));
  url.searchParams.set(
    "privateExtendedProperty",
    `${CALLER_PROPERTY}=${callerKey}`,
  );
  const value = await providerRequest(request, token, url.toString(), {
    method: "GET",
  });
  const page = z
    .object({ items: z.array(z.unknown()).max(250).optional() })
    .safeParse(value);
  if (!page.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned an invalid event list.",
    );
  // The server-side filter is only an optimisation: every row is re-checked against the caller here.
  const events = (page.data.items ?? [])
    .map((item) => EventResponse.safeParse(item))
    .flatMap((parsed) =>
      parsed.success &&
      parsed.data.status !== "cancelled" &&
      parsed.data.extendedProperties?.private?.[CALLER_PROPERTY] === callerKey
        ? [
            {
              eventId: parsed.data.id,
              summary: (parsed.data.summary ?? "").slice(0, 500),
              startAt: localOfOffset(
                parsed.data.start.dateTime,
                input.timeZone,
              ),
              endAt: localOfOffset(parsed.data.end.dateTime, input.timeZone),
            },
          ]
        : [],
    )
    .slice(0, MAX_LISTED_EVENTS);
  const normalized = getIntegrationAction(
    "google_calendar",
    "list_events",
  ).outputSchema.schema.safeParse({
    kind: "calendar_events",
    timeZone: input.timeZone,
    events,
  });
  if (!normalized.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned invalid event information.",
    );
  return normalized.data;
}

const notifyGuests = (event: { attendees?: unknown[] }) =>
  (event.attendees?.length ?? 0) > 0 ? "all" : "none";

async function rescheduleEvent(
  request: GoogleCalendarAdapterRequest,
  input: RescheduleInput,
  token: string,
  rules: BookingRules,
) {
  const callerKey = requireCaller(request);
  const event = await getOwnedEvent(request, input, token, callerKey);
  // shortcut: cutting the event out of freeBusy also frees any other event it overlapped; fine for one calendar.
  await requireBookable(request, token, rules, input, {
    start: Date.parse(event.start.dateTime),
    end: Date.parse(event.end.dateTime),
  });
  const url = new URL(eventUrl(input.calendarId, input.eventId));
  url.searchParams.set("sendUpdates", notifyGuests(event));
  // One patch, never retried: a timeout is an unknown outcome. If-Match refuses to overwrite an event that
  // changed since it was read.
  const value = await providerRequest(
    request,
    token,
    url.toString(),
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        ...(event.etag ? { "if-match": event.etag } : {}),
      },
      body: JSON.stringify({
        start: { dateTime: input.startAt, timeZone: input.timeZone },
        end: { dateTime: input.endAt, timeZone: input.timeZone },
      }),
    },
    true,
    false,
    true,
  );
  const parsed = EventResponse.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.id !== input.eventId ||
    parsed.data.extendedProperties?.private?.[CALLER_PROPERTY] !== callerKey
  )
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned an invalid event.",
      false,
      "unknown",
    );
  const normalized = getIntegrationAction(
    "google_calendar",
    "reschedule_event",
  ).outputSchema.schema.safeParse({
    kind: "calendar_event",
    eventId: parsed.data.id,
    calendarId: input.calendarId,
    timeZone: input.timeZone,
    startAt: localOfOffset(parsed.data.start.dateTime, input.timeZone),
    endAt: localOfOffset(parsed.data.end.dateTime, input.timeZone),
  });
  if (!normalized.success)
    throw new AdapterFailure(
      "provider_error",
      "Google Calendar returned invalid event timing.",
      false,
      "unknown",
    );
  return normalized.data;
}

async function cancelEvent(
  request: GoogleCalendarAdapterRequest,
  input: EventTargetInput,
  token: string,
) {
  const callerKey = requireCaller(request);
  const event = await getOwnedEvent(request, input, token, callerKey);
  const url = new URL(eventUrl(input.calendarId, input.eventId));
  url.searchParams.set("sendUpdates", notifyGuests(event));
  // events.delete answers 204 with no body; never retried, a timeout is an unknown outcome.
  await providerRequest(
    request,
    token,
    url.toString(),
    { method: "DELETE", headers: event.etag ? { "if-match": event.etag } : {} },
    true,
    false,
    true,
  );
  return {
    kind: "calendar_event_cancelled" as const,
    eventId: input.eventId,
    calendarId: input.calendarId,
  };
}

const WRITES = new Set<string>([
  "create_event",
  "reschedule_event",
  "cancel_event",
]);

/** Server-only adapter for the catalog's implemented Google Calendar actions. */
export async function executeGoogleCalendarAction(
  request: GoogleCalendarAdapterRequest,
): Promise<GoogleCalendarActionResult> {
  const actionId = request.actionId;
  try {
    if (!CALENDAR_ACTION_IDS.includes(actionId))
      throw new AdapterFailure(
        "invalid_action",
        "The Google Calendar action is not supported.",
      );
    const input = parseInput(actionId, request.input);
    if (actionId === "create_event") {
      requireCreateMetadata(input, request.metadata);
      // Hidden caller ID: a booking with no owner could never be found, moved or cancelled by the caller.
      if (request.channel === "phone" && !request.callerKey)
        throw new AdapterFailure(
          "caller_unverified",
          "I can't book without the caller's phone number, which is hidden on this call. Offer to hand the caller over to a person instead.",
        );
    }
    // Checked before any provider request (including token refresh).
    if (
      actionId === "list_events" ||
      actionId === "reschedule_event" ||
      actionId === "cancel_event"
    )
      requireCaller(request);
    const connection = await loadConnection(
      request.scope,
      request.integrationId,
    );
    if (input.calendarId !== connection.calendarId)
      throw new AdapterFailure(
        "invalid_input",
        "The selected calendar does not match the configured calendar.",
      );
    const token = await accessToken(request, connection);
    // The business sets the appointment length; whatever endAt the model sent is replaced.
    if (actionId === "create_event" || actionId === "reschedule_event")
      input.endAt = localTime(
        instantOf(input.startAt, input.timeZone) +
          connection.rules.slotMinutes * MINUTE_MS,
        input.timeZone,
      );
    const completed = (result: unknown, reference: GoogleCalendarReference) =>
      ({
        ok: true,
        outcome: "completed",
        actionId,
        result,
        reference,
      }) as const;
    const eventRef = (resourceId: string): GoogleCalendarReference => ({
      provider: "google_calendar",
      resourceType: "event",
      resourceId,
      calendarId: input.calendarId,
    });
    const calendarRef: GoogleCalendarReference = {
      provider: "google_calendar",
      resourceType: "freebusy",
      calendarId: input.calendarId,
    };
    if (actionId === "check_availability")
      return completed(
        await checkAvailability(request, input, token, connection.rules),
        calendarRef,
      );
    if (actionId === "find_free_slots")
      return completed(
        await findFreeSlots(request, input, token, connection.rules),
        calendarRef,
      );
    if (actionId === "list_events")
      return completed(await listEvents(request, input, token), calendarRef);
    if (actionId === "reschedule_event") {
      const result = await rescheduleEvent(
        request,
        input,
        token,
        connection.rules,
      );
      return completed(
        result,
        eventRef((result as { eventId: string }).eventId),
      );
    }
    if (actionId === "cancel_event") {
      const result = await cancelEvent(request, input, token);
      return completed(
        result,
        eventRef((result as { eventId: string }).eventId),
      );
    }
    const result = await createEvent(request, input, token, connection.rules);
    return completed(result, eventRef((result as { eventId: string }).eventId));
  } catch (error) {
    if (error instanceof AdapterFailure) return failure(actionId, error);
    return failure(
      actionId,
      new AdapterFailure(
        "internal_error",
        "The Google Calendar action could not be completed.",
        false,
        WRITES.has(actionId) ? "unknown" : "failed",
      ),
    );
  }
}
