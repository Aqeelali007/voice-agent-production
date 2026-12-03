import { createHash, randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrations, users } from "@/db/schema";
import {
  BookingRules,
  DEFAULT_BOOKING_RULES,
  GOOGLE_CALENDAR_ENDPOINTS,
  bookingRulesOf,
  executeGoogleCalendarAction,
} from "@/server/integrations/providers/google-calendar";
import { replaceOAuthCredential } from "@/server/integrations/oauth";
import { startingOrganization } from "@/server/organizations";
import { withOrg } from "@/server/tenancy";

const NOW = new Date("2026-12-01T00:00:00.000Z");
const START = "2026-12-03T10:00:00+05:30";
const END = "2026-12-03T11:00:00+05:30";
const LOCAL_START = "2026-12-03T10:00:00";
const LOCAL_END = "2026-12-03T11:00:00";
// Appointments are always one slot (30 minutes by default) long, whatever endAt the model sends.
const END30 = "2026-12-03T10:30:00+05:30";
const LOCAL_END30 = "2026-12-03T10:30:00";

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "calendar-client");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", "calendar-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setupConnection(
  settings: Record<string, string | number | boolean | null> = {
    calendarId: "primary",
  },
) {
  const [user] = await db
    .insert(users)
    .values({
      name: "Calendar owner",
      email: `${crypto.randomUUID()}@example.com`,
    })
    .returning({ id: users.id });
  const scope = {
    userId: user!.id,
    ...(await startingOrganization(user!.id)),
  };
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        name: "Calendar",
        provider: "google_calendar",
        connectionStatus: "connected",
        connectionSettings: settings,
        grantedScopes: [
          "https://www.googleapis.com/auth/calendar.events.freebusy",
          "https://www.googleapis.com/auth/calendar.events",
        ],
        method: "GET",
        url: "https://www.googleapis.com",
        createdBy: scope.userId,
      })
      .returning(),
  );
  await replaceOAuthCredential(scope, connection!.id, "google_calendar", {
    accessToken: "access-secret",
    refreshToken: "refresh-secret",
    expiresAt: "2026-12-01T01:00:00.000Z",
    scopes: connection!.grantedScopes,
  });
  return { scope, connection: connection! };
}

function request(
  setup: Awaited<ReturnType<typeof setupConnection>>,
  fetchBoundary: typeof fetch,
) {
  return {
    scope: setup.scope,
    integrationId: setup.connection.id,
    fetch: fetchBoundary,
    now: NOW,
  };
}

/** request() whose freeBusy re-check always answers "nothing busy", so create/reschedule reach their write. */
function booking(
  setup: Awaited<ReturnType<typeof setupConnection>>,
  fetchBoundary: typeof fetch,
) {
  return request(setup, async (url, init) =>
    String(url) === GOOGLE_CALENDAR_ENDPOINTS.freeBusy
      ? Response.json({ calendars: { primary: { busy: [] } } })
      : fetchBoundary(url, init),
  );
}

