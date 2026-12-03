import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  disconnectIntegration,
  integrationSetupComplete,
  saveConnectionSettings,
} from "./setup";

const tx = {
  rows: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  select: vi.fn(),
  update: vi.fn(),
};
const orgIds: string[] = [];

vi.mock("@/server/tenancy", () => ({
  withOrg: vi.fn((org: string, fn: (t: typeof tx) => unknown) => {
    orgIds.push(org);
    return fn(tx);
  }),
}));
vi.mock("@/server/agents/agents", () => ({ audit: vi.fn() }));

const owner = { organizationId: "org-a", userId: "u", role: "owner" } as const;
const member = { ...owner, role: "member" } as never;
const mapping = { lastName: "C", email: "B", phone: "A" };

beforeEach(() => {
  orgIds.length = 0;
  tx.updates = [];
  tx.rows = [];
  tx.select.mockImplementation(() => ({
    from: () => ({ where: async () => tx.rows }),
  }));
  tx.update.mockImplementation(() => ({
    set: (v: Record<string, unknown>) => {
      tx.updates.push(v);
      return {
        where: () => ({ returning: async () => tx.rows, then: undefined }),
      };
    },
  }));
});

describe("saveConnectionSettings", () => {
  test("rejects non-managers without touching the database", async () => {
    const r = await saveConnectionSettings(member, "id", { calendarId: "x" });
    expect(r.error).toMatch(/owners and admins/);
    expect(orgIds).toEqual([]);
  });

  test("rejects invalid calendar input", async () => {
    tx.rows = [{ provider: "google_calendar", settings: {} }];
    expect(
      (await saveConnectionSettings(owner, "id", { calendarId: " " })).error,
    ).toBeTruthy();
    expect(tx.updates).toEqual([]);
  });

  test("saves a calendar target inside the caller's organization", async () => {
    tx.rows = [{ provider: "google_calendar", settings: { keep: "me" } }];
    const r = await saveConnectionSettings(owner, "id", {
      calendarId: " primary ",
    });
    expect(r.saved).toBe(true);
    expect(orgIds).toEqual(["org-a"]);
    expect(tx.updates[0]?.connectionSettings).toEqual({
      keep: "me",
      calendarId: "primary",
    });
  });

  test("saves valid booking rules as text beside the calendar, and only for managers", async () => {
    const rules = {
      hours: [
        null,
        ...Array.from({ length: 6 }, () => ({ open: "10:00", close: "17:00" })),
      ],
      slotMinutes: 20,
      bufferMinutes: 5,
      minNoticeMinutes: 120,
      maxDaysAhead: 14,
    };
    tx.rows = [
      { provider: "google_calendar", settings: { calendarId: "primary" } },
    ];
    const denied = await saveConnectionSettings(member, "id", {
      calendarId: "primary",
      bookingRules: rules,
    });
    expect(denied.error).toMatch(/owners and admins/);
    expect(tx.updates).toEqual([]);
    expect(
      (
        await saveConnectionSettings(owner, "id", {
          calendarId: "primary",
          bookingRules: rules,
        })
      ).saved,
    ).toBe(true);
    expect(
      JSON.parse(
        String(
          (tx.updates[0]?.connectionSettings as Record<string, unknown>)
            .bookingRules,
        ),
      ),
    ).toEqual(rules);
  });

  test("rejects invalid booking rules and keeps saved rules when none are sent", async () => {
    tx.rows = [
      {
        provider: "google_calendar",
        settings: { calendarId: "primary", bookingRules: "saved" },
      },
    ];
    const bad = {
      hours: [],
      slotMinutes: 2,
      bufferMinutes: 0,
      minNoticeMinutes: 0,
      maxDaysAhead: 30,
    };
    expect(
      (
        await saveConnectionSettings(owner, "id", {
          calendarId: "primary",
          bookingRules: bad,
        })
      ).error,
    ).toMatch(/booking hours/);
    expect(tx.updates).toEqual([]);
    await saveConnectionSettings(owner, "id", { calendarId: "primary" });
    expect(
      (tx.updates[0]?.connectionSettings as Record<string, unknown>)
        .bookingRules,
    ).toBe("saved");
  });

  test("a row hidden by tenant isolation is not found", async () => {
    expect((await saveConnectionSettings(owner, "id", {})).error).toMatch(
      /doesn't exist/,
    );
  });

  test("rejects an unmappable sheet and saves a valid one", async () => {
    tx.rows = [{ provider: "google_sheets", settings: {} }];
    const base = { spreadsheetId: "abc_1", sheetName: "Leads", range: "" };
    expect(
      (await saveConnectionSettings(owner, "id", { ...base, mapping: {} }))
        .error,
    ).toBeTruthy();
    expect(
      (
        await saveConnectionSettings(owner, "id", {
          ...base,
          mapping: { email: "A", phone: "A" },
        })
      ).error,
    ).toBeTruthy();
    expect(
      (
        await saveConnectionSettings(owner, "id", {
          ...base,
          mapping: { firstName: "A", email: "B" },
        })
      ).error,
    ).toBe("Enter a column for Last name: every lead needs it.");
    expect(tx.updates).toEqual([]);
    expect(
      (await saveConnectionSettings(owner, "id", { ...base, mapping })).saved,
    ).toBe(true);
    expect(tx.updates[0]?.connectionSettings).toMatchObject({ range: "A:Z" });
  });
});

describe("disconnectIntegration", () => {
  test("is manager-only", async () => {
    expect((await disconnectIntegration(member, "id")).error).toBeTruthy();
    expect(orgIds).toEqual([]);
  });
  test("disconnects and revokes credentials", async () => {
    tx.rows = [{ provider: "zoho_crm" }];
    expect((await disconnectIntegration(owner, "id")).done).toBe(true);
    expect(
      tx.updates.map((u) => u.connectionStatus ?? u.credentialState),
    ).toEqual(["disconnected", "revoked"]);
  });
  test("custom API or already disconnected: nothing matches", async () => {
    expect((await disconnectIntegration(owner, "id")).error).toBeTruthy();
  });
});

describe("integrationSetupComplete", () => {
  const base = { connectionStatus: "connected", providerAccountId: "acct" };
  test("needs a usable target", () => {
    expect(
      integrationSetupComplete({
        ...base,
        provider: "google_calendar",
        connectionSettings: {},
      }),
    ).toBe(false);
    expect(
      integrationSetupComplete({
        ...base,
        provider: "google_calendar",
        connectionSettings: { calendarId: "primary" },
      }),
    ).toBe(true);
    expect(
      integrationSetupComplete({
        ...base,
        provider: "google_sheets",
        connectionSettings: {},
      }),
    ).toBe(false);
    expect(
      integrationSetupComplete({
        ...base,
        provider: "zoho_crm",
        connectionSettings: {},
      }),
    ).toBe(true);
    expect(
      integrationSetupComplete({
        ...base,
        connectionStatus: "needs_reconnect",
        provider: "zoho_crm",
        connectionSettings: {},
      }),
    ).toBe(false);
  });
});
