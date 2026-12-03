import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { listIntegrations } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";

import { IntegrationMarketplace } from "./page";

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/server/integrations/integrations", () => ({
  listIntegrations: vi.fn(),
}));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(listIntegrations).mockResolvedValue([]);
});

describe("integration marketplace", () => {
  test("lists only implemented catalog services with real setup paths", async () => {
    const html = renderToStaticMarkup(await IntegrationMarketplace());

    expect(html).toContain("Google Calendar");
    expect(html).toContain('href="/integrations/connect/google_calendar"');
    expect(html).toContain("Google Sheets");
    expect(html).toContain('href="/integrations/connect/google_sheets"');
    expect(html).toContain("Zoho CRM");
    expect(html).toContain('href="/integrations/connect/zoho_crm"');
    expect(html).toContain("Custom API");
    expect(html).toContain('href="/integrations/new"');
    expect(html).not.toContain("HubSpot");
    expect(html).not.toContain("Slack");
  });

  test("shows actual native connection state and preserves saved Custom API rows", async () => {
    vi.mocked(listIntegrations).mockResolvedValue([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Google Calendar",
        provider: "google_calendar",
        connectionStatus: "connected",
        providerAccountId: "acct",
        connectionSettings: { calendarId: "primary" },
        method: "POST",
        url: "https://www.googleapis.com/calendar/v3",
        auth: "bearer",
        authHeader: null,
        lastTestOk: null,
        lastTestAt: null,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Orders API",
        provider: "custom_api",
        connectionStatus: "connected",
        method: "GET",
        url: "https://api.example.test/orders",
        auth: "header",
        authHeader: "X-API-Key",
        lastTestOk: true,
        lastTestAt: new Date("2026-11-20T10:00:00Z"),
      },
    ] as unknown as Awaited<ReturnType<typeof listIntegrations>>);

    const html = renderToStaticMarkup(await IntegrationMarketplace());

    expect(html).toContain("Connected");
    expect(html).toContain("Orders API");
    expect(html).toContain(
      'href="/integrations/22222222-2222-4222-8222-222222222222"',
    );
    expect(html).toContain("API key in a header");
  });

  test("does not pretend unconnected native providers are connected", async () => {
    const html = renderToStaticMarkup(await IntegrationMarketplace());

    expect(html).toContain("Not connected");
    expect(html).not.toContain("Connected</span>");
  });

  test("authorizes before reading workspace integrations", async () => {
    vi.mocked(requireOrg).mockRejectedValueOnce(new Error("unauthenticated"));

    await expect(IntegrationMarketplace()).rejects.toThrow("unauthenticated");
    expect(listIntegrations).not.toHaveBeenCalled();
  });
});