describe("Google Calendar action adapter", () => {
  test("uses the current official free/busy and event endpoints and normalizes open alternatives", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        kind: "calendar#freeBusy",
        timeMin: START,
        timeMax: END,
        calendars: {
          primary: {
            busy: [
              {
                start: "2026-12-03T10:15:00+05:30",
                end: "2026-12-03T10:30:00+05:30",
              },
            ],
          },
        },
      }),
    );

    const result = await executeGoogleCalendarAction({
      ...request(setup, fetchBoundary),
      actionId: "check_availability",
      input: {
        calendarId: "primary",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
    });

    expect(GOOGLE_CALENDAR_ENDPOINTS).toEqual({
      freeBusy: "https://www.googleapis.com/calendar/v3/freeBusy",
      events: "https://www.googleapis.com/calendar/v3/calendars",
      token: "https://oauth2.googleapis.com/token",
    });
    expect(result).toEqual({
      ok: true,
      outcome: "completed",
      actionId: "check_availability",
      result: {
        kind: "availability",
        available: false,
        timeZone: "Asia/Kolkata",
        slots: [
          { startAt: LOCAL_START, endAt: "2026-12-03T10:15:00" },
          { startAt: "2026-12-03T10:30:00", endAt: LOCAL_END },
        ],
        reason: "busy",
        alternatives: [
          {
            startAt: "2026-12-03T09:30:00",
            endAt: "2026-12-03T10:00:00",
            spoken: "Thursday 3 December, 9:30 am",
          },
          {
            startAt: "2026-12-03T10:30:00",
            endAt: "2026-12-03T11:00:00",
            spoken: "Thursday 3 December, 10:30 am",
          },
          {
            startAt: "2026-12-03T09:00:00",
            endAt: "2026-12-03T09:30:00",
            spoken: "Thursday 3 December, 9:00 am",
          },
        ],
      },
      reference: {
        provider: "google_calendar",
        resourceType: "freebusy",
        calendarId: "primary",
      },
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(2); // the check, then one search for alternatives
    const [url, init] = vi.mocked(fetchBoundary).mock.calls[0]!;
    expect(url).toBe(GOOGLE_CALENDAR_ENDPOINTS.freeBusy);
    expect(init).toMatchObject({
      method: "POST",
      cache: "no-store",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "Bearer access-secret",
        "content-type": "application/json",
      },
    });
    expect(JSON.parse(String(init!.body))).toEqual({
      timeMin: "2026-12-03T04:30:00.000Z",
      timeMax: "2026-12-03T05:30:00.000Z",
      timeZone: "Asia/Kolkata",
      items: [{ id: "primary" }],
    });
  });

  test.each([
    ["missing calendar configuration", {}, "configuration_error"],
    [
      "a caller-selected different calendar",
      { calendarId: "work@example.com" },
      "invalid_input",
    ],
    ["an invalid IANA zone", { calendarId: "primary" }, "invalid_input"],
    ["a range longer than 31 days", { calendarId: "primary" }, "invalid_input"],
  ])("rejects %s before network I/O", async (name, settings, code) => {
    const setup = await setupConnection(settings);
    const fetchBoundary = vi.fn<typeof fetch>();
    const input = {
      calendarId: "primary",
      startAt: START,
      endAt:
        name === "a range longer than 31 days"
          ? "2027-01-04T11:00:00+05:30"
          : END,
      timeZone:
        name === "an invalid IANA zone" ? "Mars/Olympus" : "Asia/Kolkata",
    };

    const result = await executeGoogleCalendarAction({
      ...request(setup, fetchBoundary),
      actionId: "check_availability",
      input,
    });

    expect(result).toMatchObject({ ok: false, outcome: "failed" });
    expect(result.ok ? undefined : result.error.code).toBe(code);
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("on a phone call with a hidden number, create_event refuses and calls nothing", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>();
    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      channel: "phone",
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: { idempotencyKey: "booking-123" },
    });
    expect(result).toMatchObject({
      ok: false,
      outcome: "failed",
      error: {
        code: "caller_unverified",
        message: expect.stringMatching(/hand/i),
      },
    });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("creates one confirmed event with a deterministic application event id", async () => {
    const setup = await setupConnection();
    const eventId = createHash("sha256").update("booking-123").digest("hex");
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: eventId,
        start: { dateTime: START, timeZone: "Asia/Kolkata" },
        end: { dateTime: END30, timeZone: "Asia/Kolkata" },
      }),
    );

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        description: "Discuss requirements",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: {
        idempotencyKey: "booking-123",
      },
    });

    expect(result).toEqual({
      ok: true,
      outcome: "completed",
      actionId: "create_event",
      result: {
        kind: "calendar_event",
        eventId,
        calendarId: "primary",
        timeZone: "Asia/Kolkata",
        startAt: LOCAL_START,
        endAt: LOCAL_END30,
      },
      reference: {
        provider: "google_calendar",
        resourceType: "event",
        resourceId: eventId,
        calendarId: "primary",
      },
    });
    const [url, init] = vi.mocked(fetchBoundary).mock.calls[0]!;
    expect(url.toString()).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all",
    );
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({
      id: eventId,
      summary: "Discovery call",
      description: "Discuss requirements",
      attendees: [{ email: "caller@example.com" }],
      start: { dateTime: LOCAL_START, timeZone: "Asia/Kolkata" },
      end: { dateTime: LOCAL_END30, timeZone: "Asia/Kolkata" },
    });
    expect(body.extendedProperties.private.idempotencyKey).toMatch(
      /^[a-f0-9]{64}$/,
    );
    expect(JSON.stringify(result)).not.toContain("access-secret");
  });

  test("reconciles a duplicate deterministic event id after an ambiguous retry", async () => {
    const setup = await setupConnection();
    const eventId = createHash("sha256").update("booking-retry").digest("hex");
    const fetchBoundary = vi.fn<typeof fetch>(
      async (_url, init?: RequestInit) => {
        if (init?.method === "POST")
          return Response.json(
            {
              error: {
                errors: [{ reason: "duplicate" }],
                code: 409,
                message: "The requested identifier already exists.",
              },
            },
            { status: 409 },
          );
        return Response.json({
          id: eventId,
          summary: "Discovery call",
          attendees: [{ email: "caller@example.com" }],
          start: { dateTime: START, timeZone: "Asia/Kolkata" },
          end: { dateTime: END30, timeZone: "Asia/Kolkata" },
          extendedProperties: {
            private: { idempotencyKey: eventId },
          },
        });
      },
    );

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: {
        idempotencyKey: "booking-retry",
      },
    });

    expect(result).toMatchObject({
      ok: true,
      outcome: "completed",
      result: { eventId },
      reference: { resourceId: eventId },
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(2);
    expect(fetchBoundary.mock.calls[0]![1]!.method).toBe("POST");
    expect(String(fetchBoundary.mock.calls[1]![0])).toBe(
      `https://www.googleapis.com/calendar/v3/calendars/primary/events/${eventId}`,
    );
    expect(fetchBoundary.mock.calls[1]![1]!.method).toBe("GET");
  });

  test("does not accept an unrelated event found at a duplicate id", async () => {
    const setup = await setupConnection();
    const eventId = createHash("sha256")
      .update("booking-collision")
      .digest("hex");
    const fetchBoundary = vi.fn<typeof fetch>(
      async (_url, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ error: { code: 409 } }, { status: 409 })
          : Response.json({
              id: eventId,
              summary: "Someone else's meeting",
              attendees: [{ email: "other@example.com" }],
              start: { dateTime: START },
              end: { dateTime: END30 },
              extendedProperties: {
                private: { idempotencyKey: "different-marker" },
              },
            }),
    );

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: {
        idempotencyKey: "booking-collision",
      },
    });

    expect(result).toMatchObject({
      ok: false,
      outcome: "failed",
      error: { code: "provider_error", retryable: false },
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(2);
  });

  test("requires an idempotency key before a create request", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>();

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: {},
    });

    expect(result).toMatchObject({
      ok: false,
      outcome: "failed",
      error: { code: "invalid_input" },
    });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("creates an event without an attendee and sends no invites", async () => {
    const setup = await setupConnection();
    const eventId = createHash("sha256").update("table-1").digest("hex");
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: eventId,
        start: { dateTime: START, timeZone: "Asia/Kolkata" },
        end: { dateTime: END30, timeZone: "Asia/Kolkata" },
      }),
    );

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Table for 4",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: { idempotencyKey: "table-1" },
    });

    expect(result).toMatchObject({
      ok: true,
      outcome: "completed",
      result: { eventId },
    });
    const [url, init] = vi.mocked(fetchBoundary).mock.calls[0]!;
    expect(url.toString()).toBe(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=none",
    );
    expect(JSON.parse(String(init!.body))).not.toHaveProperty("attendees");
  });

  test("reconciles a duplicate attendee-less event and rejects one with attendees", async () => {
    const setup = await setupConnection();
    const eventId = createHash("sha256").update("table-retry").digest("hex");
    const existing = (attendees?: { email: string }[]) =>
      vi.fn<typeof fetch>(async (_url, init?: RequestInit) =>
        init?.method === "POST"
          ? Response.json({ error: { code: 409 } }, { status: 409 })
          : Response.json({
              id: eventId,
              summary: "Table for 4",
              ...(attendees ? { attendees } : {}),
              start: { dateTime: START },
              end: { dateTime: END30 },
              extendedProperties: { private: { idempotencyKey: eventId } },
            }),
      );
    const run = (fetchBoundary: typeof fetch) =>
      executeGoogleCalendarAction({
        ...booking(setup, fetchBoundary),
        actionId: "create_event",
        input: {
          calendarId: "primary",
          summary: "Table for 4",
          startAt: START,
          endAt: END,
          timeZone: "Asia/Kolkata",
        },
        metadata: { idempotencyKey: "table-retry" },
      });

    await expect(run(existing())).resolves.toMatchObject({
      ok: true,
      result: { eventId },
    });
    await expect(
      run(existing([{ email: "other@example.com" }])),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
  });

  test("refreshes an expired token through the existing encrypted credential rotation", async () => {
    const setup = await setupConnection();
    await replaceOAuthCredential(
      setup.scope,
      setup.connection.id,
      "google_calendar",
      {
        accessToken: "expired-secret",
        refreshToken: "refresh-secret",
        expiresAt: "2026-11-30T23:59:00.000Z",
        scopes: setup.connection.grantedScopes,
      },
    );
    const fetchBoundary = vi.fn<typeof fetch>(async (url) => {
      if (url === GOOGLE_CALENDAR_ENDPOINTS.token) {
        return Response.json({
          access_token: "fresh-secret",
          expires_in: 3600,
          scope: setup.connection.grantedScopes.join(" "),
          token_type: "Bearer",
        });
      }
      return Response.json({ calendars: { primary: { busy: [] } } });
    });

    const result = await executeGoogleCalendarAction({
      ...request(setup, fetchBoundary),
      actionId: "check_availability",
      input: {
        calendarId: "primary",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
    });

    expect(result).toMatchObject({ ok: true, outcome: "completed" });
    expect(fetchBoundary).toHaveBeenCalledTimes(2);
    const refresh = vi.mocked(fetchBoundary).mock.calls[0]!;
    expect(String(refresh[0])).toBe(GOOGLE_CALENDAR_ENDPOINTS.token);
    expect(String(refresh[1]!.body)).toContain("grant_type=refresh_token");
    expect(String(refresh[1]!.body)).not.toContain("access-secret");
    const calendar = vi.mocked(fetchBoundary).mock.calls[1]!;
    expect(calendar[1]!.headers).toMatchObject({
      authorization: "Bearer fresh-secret",
    });
  });

  test("marks a create timeout ambiguous and never retries it", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async () => {
      throw new DOMException("timed out", "AbortError");
    });

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: { idempotencyKey: "booking-timeout" },
    });

    expect(result).toMatchObject({
      ok: false,
      outcome: "unknown",
      error: { code: "timeout", retryable: false },
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  test("keeps a stalled create response body ambiguous and never retries it", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(
      async () => new Response(new ReadableStream({ start() {} })),
    );

    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Discovery call",
        attendeeEmail: "caller@example.com",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: {
        idempotencyKey: "booking-stalled-body",
      },
      timeoutMs: 100,
    });

    expect(result).toMatchObject({
      ok: false,
      outcome: "unknown",
      error: { code: "timeout", retryable: false },
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  test("does not expose raw provider errors or OAuth tokens", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json(
        { error: { message: "access-secret leaked provider message" } },
        { status: 403 },
      ),
    );

    const result = await executeGoogleCalendarAction({
      ...request(setup, fetchBoundary),
      actionId: "check_availability",
      input: {
        calendarId: "primary",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "provider_error" },
    });
    expect(JSON.stringify(result)).not.toContain("access-secret");
    expect(JSON.stringify(result)).not.toContain("leaked provider");
  });

  test.each(["declared", "actual"])(
    "rejects a Calendar JSON response exceeding the %s byte bound",
    async (kind) => {
      const setup = await setupConnection();
      const body = JSON.stringify({
        calendars: { primary: { busy: [] } },
        ignored: "x".repeat(200_000),
      });
      const fetchBoundary = vi.fn<typeof fetch>(async () => {
        if (kind === "declared")
          return new Response(body, {
            headers: {
              "content-length": String(
                new TextEncoder().encode(body).byteLength,
              ),
            },
          });
        return new Response(
          new ReadableStream({
            start(controller) {
              const bytes = new TextEncoder().encode(body);
              controller.enqueue(bytes.subarray(0, 100_000));
              controller.enqueue(bytes.subarray(100_000));
              controller.close();
            },
          }),
        );
      });

      const result = await executeGoogleCalendarAction({
        ...request(setup, fetchBoundary),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt: START,
          endAt: END,
          timeZone: "Asia/Kolkata",
        },
      });

      expect(result).toMatchObject({
        ok: false,
        outcome: "failed",
        error: { code: "provider_error", retryable: false },
      });
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["declared", "actual"])(
    "rejects an OAuth refresh JSON response exceeding the %s byte bound",
    async (kind) => {
      const setup = await setupConnection();
      await replaceOAuthCredential(
        setup.scope,
        setup.connection.id,
        "google_calendar",
        {
          accessToken: "expired-secret",
          refreshToken: "refresh-secret",
          expiresAt: "2026-11-30T23:59:00.000Z",
          scopes: setup.connection.grantedScopes,
        },
      );
      const body = JSON.stringify({
        access_token: "fresh-secret",
        expires_in: 3600,
        token_type: "Bearer",
        ignored: "x".repeat(200_000),
      });
      const fetchBoundary = vi.fn<typeof fetch>(async (url) => {
        if (url !== GOOGLE_CALENDAR_ENDPOINTS.token)
          throw new Error("calendar request should not run");
        if (kind === "declared")
          return new Response(body, {
            headers: {
              "content-length": String(
                new TextEncoder().encode(body).byteLength,
              ),
            },
          });
        return new Response(
          new ReadableStream({
            start(controller) {
              const bytes = new TextEncoder().encode(body);
              controller.enqueue(bytes.subarray(0, 100_000));
              controller.enqueue(bytes.subarray(100_000));
              controller.close();
            },
          }),
        );
      });

      const result = await executeGoogleCalendarAction({
        ...request(setup, fetchBoundary),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt: START,
          endAt: END,
          timeZone: "Asia/Kolkata",
        },
      });

      expect(result).toMatchObject({
        ok: false,
        outcome: "failed",
        error: { code: "provider_error", retryable: false },
      });
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["provider", "oauth refresh"])(
    "times out while consuming a stalled %s response body",
    async (kind) => {
      const setup = await setupConnection();
      if (kind === "oauth refresh")
        await replaceOAuthCredential(
          setup.scope,
          setup.connection.id,
          "google_calendar",
          {
            accessToken: "expired-secret",
            refreshToken: "refresh-secret",
            expiresAt: "2026-11-30T23:59:00.000Z",
            scopes: setup.connection.grantedScopes,
          },
        );
      const fetchBoundary = vi.fn<typeof fetch>(
        async () => new Response(new ReadableStream({ start() {} })),
      );

      const result = await executeGoogleCalendarAction({
        ...request(setup, fetchBoundary),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt: START,
          endAt: END,
          timeZone: "Asia/Kolkata",
        },
        timeoutMs: 100,
      });

      expect(result).toMatchObject({
        ok: false,
        outcome: "failed",
        error: { code: "timeout", retryable: true },
      });
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
    },
  );

  test("rejects a disconnected or insufficient-scope connection without I/O", async () => {
    for (const update of [
      { connectionStatus: "needs_reconnect" as const },
      {
        grantedScopes: [
          "https://www.googleapis.com/auth/calendar.events.freebusy",
        ],
      },
    ]) {
      const setup = await setupConnection();
      await withOrg(setup.scope.organizationId, (tx) =>
        tx
          .update(integrations)
          .set(update)
          .where(eq(integrations.id, setup.connection.id)),
      );
      const fetchBoundary = vi.fn<typeof fetch>();

      const result = await executeGoogleCalendarAction({
        ...booking(setup, fetchBoundary),
        actionId: "create_event",
        input: {
          calendarId: "primary",
          summary: "Discovery call",
          attendeeEmail: "caller@example.com",
          startAt: START,
          endAt: END,
          timeZone: "Asia/Kolkata",
        },
        metadata: { idempotencyKey: "booking" },
      });

      expect(result.ok).toBe(false);
      expect(fetchBoundary).not.toHaveBeenCalled();
    }
  });
});

