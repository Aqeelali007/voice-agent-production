import { describe, expect, test } from "vitest";

import {
  getIntegrationAction,
  getIntegrationProvider,
  integrationCatalog,
} from "@/server/integrations/catalog";

const releaseOne = {
  custom_api: ["execute"],
  google_calendar: [
    "check_availability",
    "find_free_slots",
    "create_event",
    "list_events",
    "reschedule_event",
    "cancel_event",
  ],
  google_sheets: ["append_lead", "update_lead"],
  zoho_crm: ["create_lead", "update_lead"],
  whatsapp: ["send_template"],
};

describe("trusted integration catalog", () => {
  test("contains exactly the approved Release 1 providers and actions", () => {
    expect(
      Object.fromEntries(
        integrationCatalog.map((provider) => [
          provider.id,
          provider.actions.map((action) => action.id),
        ]),
      ),
    ).toEqual(releaseOne);
  });

  test("find_free_slots is an attachable low-risk read", () => {
    const action = getIntegrationAction("google_calendar", "find_free_slots");
    expect(action).toMatchObject({
      access: "read",
      risk: "low",
      confirmationPolicy: "none",
      idempotency: "safe_read",
      implementationState: "implemented",
      requiredScopes: getIntegrationAction(
        "google_calendar",
        "check_availability",
      ).requiredScopes,
    });
    const input = action.inputSchema.schema;
    expect(
      input.safeParse({ calendarId: "primary", timeZone: "Asia/Kolkata" })
        .success,
    ).toBe(true);
    expect(
      input.safeParse({
        calendarId: "primary",
        timeZone: "Asia/Kolkata",
        date: "2026-12-03",
        partOfDay: "morning",
        after: "14:30",
        limit: 5,
      }).success,
    ).toBe(true);
    for (const bad of [
      { date: "2026-02-30" },
      { after: "25:00" },
      { limit: 6 },
      { partOfDay: "night" },
    ])
      expect(
        input.safeParse({
          calendarId: "primary",
          timeZone: "Asia/Kolkata",
          ...bad,
        }).success,
      ).toBe(false);
  });

  test.each([
    ["google_calendar", "list_events", "read", "none", "safe_read"],
    [
      "google_calendar",
      "reschedule_event",
      "write",
      "caller_confirmation",
      "application_key",
    ],
    [
      "google_calendar",
      "cancel_event",
      "write",
      "caller_confirmation",
      "application_key",
    ],
    ["google_calendar", "check_availability", "read", "none", "safe_read"],
    ["google_calendar", "create_event", "write", "none", "application_key"],
    ["google_sheets", "append_lead", "write", "none", "application_key"],
    ["google_sheets", "update_lead", "write", "none", "application_key"],
    ["zoho_crm", "create_lead", "write", "none", "application_key"],
    ["zoho_crm", "update_lead", "write", "none", "application_key"],
  ] as const)(
    "%s.%s truthfully declares its execution policy",
    (providerId, actionId, access, confirmation, idempotency) => {
      const action = getIntegrationAction(providerId, actionId);

      expect(action).toMatchObject({
        access,
        confirmationPolicy: confirmation,
        idempotency,
        implementationState: "implemented",
      });
      expect(action.requiredScopes.length).toBeGreaterThan(0);
      expect(action.inputSchema.id).toBeTruthy();
      expect(action.inputSchema.schema).toBeDefined();
      expect(action.outputSchema.id).toBeTruthy();
      expect(action.outputSchema.schema).toBeDefined();
      expect(action.normalizedResult).toBeTruthy();
      expect(action.officialSource.url).toMatch(/^https:\/\//);
      expect(action.category).toBeTruthy();
    },
  );

  test("custom API preserves the existing implemented but method-dependent capability", () => {
    const custom = getIntegrationAction("custom_api", "execute");

    expect(custom).toMatchObject({
      access: "method_dependent",
      confirmationPolicy: "configured",
      idempotency: "method_dependent",
      implementationState: "implemented",
      requiredScopes: [],
    });
    expect(
      custom.outputSchema.schema.safeParse({
        ok: true,
        status: 200,
        ms: 42,
        body: { customerId: "customer-123" },
      }).success,
    ).toBe(true);
    expect(
      custom.outputSchema.schema.safeParse({
        ok: false,
        retryable: false,
        ms: 0,
        error: "The endpoint couldn't be reached.",
      }).success,
    ).toBe(true);
    expect(
      custom.outputSchema.schema.safeParse({
        kind: "custom_api",
        ok: true,
        summary: "Answered 200",
      }).success,
    ).toBe(false);
  });

  test("calendar schemas require real IANA time zones and increasing intervals", () => {
    const availability = getIntegrationAction(
      "google_calendar",
      "check_availability",
    );
    const event = getIntegrationAction("google_calendar", "create_event");
    const baseInput = {
      calendarId: "primary",
      startAt: "2026-12-03T10:00:00+05:30",
      endAt: "2026-12-03T10:30:00+05:30",
      timeZone: "Asia/Kolkata",
    };

    expect(
      availability.inputSchema.schema.safeParse({
        ...baseInput,
        timeZone: "Mars/Olympus",
      }).success,
    ).toBe(false);
    expect(
      event.inputSchema.schema.safeParse({
        ...baseInput,
        summary: "Call",
        timeZone: "IST",
      }).success,
    ).toBe(false);
    expect(
      availability.inputSchema.schema.safeParse({
        ...baseInput,
        endAt: baseInput.startAt,
      }).success,
    ).toBe(false);
    expect(
      event.inputSchema.schema.safeParse({
        ...baseInput,
        summary: "Call",
        endAt: "2026-12-03T09:59:00+05:30",
      }).success,
    ).toBe(false);
    expect(
      availability.outputSchema.schema.safeParse({
        kind: "availability",
        available: true,
        slots: [
          {
            startAt: baseInput.startAt,
            endAt: baseInput.startAt,
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      availability.outputSchema.schema.safeParse({
        kind: "availability",
        available: true,
        slots: [
          {
            startAt: baseInput.startAt,
            endAt: "2026-12-03T09:59:00+05:30",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      event.outputSchema.schema.safeParse({
        kind: "calendar_event",
        eventId: "event-123",
        calendarId: "primary",
        startAt: baseInput.startAt,
        endAt: baseInput.startAt,
      }).success,
    ).toBe(false);
  });

  test("schemas validate native inputs and produce strict normalized outputs", () => {
    const availability = getIntegrationAction(
      "google_calendar",
      "check_availability",
    );
    expect(
      availability.inputSchema.schema.safeParse({
        calendarId: "primary",
        startAt: "2026-12-03T10:00:00+05:30",
        endAt: "2026-12-03T10:30:00+05:30",
        timeZone: "Asia/Kolkata",
      }).success,
    ).toBe(true);
    expect(
      availability.inputSchema.schema.safeParse({
        calendarId: "primary",
        startAt: "not-a-date",
        endAt: "2026-12-03T10:30:00+05:30",
        timeZone: "Asia/Kolkata",
      }).success,
    ).toBe(false);

    const event = getIntegrationAction("google_calendar", "create_event");
    expect(
      event.outputSchema.schema.safeParse({
        kind: "calendar_event",
        eventId: "event-123",
        calendarId: "primary",
        timeZone: "Asia/Kolkata",
        startAt: "2026-12-03T10:00:00",
        endAt: "2026-12-03T10:30:00",
      }).success,
    ).toBe(true);
    expect(
      event.outputSchema.schema.safeParse({
        kind: "calendar_event",
        eventId: "event-123",
        calendarId: "primary",
        timeZone: "Asia/Kolkata",
        startAt: "2026-12-03T10:00:00",
        endAt: "2026-12-03T10:30:00",
        accessToken: "secret",
      }).success,
    ).toBe(false);
  });

  test("rejects unknown providers and fabricated or unsupported actions", () => {
    expect(() => getIntegrationProvider("sms")).toThrow(
      'Unknown integration provider "sms".',
    );
    expect(() => getIntegrationAction("custom_api", "post_call")).toThrow(
      'Unknown integration action "custom_api.post_call".',
    );
    expect(() => getIntegrationAction("zoho_crm", "human_approval")).toThrow(
      'Unknown integration action "zoho_crm.human_approval".',
    );
  });

  test("does not expose credential-bearing fields or unsupported capabilities", () => {
    const serialized = JSON.stringify(integrationCatalog);

    expect(serialized).not.toMatch(
      /clientSecret|accessToken|refreshToken|credential|apiKey/i,
    );
    expect(serialized).not.toMatch(
      /post_call|webhook|multi_account|human_approval|sms/i,
    );
  });
});
