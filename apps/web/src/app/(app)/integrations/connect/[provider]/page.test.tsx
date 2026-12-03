import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { googleIntegrationClient } from "@/env";
import { oauthClientStatus } from "@/server/integrations/oauth-clients";
import { listIntegrations } from "@/server/integrations/integrations";
import { requireOrg } from "@/server/tenancy";

import { IntegrationConnect } from "./page";

const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

vi.mock("@/server/integrations/oauth-clients", () => ({
  oauthClientStatus: vi.fn(),
  oauthRedirectUri: (provider: string) =>
    `https://app.example.test/api/integrations/${provider === "zoho_crm" ? "zoho" : "google"}/callback`,
}));
vi.mock("@/env", () => ({ googleIntegrationClient: vi.fn() }));
vi.mock("@/server/integrations/integrations", () => ({
  listIntegrations: vi.fn(),
}));
vi.mock("@/server/integrations/history", () => ({
  listExecutions: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(listIntegrations).mockResolvedValue([]);
  vi.mocked(googleIntegrationClient).mockReturnValue({
    clientId: "platform",
    clientSecret: "secret",
    redirectUri: undefined,
  });
  vi.mocked(oauthClientStatus).mockResolvedValue({
    saved: true,
    region: undefined,
  });
});

describe("integration connection setup", () => {
  test("shows catalog actions and the real Google OAuth route", async () => {
    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "google_calendar" }),
    );

    expect(html).toContain("Google Calendar");
    expect(html).toContain("Check availability");
    expect(html).toContain("Create event");
    expect(html).toContain(
      'href="/api/integrations/google/start?provider=google_calendar"',
    );
  });

  test("shows actual connection status", async () => {
    vi.mocked(listIntegrations).mockResolvedValue([
      {
        id: "11111111-1111-4111-8111-111111111111",
        provider: "google_calendar",
        connectionStatus: "needs_reconnect",
      },
    ] as Awaited<ReturnType<typeof listIntegrations>>);

    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "google_calendar" }),
    );

    expect(html).toContain("Needs reconnect");
    expect(html).toContain("Reconnect with Google");
  });

  test("Google asks for no credentials: a Connect with Google button and what access it grants", async () => {
    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "google_sheets" }),
    );

    expect(html).toContain("Connect with Google");
    expect(html).toContain("myaccount.google.com/permissions");
    expect(html).toContain(
      'href="/api/integrations/google/start?provider=google_sheets"',
    );
    expect(html).not.toContain("Client secret");
    expect(html).not.toContain("Your app credentials");
    expect(oauthClientStatus).not.toHaveBeenCalled();
  });

  test("Google without platform config shows a neutral unavailable message", async () => {
    vi.mocked(googleIntegrationClient).mockReturnValue(undefined);
    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "google_calendar" }),
    );

    expect(html).toContain("This integration is not available right now.");
    expect(html).not.toContain("GOOGLE_INTEGRATION");
    expect(html).not.toContain("/api/integrations/google/start");
  });

  test("offers Zoho's data-centre choice and hides credential entry from non-managers", async () => {
    vi.mocked(oauthClientStatus).mockResolvedValue({
      saved: false,
      region: undefined,
    });
    expect(
      renderToStaticMarkup(await IntegrationConnect({ provider: "zoho_crm" })),
    ).toContain("Zoho data centre");

    vi.mocked(requireOrg).mockResolvedValue({ ...scope, role: "member" });
    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "zoho_crm" }),
    );
    expect(html).not.toContain("Client secret");
    expect(html).toContain("An owner or admin must add the app credentials");
  });

  test("uses the real Zoho OAuth route", async () => {
    const html = renderToStaticMarkup(
      await IntegrationConnect({ provider: "zoho_crm" }),
    );

    expect(html).toContain('href="/api/integrations/zoho/start"');
  });
});