describe("Google Calendar caller-bound appointment actions", () => {
  const MINE = "a".repeat(64);
  const OTHER = "b".repeat(64);
  const EVENT_ID = "evt1".padEnd(32, "0");
  const when = {
    start: { dateTime: START, timeZone: "Asia/Kolkata" },
    end: { dateTime: END30, timeZone: "Asia/Kolkata" },
  };
  const stored = (caller: string | undefined, extra = {}) => ({
    id: EVENT_ID,
    etag: '"etag-1"',
    summary: "Checkup",
    ...when,
    extendedProperties: { private: caller ? { vaCaller: caller } : {} },
    ...extra,
  });
  const target = { calendarId: "primary", eventId: EVENT_ID };
  const move = {
    ...target,
    startAt: "2026-12-04T10:00:00+05:30",
    endAt: "2026-12-04T11:00:00+05:30",
    timeZone: "Asia/Kolkata",
  };
  const range = {
    calendarId: "primary",
    startAt: START,
    endAt: "2026-12-10T10:00:00+05:30",
    timeZone: "Asia/Kolkata",
  };

  test("a booking stores a keyed caller hash, never a phone number", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) =>
      Response.json({
        ...JSON.parse(String(init!.body)),
        start: { dateTime: START },
        end: { dateTime: END30 },
      }),
    );
    await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      callerKey: MINE,
      actionId: "create_event",
      input: {
        calendarId: "primary",
        summary: "Checkup",
        startAt: START,
        endAt: END,
        timeZone: "Asia/Kolkata",
      },
      metadata: { idempotencyKey: "book-1" },
    });
    const body = JSON.parse(String(fetchBoundary.mock.calls[0]![1]!.body));
    expect(body.extendedProperties.private.vaCaller).toBe(MINE);
    expect(JSON.stringify(body)).not.toMatch(/\+\d{8}/);
  });

  test("lists only this caller's events, filtering server-side and again locally", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        items: [
          stored(MINE),
          { ...stored(OTHER), id: "other-event" },
          { ...stored(MINE), id: "gone", status: "cancelled" },
        ],
      }),
    );
    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      callerKey: MINE,
      actionId: "list_events",
      input: range,
    });
    const url = new URL(String(fetchBoundary.mock.calls[0]![0]));
    expect(url.searchParams.get("privateExtendedProperty")).toBe(
      `vaCaller=${MINE}`,
    );
    expect(result).toMatchObject({
      ok: true,
      result: { kind: "calendar_events", events: [{ eventId: EVENT_ID }] },
    });
    expect(JSON.stringify(result)).not.toContain("other-event");
  });

  test.each([
    ["list_events", range],
    ["reschedule_event", move],
    ["cancel_event", target],
  ] as const)(
    "%s refuses without a trusted caller and calls nothing",
    async (actionId, input) => {
      const setup = await setupConnection();
      const fetchBoundary = vi.fn<typeof fetch>();
      const result = await executeGoogleCalendarAction({
        ...booking(setup, fetchBoundary),
        actionId,
        input,
      });
      expect(result).toMatchObject({
        ok: false,
        outcome: "failed",
        error: { code: "caller_unverified" },
      });
      expect(fetchBoundary).not.toHaveBeenCalled();
    },
  );

  test.each(["reschedule_event", "cancel_event"] as const)(
    "%s refuses another caller's event (and one with no binding) without writing",
    async (actionId) => {
      for (const owner of [OTHER, undefined]) {
        const setup = await setupConnection();
        const fetchBoundary = vi.fn<typeof fetch>(async () =>
          Response.json(stored(owner)),
        );
        const result = await executeGoogleCalendarAction({
          ...booking(setup, fetchBoundary),
          callerKey: MINE,
          actionId,
          input: actionId === "cancel_event" ? target : move,
        });
        expect(result).toMatchObject({
          ok: false,
          outcome: "failed",
          error: { code: "not_found" },
        });
        expect(fetchBoundary).toHaveBeenCalledTimes(1); // the read only
        expect(fetchBoundary.mock.calls[0]![1]!.method).toBe("GET");
      }
    },
  );

  test("a phone number supplied by the model is rejected, not used", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>();
    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      callerKey: MINE,
      actionId: "cancel_event",
      input: { ...target, callerPhone: "+919876543210" },
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("reschedules the caller's own event with one guarded patch", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) =>
      init?.method === "PATCH"
        ? Response.json({
            ...stored(MINE),
            start: { dateTime: move.startAt },
            end: { dateTime: move.endAt },
          })
        : Response.json(stored(MINE, { attendees: [{ email: "a@b.co" }] })),
    );
    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      callerKey: MINE,
      actionId: "reschedule_event",
      input: move,
    });
    const [url, init] = fetchBoundary.mock.calls[1]!;
    expect(init!.method).toBe("PATCH");
    expect(new URL(String(url)).searchParams.get("sendUpdates")).toBe("all");
    expect((init!.headers as Record<string, string>)["if-match"]).toBe(
      '"etag-1"',
    );
    expect(result).toMatchObject({
      ok: true,
      result: {
        kind: "calendar_event",
        eventId: EVENT_ID,
        startAt: "2026-12-04T10:00:00",
      },
    });
  });

  test("cancels the caller's own event with a single delete", async () => {
    const setup = await setupConnection();
    const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) =>
      init?.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json(stored(MINE)),
    );
    const result = await executeGoogleCalendarAction({
      ...booking(setup, fetchBoundary),
      callerKey: MINE,
      actionId: "cancel_event",
      input: target,
    });
    expect(fetchBoundary.mock.calls[1]![1]!.method).toBe("DELETE");
    expect(result).toMatchObject({
      ok: true,
      result: { kind: "calendar_event_cancelled", eventId: EVENT_ID },
    });
  });

  test.each(["reschedule_event", "cancel_event"] as const)(
    "%s timing out on the write is an unknown outcome and is never retried",
    async (actionId) => {
      const setup = await setupConnection();
      const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) => {
        if (init?.method === "GET") return Response.json(stored(MINE));
        throw new DOMException("timed out", "AbortError");
      });
      const result = await executeGoogleCalendarAction({
        ...booking(setup, fetchBoundary),
        callerKey: MINE,
        actionId,
        input: actionId === "cancel_event" ? target : move,
      });
      expect(result).toMatchObject({
        ok: false,
        outcome: "unknown",
        error: { code: "timeout", retryable: false },
      });
      expect(fetchBoundary).toHaveBeenCalledTimes(2); // one read, one write
    },
  );
  test("a missing event is not found, but a 404 elsewhere keeps its own mapping", async () => {
    const setup = await setupConnection();
    const gone = vi.fn<typeof fetch>(
      async () => new Response("{}", { status: 404 }),
    );
    expect(
      await executeGoogleCalendarAction({
        ...booking(setup, gone),
        callerKey: MINE,
        actionId: "cancel_event",
        input: target,
      }),
    ).toMatchObject({ error: { code: "not_found" } });
    expect(
      await executeGoogleCalendarAction({
        ...booking(setup, gone),
        callerKey: MINE,
        actionId: "list_events",
        input: range,
      }),
    ).toMatchObject({ error: { code: "provider_error" } });
  });
});

describe("Google Calendar local-time contract", () => {
  const eventReply = (init?: RequestInit) => {
    const sent = JSON.parse(String(init!.body));
    const stored = (t: { dateTime: string }) => ({
      dateTime: `${t.dateTime}+05:30`,
    });
    return Response.json({
      id: sent.id,
      start: stored(sent.start),
      end: stored(sent.end),
    });
  };
  const create = (
    setup: Awaited<ReturnType<typeof setupConnection>>,
    f: typeof fetch,
    input: object,
  ) =>
    executeGoogleCalendarAction({
      ...booking(setup, f),
      actionId: "create_event",
      metadata: { idempotencyKey: "live-1" },
      input: {
        calendarId: "primary",
        summary: "Call",
        timeZone: "Asia/Kolkata",
        ...input,
      },
    });

  const allDay = {
    calendarId: "primary",
    bookingRules: JSON.stringify({
      ...DEFAULT_BOOKING_RULES,
      hours: Array.from({ length: 7 }, () => ({
        open: "00:00",
        close: "23:59",
      })),
    }),
  };

  test("the live case: 21:30 sent with Z books 21:30 India time and reads back local time", async () => {
    const setup = await setupConnection(allDay);
    const f = vi.fn<typeof fetch>(async (_u, init) => eventReply(init));
    const result = await create(setup, f, {
      startAt: "2026-12-03T21:30:00Z",
      endAt: "2026-12-03T22:00:00Z",
    });
    const body = JSON.parse(String(f.mock.calls[0]![1]!.body));
    expect(body.start).toEqual({
      dateTime: "2026-12-03T21:30:00",
      timeZone: "Asia/Kolkata",
    });
    expect(body.end).toEqual({
      dateTime: "2026-12-03T22:00:00",
      timeZone: "Asia/Kolkata",
    });
    expect(result).toMatchObject({
      ok: true,
      result: {
        timeZone: "Asia/Kolkata",
        startAt: "2026-12-03T21:30:00",
        endAt: "2026-12-03T22:00:00",
      },
    });
  });

  test("offset-less input works and gives the same event id as the Z form", async () => {
    const setup = await setupConnection(allDay);
    const f = vi.fn<typeof fetch>(async (_u, init) => eventReply(init));
    const a = await create(setup, f, {
      startAt: "2026-12-03T21:30",
      endAt: "2026-12-03T22:00",
    });
    const b = await create(setup, f, {
      startAt: "2026-12-03T21:30:00+05:30",
      endAt: "2026-12-03T22:00:00Z",
    });
    expect(a).toMatchObject({
      ok: true,
      result: { startAt: "2026-12-03T21:30:00" },
    });
    expect(b).toMatchObject({ ok: true });
    const ids = f.mock.calls.map((c) => JSON.parse(String(c[1]!.body)).id);
    expect(ids[0]).toBe(ids[1]);
  });

  test("freeBusy converts local New York time to the right instant across a DST change", async () => {
    const setup = await setupConnection({
      calendarId: "primary",
      bookingRules: JSON.stringify({
        ...DEFAULT_BOOKING_RULES,
        maxDaysAhead: 365,
      }),
    });
    const f = vi.fn<typeof fetch>(async () =>
      Response.json({ calendars: { primary: { busy: [] } } }),
    );
    const run = (startAt: string, endAt: string) =>
      executeGoogleCalendarAction({
        ...request(setup, f),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt,
          endAt,
          timeZone: "America/New_York",
        },
      });
    // 2027-03-14: clocks jump 02:00 -> 03:00. Before: EST (UTC-5); after: EDT (UTC-4).
    const before = await run("2027-03-13T09:00:00Z", "2027-03-13T10:00:00Z");
    const after = await run("2027-03-15T09:00:00", "2027-03-15T10:00:00");
    const bodies = f.mock.calls.map((c) => JSON.parse(String(c[1]!.body)));
    expect(bodies[0]).toMatchObject({
      timeMin: "2027-03-13T14:00:00.000Z",
      timeMax: "2027-03-13T15:00:00.000Z",
    });
    expect(bodies[1]).toMatchObject({
      timeMin: "2027-03-15T13:00:00.000Z",
      timeMax: "2027-03-15T14:00:00.000Z",
    });
    expect(after).toMatchObject({
      ok: true,
      result: {
        timeZone: "America/New_York",
        slots: [
          { startAt: "2027-03-15T09:00:00", endAt: "2027-03-15T10:00:00" },
        ],
      },
    });
    expect(before.ok).toBe(true);
  });

  test("an invalid time zone is refused before any provider I/O", async () => {
    const setup = await setupConnection();
    const f = vi.fn<typeof fetch>();
    const result = await create(setup, f, {
      startAt: "2026-12-03T21:30:00",
      endAt: "2026-12-03T22:00:00",
      timeZone: "Mars/Olympus",
    });
    expect(result).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("Google Calendar booking rules", () => {
  const withRules = (rules: Partial<typeof DEFAULT_BOOKING_RULES>) => ({
    calendarId: "primary",
    bookingRules: JSON.stringify({ ...DEFAULT_BOOKING_RULES, ...rules }),
  });
  type Busy = { start: string; end: string }[];
  const calendarFetch = (busy: Busy = []) =>
    vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) === GOOGLE_CALENDAR_ENDPOINTS.freeBusy)
        return Response.json({ calendars: { primary: { busy } } });
      const sent = JSON.parse(String(init!.body ?? "{}"));
      return Response.json({
        ...sent,
        start: { dateTime: `${sent.start?.dateTime}+05:30` },
        end: { dateTime: `${sent.end?.dateTime}+05:30` },
      });
    });
  const writes = (f: ReturnType<typeof calendarFetch>) =>
    f.mock.calls.filter(
      ([url]) => String(url) !== GOOGLE_CALENDAR_ENDPOINTS.freeBusy,
    );
  const find = async (
    settings: { calendarId: string },
    input: object,
    busy: Busy = [],
    timeZone = "Asia/Kolkata",
  ) => {
    const setup = await setupConnection(settings);
    const f = calendarFetch(busy);
    const result = await executeGoogleCalendarAction({
      ...request(setup, f),
      actionId: "find_free_slots",
      input: { calendarId: "primary", timeZone, ...input },
    });
    return { result, f };
  };
  const slotStarts = (result: unknown) =>
    (result as { result: { slots: { startAt: string }[] } }).result.slots.map(
      (slot) => slot.startAt,
    );

  test("defaults: Mon-Sat 9-6 on a 30 minute grid, three slots, one freeBusy over 7 days, spoken in local time", async () => {
    const { result, f } = await find(
      { calendarId: "primary" },
      { date: "2026-12-03" },
    );
    expect(result).toMatchObject({
      ok: true,
      result: {
        kind: "free_slots",
        slots: [
          {
            startAt: "2026-12-03T09:00:00",
            endAt: "2026-12-03T09:30:00",
            spoken: "Thursday 3 December, 9:00 am",
          },
          { startAt: "2026-12-03T09:30:00" },
          { startAt: "2026-12-03T10:00:00" },
        ],
      },
    });
    expect(f).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toMatchObject({
      timeMin: "2026-12-02T18:30:00.000Z",
      timeMax: "2026-12-09T18:30:00.000Z",
    });
  });

  test("a closed day is skipped, and the limit is honoured", async () => {
    const { result } = await find(
      { calendarId: "primary" },
      { date: "2026-12-06", limit: 5 }, // a Sunday
    );
    expect(slotStarts(result)).toEqual([
      "2026-12-07T09:00:00",
      "2026-12-07T09:30:00",
      "2026-12-07T10:00:00",
      "2026-12-07T10:30:00",
      "2026-12-07T11:00:00",
    ]);
  });

  test("slots stay whole inside open hours, clear of busy time plus the buffer, and honour partOfDay and after", async () => {
    const rules = withRules({
      slotMinutes: 60,
      bufferMinutes: 30,
      hours: DEFAULT_BOOKING_RULES.hours.map(
        (h) => h && { open: "09:00", close: "13:00" },
      ),
    });
    const busy = [
      { start: "2026-12-03T10:00:00+05:30", end: "2026-12-03T11:00:00+05:30" },
    ];
    const starts = async (input: object) =>
      slotStarts(
        (await find(rules, { date: "2026-12-03", ...input }, busy)).result,
      );
    // 9, 10 and 11 o'clock are all within 30 minutes of the meeting; 12:00 is the only slot left that day.
    expect(await starts({ limit: 2 })).toEqual([
      "2026-12-03T12:00:00",
      "2026-12-04T09:00:00",
    ]);
    expect(await starts({ partOfDay: "afternoon", limit: 2 })).toEqual([
      "2026-12-03T12:00:00",
      "2026-12-04T12:00:00",
    ]);
    expect(await starts({ after: "09:30", limit: 2 })).toEqual([
      "2026-12-03T12:00:00",
      "2026-12-04T10:00:00",
    ]);
    expect(await starts({ partOfDay: "evening" })).toEqual([]);
  });

  test("minimum notice and the booking horizon are applied, and an empty answer says how far it looked", async () => {
    // now is Tue 1 Dec 05:30 India time; 55 hours of notice means nothing before 12:30 on Thursday.
    const soon = await find(withRules({ minNoticeMinutes: 3300 }), {
      date: "2026-12-03",
      limit: 1,
    });
    expect(soon.result).toMatchObject({
      result: { slots: [{ spoken: "Thursday 3 December, 12:30 pm" }] },
    });
    const far = await find(withRules({ maxDaysAhead: 2 }), {
      date: "2026-12-03",
    });
    expect(far.result).toMatchObject({
      ok: true,
      result: {
        slots: [],
        note: expect.stringContaining(
          "between Thursday 3 December and Saturday 5 December",
        ),
      },
    });
    expect(far.f).not.toHaveBeenCalled(); // nothing to look for, so no calendar request
  });

  test("works in a zone that is not +05:30 (New York, EST)", async () => {
    const { result, f } = await find(
      { calendarId: "primary" },
      { date: "2026-12-03", limit: 1 },
      [],
      "America/New_York",
    );
    expect(result).toMatchObject({
      result: {
        slots: [
          {
            startAt: "2026-12-03T09:00:00",
            endAt: "2026-12-03T09:30:00",
            spoken: "Thursday 3 December, 9:00 am",
          },
        ],
      },
    });
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body)).timeMin).toBe(
      "2026-12-03T05:00:00.000Z",
    );
  });

  test("check_availability explains a time that cannot be booked and offers the nearest slots", async () => {
    const setup = await setupConnection();
    const check = async (startAt: string, endAt: string, busy: Busy = []) =>
      executeGoogleCalendarAction({
        ...request(setup, calendarFetch(busy)),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt,
          endAt,
          timeZone: "Asia/Kolkata",
        },
      });
    const free = await check("2026-12-03T10:00:00", "2026-12-03T10:30:00");
    expect(free).toMatchObject({ result: { available: true } });
    expect((free as { result: object }).result).not.toHaveProperty("reason");

    expect(
      await check("2026-12-03T20:00:00", "2026-12-03T20:30:00"),
    ).toMatchObject({
      result: {
        available: false,
        reason: "outside_hours",
        alternatives: [
          { spoken: "Thursday 3 December, 5:30 pm" },
          { spoken: "Thursday 3 December, 5:00 pm" },
          { spoken: "Thursday 3 December, 4:30 pm" },
        ],
      },
    });
    expect(
      await check("2026-12-06T10:00:00", "2026-12-06T10:30:00"),
    ).toMatchObject({
      result: {
        reason: "outside_hours",
        alternatives: [
          { spoken: "Monday 7 December, 9:00 am" },
          { spoken: "Monday 7 December, 9:30 am" },
          { spoken: "Monday 7 December, 10:00 am" },
        ],
      },
    });
    expect(
      await check("2026-12-01T06:00:00", "2026-12-01T06:30:00"),
    ).toMatchObject({ result: { reason: "too_soon" } });
    expect(
      await check("2027-03-03T10:00:00", "2027-03-03T10:30:00"),
    ).toMatchObject({
      // Nothing near a date that far out: the soonest open times are offered instead.
      result: {
        reason: "too_far",
        alternatives: [
          { spoken: "Tuesday 1 December, 9:00 am" },
          { spoken: "Tuesday 1 December, 9:30 am" },
          { spoken: "Tuesday 1 December, 10:00 am" },
        ],
      },
    });
  });

  const book = async (
    settings: { calendarId: string },
    input: object,
    busy: Busy = [],
    action: "create_event" | "reschedule_event" = "create_event",
    fetchOverride?: ReturnType<typeof calendarFetch>,
  ) => {
    const setup = await setupConnection(settings);
    const f = fetchOverride ?? calendarFetch(busy);
    const result = await executeGoogleCalendarAction({
      ...request(setup, f),
      callerKey: "a".repeat(64),
      actionId: action,
      metadata: { idempotencyKey: "rules-1" },
      input: {
        calendarId: "primary",
        ...(action === "create_event" ? { summary: "Visit" } : {}),
        timeZone: "Asia/Kolkata",
        ...input,
      },
    });
    return { result, f };
  };

  test("create_event: the length is always slotMinutes, whatever endAt the model sends", async () => {
    const { result, f } = await book(withRules({ slotMinutes: 45 }), {
      startAt: "2026-12-03T10:00:00",
      endAt: "2026-12-03T13:00:00",
    });
    expect(result).toMatchObject({
      ok: true,
      result: { endAt: "2026-12-03T10:45:00" },
    });
    expect(JSON.parse(String(writes(f)[0]![1]!.body)).end.dateTime).toBe(
      "2026-12-03T10:45:00",
    );
  });

  test.each([
    ["outside open hours", "2026-12-06T10:00:00", /outside/],
    ["inside the minimum notice", "2026-12-01T06:00:00", /too soon/],
    ["beyond maxDaysAhead", "2027-03-03T10:00:00", /too far/],
  ])(
    "create_event refuses a start %s without inserting",
    async (_name, startAt, why) => {
      const { result, f } = await book({ calendarId: "primary" }, { startAt });
      expect(result).toMatchObject({
        ok: false,
        outcome: "failed",
        error: {
          code: "slot_unavailable",
          message: expect.stringMatching(why),
        },
      });
      expect(writes(f)).toEqual([]);
    },
  );

  test("create_event re-checks freeBusy for the slot plus buffer, refuses a taken slot with no insert, and the message lists alternatives", async () => {
    const busy = [
      { start: "2026-12-03T10:00:00+05:30", end: "2026-12-03T10:30:00+05:30" },
    ];
    // 10:30 is free on its own, but a 15 minute buffer after the 10:00-10:30 meeting takes it.
    const { result, f } = await book(
      withRules({ bufferMinutes: 15 }),
      { startAt: "2026-12-03T10:30:00" },
      busy,
    );
    expect(writes(f)).toEqual([]);
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toMatchObject({
      timeMin: "2026-12-03T04:45:00.000Z", // 10:30 India minus the buffer
      timeMax: "2026-12-03T05:45:00.000Z", // 11:00 plus the buffer, India time 11:15
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "slot_unavailable",
        message: expect.stringContaining("already taken"),
      },
    });
    const message = (result as { error: { message: string } }).error.message;
    expect(message).toContain(
      "Thursday 3 December, 11:00 am (startAt 2026-12-03T11:00:00)",
    );
    expect(message).not.toContain("10:30 am (startAt"); // the refused slot is never offered
  });

  test("reschedule_event applies the same rules and ignores the event being moved", async () => {
    const EVENT = "evt1".padEnd(32, "0");
    const stored = {
      id: EVENT,
      etag: '"e"',
      start: { dateTime: "2026-12-03T10:00:00+05:30" },
      end: { dateTime: "2026-12-03T10:30:00+05:30" },
      extendedProperties: { private: { vaCaller: "a".repeat(64) } },
    };
    const route = (busy: Busy) =>
      vi.fn<typeof fetch>(async (url, init) =>
        String(url) === GOOGLE_CALENDAR_ENDPOINTS.freeBusy
          ? Response.json({ calendars: { primary: { busy } } })
          : init?.method === "PATCH"
            ? Response.json({
                ...stored,
                start: { dateTime: "2026-12-03T10:15:00+05:30" },
                end: { dateTime: "2026-12-03T10:45:00+05:30" },
              })
            : Response.json(stored),
      );
    const patch = (f: ReturnType<typeof route>) =>
      f.mock.calls.find(([, init]) => init?.method === "PATCH");
    // Moving 15 minutes later overlaps only its own old time: allowed.
    const own = route([
      { start: stored.start.dateTime, end: stored.end.dateTime },
    ]);
    const moved = await book(
      { calendarId: "primary" },
      {
        eventId: EVENT,
        startAt: "2026-12-03T10:15:00",
        endAt: "2026-12-03T12:00:00",
      },
      [],
      "reschedule_event",
      own,
    );
    expect(moved.result).toMatchObject({
      ok: true,
      result: { endAt: "2026-12-03T10:45:00" },
    });
    expect(JSON.parse(String(patch(own)![1]!.body)).end.dateTime).toBe(
      "2026-12-03T10:45:00",
    );
    // Another meeting in the new slot: refused, no PATCH.
    const clash = route([
      { start: "2026-12-03T11:00:00+05:30", end: "2026-12-03T11:30:00+05:30" },
    ]);
    const refused = await book(
      { calendarId: "primary" },
      { eventId: EVENT, startAt: "2026-12-03T11:00:00" },
      [],
      "reschedule_event",
      clash,
    );
    expect(refused.result).toMatchObject({
      ok: false,
      error: { code: "slot_unavailable" },
    });
    expect(patch(clash)).toBeUndefined();
    // The hours rules apply too.
    const sunday = route([]);
    const closed = await book(
      { calendarId: "primary" },
      { eventId: EVENT, startAt: "2026-12-06T10:00:00" },
      [],
      "reschedule_event",
      sunday,
    );
    expect(closed.result).toMatchObject({
      ok: false,
      error: { code: "slot_unavailable" },
    });
    expect(patch(sunday)).toBeUndefined();
  });

  test("booking rules: defaults when absent or unreadable, strict validation otherwise", () => {
    expect(bookingRulesOf({})).toEqual(DEFAULT_BOOKING_RULES);
    expect(bookingRulesOf({ bookingRules: "not json" })).toEqual(
      DEFAULT_BOOKING_RULES,
    );
    expect(
      bookingRulesOf({
        bookingRules: JSON.stringify({
          ...DEFAULT_BOOKING_RULES,
          slotMinutes: 1,
        }),
      }),
    ).toEqual(DEFAULT_BOOKING_RULES);
    const bad = [
      { slotMinutes: 4 },
      { bufferMinutes: -1 },
      { maxDaysAhead: 0 },
      { minNoticeMinutes: 99999 },
      { hours: [] },
      {
        hours: DEFAULT_BOOKING_RULES.hours.map(() => ({
          open: "18:00",
          close: "09:00",
        })),
      },
      {
        hours: DEFAULT_BOOKING_RULES.hours.map(() => ({
          open: "9am",
          close: "6pm",
        })),
      },
    ];
    for (const change of bad)
      expect(
        BookingRules.safeParse({ ...DEFAULT_BOOKING_RULES, ...change }).success,
      ).toBe(false);
    expect(BookingRules.safeParse(DEFAULT_BOOKING_RULES).success).toBe(true);
  });

  test("seconds are dropped before the rules and the booking: 17:45:59 cannot run past closing", async () => {
    const ok = await book(
      { calendarId: "primary" },
      { startAt: "2026-12-03T17:30:59" },
    );
    expect(ok.result).toMatchObject({
      ok: true,
      result: { startAt: "2026-12-03T17:30:00", endAt: "2026-12-03T18:00:00" },
    });
    expect(JSON.parse(String(writes(ok.f)[0]![1]!.body)).start.dateTime).toBe(
      "2026-12-03T17:30:00",
    );
    const late = await book(
      { calendarId: "primary" },
      { startAt: "2026-12-03T17:45:59" },
    );
    expect(late.result).toMatchObject({
      ok: false,
      error: {
        code: "slot_unavailable",
        message: expect.stringMatching(/outside/),
      },
    });
    expect(writes(late.f)).toEqual([]);
  });

  test("check_availability applies the hours to the whole window, not just its start", async () => {
    const setup = await setupConnection();
    const check = (startAt: string, endAt: string) =>
      executeGoogleCalendarAction({
        ...request(setup, calendarFetch()),
        actionId: "check_availability",
        input: {
          calendarId: "primary",
          startAt,
          endAt,
          timeZone: "Asia/Kolkata",
        },
      });
    // Past the 18:00 closing, onto a closed Sunday, and across midnight.
    for (const [from, to] of [
      ["2026-12-03T17:00:00", "2026-12-03T19:00:00"],
      ["2026-12-05T17:00:00", "2026-12-06T10:00:00"],
      ["2026-12-06T09:00:00", "2026-12-06T10:00:00"],
    ] as const)
      expect(await check(from, to)).toMatchObject({
        result: {
          available: false,
          reason: "outside_hours",
          alternatives: expect.arrayContaining([
            expect.objectContaining({ spoken: expect.any(String) }),
          ]),
        },
      });
    expect(
      await check("2026-12-03T10:00:00", "2026-12-03T12:00:00"),
    ).toMatchObject({ result: { available: true } });
  });
});
