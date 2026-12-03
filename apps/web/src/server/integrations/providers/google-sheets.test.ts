import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { integrations, users } from "@/db/schema";
import {
  loadOAuthCredential,
  replaceOAuthCredential,
} from "@/server/integrations/oauth";
import {
  executeGoogleSheetsAction,
  GOOGLE_SHEETS_API,
  GoogleSheetsActionError,
  googleSheetsConnectionSettingsAreValid,
  missingRequiredSheetFields,
} from "@/server/integrations/providers/google-sheets";
import { startingOrganization } from "@/server/organizations";
import { callerKey } from "@/server/telephony/caller-key";
import { withOrg } from "@/server/tenancy";

const COLUMN_MAPPING = JSON.stringify({
  firstName: "A",
  lastName: "B",
  email: "C",
  phone: "D",
  company: "E",
  source: "F",
  notes: "G",
});
// No phone column: nothing ties a row to a caller, so the model's rowNumber is trusted (the pre-matching behaviour).
const NO_PHONE_SETTINGS = {
  spreadsheetId: "trusted-sheet",
  sheetName: "Leads",
  range: "Leads!A:G",
  columnMapping: JSON.stringify({
    firstName: "A",
    lastName: "B",
    email: "C",
    company: "E",
    source: "F",
    notes: "G",
  }),
};
const VALID_METADATA = {
  idempotencyKey: "sheets-action-123",
};
const TRUSTED_TARGET = {
  spreadsheetId: "trusted-sheet",
  sheetName: "Leads",
};

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", "https://app.example.test");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "integration-client");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", "integration-secret");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup(
  name: string,
  connectionSettings: Record<string, string | number | boolean | null> = {
    spreadsheetId: "trusted-sheet",
    sheetName: "Leads",
    range: "Leads!A:G",
    columnMapping: COLUMN_MAPPING,
  },
) {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  const scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        name: "Google Sheets",
        provider: "google_sheets",
        connectionStatus: "connected",
        grantedScopes: ["https://www.googleapis.com/auth/spreadsheets"],
        connectionSettings,
        providerAccountId: "google-account",
        method: "GET",
        url: "https://www.googleapis.com",
        auth: "none",
        createdBy: scope.userId,
      })
      .returning({ id: integrations.id }),
  );
  await replaceOAuthCredential(scope, connection!.id, "google_sheets", {
    accessToken: "access-secret",
    refreshToken: "refresh-secret",
    expiresAt: "2030-01-01T00:00:00.000Z",
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
  });
  return { scope, integrationId: connection!.id };
}

describe("Google Sheets adapter configuration", () => {
  test("records the verified official Sheets and OAuth boundaries", () => {
    expect(GOOGLE_SHEETS_API).toEqual({
      valuesOrigin: "https://sheets.googleapis.com",
      append:
        "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append",
      update:
        "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update",
      batchUpdate:
        "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdate",
      scopes: "https://developers.google.com/workspace/sheets/api/scopes",
      oauth:
        "https://developers.google.com/identity/protocols/oauth2/web-server",
      token: "https://oauth2.googleapis.com/token",
      scope: "https://www.googleapis.com/auth/spreadsheets",
    });
  });

  test("rejects a model-supplied target that differs from the connection", async () => {
    const { scope, integrationId } = await setup("Sheets trusted target");
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        {
          spreadsheetId: "attacker-sheet",
          sheetName: "Attacker",
          lead: { lastName: "Lead" },
        },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test.each([
    ["a missing spreadsheet target", { lead: { lastName: "Lead" } }],
    [
      "a different spreadsheet",
      {
        spreadsheetId: "other-sheet",
        sheetName: "Leads",
        lead: { lastName: "Lead" },
      },
    ],
    [
      "a different sheet name",
      {
        spreadsheetId: "trusted-sheet",
        sheetName: "Archive",
        lead: { lastName: "Lead" },
      },
    ],
  ])("rejects %s before network I/O", async (_name, input) => {
    const { scope, integrationId } = await setup("Sheets exact target");
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(scope, integrationId, "append_lead", input, {
        fetch: fetchBoundary,
        metadata: VALID_METADATA,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("skips an optional field with no column instead of failing the append", async () => {
    const { scope, integrationId } = await setup("Sheets optional unmapped", {
      spreadsheetId: "trusted-sheet",
      sheetName: "Leads",
      range: "Leads!A:B",
      columnMapping: JSON.stringify({ firstName: "A", lastName: "B" }),
    });
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        spreadsheetId: "trusted-sheet",
        updates: {
          updatedRange: "Leads!A2:B2",
          updatedRows: 1,
          updatedColumns: 2,
          updatedCells: 2,
        },
      }),
    );

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        {
          ...TRUSTED_TARGET,
          lead: { lastName: "Lead", email: "lead@example.com" },
        },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).resolves.toMatchObject({ rowNumber: 2 });
    expect(JSON.parse(String(fetchBoundary.mock.calls[0]![1]!.body))).toEqual({
      majorDimension: "ROWS",
      values: [["", "Lead"]],
    });
  });

  test("an update that only sends unmapped fields fails before network I/O", async () => {
    const { scope, integrationId } = await setup("Sheets update unmapped", {
      spreadsheetId: "trusted-sheet",
      sheetName: "Leads",
      range: "Leads!A:B",
      columnMapping: JSON.stringify({ firstName: "A", lastName: "B" }),
    });
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "update_lead",
        { ...TRUSTED_TARGET, rowNumber: 2, lead: { email: "a@example.com" } },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({ code: "unmapped_field" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("requires a column for every lead field the catalog schema requires", () => {
    const settings = (columnMapping: object) => ({
      spreadsheetId: "trusted-sheet",
      sheetName: "Leads",
      range: "A:Z",
      columnMapping: JSON.stringify(columnMapping),
    });
    expect(missingRequiredSheetFields({ firstName: "A" })).toEqual([
      "lastName",
    ]);
    expect(missingRequiredSheetFields({ lastName: "A" })).toEqual([]);
    expect(
      googleSheetsConnectionSettingsAreValid(
        settings({ firstName: "A", email: "B" }),
      ),
    ).toBe(false);
    expect(
      googleSheetsConnectionSettingsAreValid(settings({ lastName: "A" })),
    ).toBe(true);
  });

  test.each([
    ["an idempotency key", {}],
    ["a nonblank idempotency key", { idempotencyKey: "   " }],
  ])("requires %s before network I/O", async (_name, metadata) => {
    const { scope, integrationId } = await setup("Sheets write metadata");
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        { fetch: fetchBoundary, metadata },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });
});

describe("Google Sheets writes", () => {
  test("appends one mapped row with only trusted configured resource identifiers", async () => {
    const { scope, integrationId } = await setup("Sheets append");
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        spreadsheetId: "trusted-sheet",
        tableRange: "Leads!A1:G4",
        updates: {
          spreadsheetId: "trusted-sheet",
          updatedRange: "Leads!A5:G5",
          updatedRows: 1,
          updatedColumns: 7,
          updatedCells: 7,
        },
      }),
    );

    const result = await executeGoogleSheetsAction(
      scope,
      integrationId,
      "append_lead",
      {
        ...TRUSTED_TARGET,
        lead: {
          firstName: "Ada",
          lastName: "Lovelace",
          email: "ada@example.com",
          company: "Analytical Engines",
        },
      },
      { fetch: fetchBoundary, metadata: VALID_METADATA },
    );

    expect(result).toEqual({
      kind: "sheet_row",
      spreadsheetId: "trusted-sheet",
      sheetName: "Leads",
      range: "Leads!A5:G5",
      rowNumber: 5,
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
    const [url, request] = fetchBoundary.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/trusted-sheet/values/Leads!A%3AG:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS&includeValuesInResponse=false",
    );
    expect(request).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: "Bearer access-secret",
        "content-type": "application/json",
      },
    });
    expect(JSON.parse(String(request!.body))).toEqual({
      majorDimension: "ROWS",
      values: [
        [
          "Ada",
          "Lovelace",
          "ada@example.com",
          "",
          "Analytical Engines",
          "",
          "",
        ],
      ],
    });
  });

  test("updates only explicitly supplied cells on one exact row in one request", async () => {
    const { scope, integrationId } = await setup(
      "Sheets update",
      NO_PHONE_SETTINGS,
    );
    const fetchBoundary = vi.fn<typeof fetch>(async () =>
      Response.json({
        spreadsheetId: "trusted-sheet",
        totalUpdatedRows: 1,
        totalUpdatedColumns: 2,
        totalUpdatedCells: 2,
        totalUpdatedSheets: 1,
        responses: [
          {
            spreadsheetId: "trusted-sheet",
            updatedRange: "Leads!C27",
            updatedRows: 1,
            updatedColumns: 1,
            updatedCells: 1,
          },
          {
            spreadsheetId: "trusted-sheet",
            updatedRange: "Leads!G27",
            updatedRows: 1,
            updatedColumns: 1,
            updatedCells: 1,
          },
        ],
      }),
    );

    const result = await executeGoogleSheetsAction(
      scope,
      integrationId,
      "update_lead",
      {
        ...TRUSTED_TARGET,
        rowNumber: 27,
        lead: {
          email: "new@example.com",
          notes: "Qualified",
        },
      },
      { fetch: fetchBoundary, metadata: VALID_METADATA },
    );

    expect(result).toEqual({
      kind: "sheet_row",
      spreadsheetId: "trusted-sheet",
      sheetName: "Leads",
      range: "Leads!C27,G27",
      rowNumber: 27,
    });
    const [url, request] = fetchBoundary.mock.calls[0]!;
    expect(String(url)).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/trusted-sheet/values:batchUpdate",
    );
    expect(request).toMatchObject({ method: "POST", redirect: "error" });
    expect(JSON.parse(String(request!.body))).toEqual({
      valueInputOption: "RAW",
      includeValuesInResponse: false,
      data: [
        {
          range: "'Leads'!C27",
          majorDimension: "ROWS",
          values: [["new@example.com"]],
        },
        {
          range: "'Leads'!G27",
          majorDimension: "ROWS",
          values: [["Qualified"]],
        },
      ],
    });
  });

  test("requires an explicit row and at least one changed configured field", async () => {
    const { scope, integrationId } = await setup(
      "Sheets explicit update",
      NO_PHONE_SETTINGS,
    );
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "update_lead",
        { ...TRUSTED_TARGET, lead: { notes: "No row" } },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "update_lead",
        { ...TRUSTED_TARGET, rowNumber: 2, lead: {} },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("refreshes an expired encrypted token before a write and encrypts the rotation", async () => {
    const { scope, integrationId } = await setup("Sheets refresh");
    await replaceOAuthCredential(scope, integrationId, "google_sheets", {
      accessToken: "expired-access",
      refreshToken: "refresh-secret",
      expiresAt: "2026-01-01T00:00:00.000Z",
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const fetchBoundary = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          access_token: "fresh-access",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/spreadsheets",
          token_type: "Bearer",
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          spreadsheetId: "trusted-sheet",
          updates: {
            updatedRange: "Leads!A2:G2",
            updatedRows: 1,
            updatedColumns: 7,
            updatedCells: 7,
          },
        }),
      );

    await executeGoogleSheetsAction(
      scope,
      integrationId,
      "append_lead",
      { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
      {
        fetch: fetchBoundary,
        now: new Date("2026-12-01T00:00:00.000Z"),
        metadata: VALID_METADATA,
      },
    );

    expect(fetchBoundary).toHaveBeenCalledTimes(2);
    expect(String(fetchBoundary.mock.calls[0]![0])).toBe(
      GOOGLE_SHEETS_API.token,
    );
    expect(await loadOAuthCredential(scope, integrationId)).toMatchObject({
      accessToken: "fresh-access",
      refreshToken: "refresh-secret",
      expiresAt: "2026-12-01T01:00:00.000Z",
    });
    expect(fetchBoundary.mock.calls[1]![1]).toMatchObject({
      headers: { authorization: "Bearer fresh-access" },
    });
  });
});

describe("Google Sheets error normalization", () => {
  test("marks a write timeout as unknown and performs no retry", async () => {
    const { scope, integrationId } = await setup("Sheets timeout");
    const abort = new DOMException("The operation timed out", "AbortError");
    const fetchBoundary = vi.fn(async () => {
      throw abort;
    });

    const promise = executeGoogleSheetsAction(
      scope,
      integrationId,
      "append_lead",
      { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
      {
        fetch: fetchBoundary,
        metadata: VALID_METADATA,
        timeoutMs: 100,
      },
    );

    await expect(promise).rejects.toMatchObject({
      code: "write_unknown",
      outcomeUnknown: true,
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
    const value = JSON.stringify(await promise.catch((error) => error));
    expect(value).not.toContain("access-secret");
    expect(value).not.toContain("refresh-secret");
  });

  test("does not expose provider bodies, tokens, or raw response messages", async () => {
    const { scope, integrationId } = await setup("Sheets safe error");
    const fetchBoundary = vi.fn(
      async () =>
        new Response(
          '{"error":{"message":"access-secret private provider detail"}}',
          { status: 403 },
        ),
    );

    let error: unknown;
    try {
      await executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(GoogleSheetsActionError);
    expect(error).toMatchObject({
      code: "provider_forbidden",
      outcomeUnknown: false,
    });
    expect(String((error as Error).message)).not.toContain("access-secret");
    expect(JSON.stringify(error)).not.toContain("private provider detail");
    expect(JSON.stringify(error)).not.toContain("access-secret");
  });

  test("refuses malformed successful responses as outcome-unknown", async () => {
    const { scope, integrationId } = await setup("Sheets malformed response");
    const fetchBoundary = vi.fn(async () =>
      Response.json({ spreadsheetId: "trusted-sheet", updates: {} }),
    );

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({
      code: "write_unknown",
      outcomeUnknown: true,
    });
  });

  test("requires a connected provider scope before any provider call", async () => {
    const { scope, integrationId } = await setup("Sheets revoked");
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({ connectionStatus: "disconnected" })
        .where(eq(integrations.id, integrationId)),
    );
    const fetchBoundary = vi.fn();

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        { fetch: fetchBoundary, metadata: VALID_METADATA },
      ),
    ).rejects.toMatchObject({ code: "connection_unavailable" });
    expect(fetchBoundary).not.toHaveBeenCalled();
  });

  test("keeps the write timeout active while reading the provider body", async () => {
    const { scope, integrationId } = await setup("Sheets body timeout");
    const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"spreadsheetId":'));
          init?.signal?.addEventListener("abort", () =>
            controller.error(new DOMException("timed out", "AbortError")),
          );
        },
      });
      return new Response(body, {
        headers: { "content-type": "application/json" },
      });
    });

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        {
          fetch: fetchBoundary,
          metadata: VALID_METADATA,
          timeoutMs: 100,
        },
      ),
    ).rejects.toMatchObject({
      code: "write_unknown",
      outcomeUnknown: true,
    });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });

  test.each([
    [
      "declared",
      () =>
        new Response("{}", {
          headers: { "content-length": "65537" },
        }),
    ],
    ["actual", () => new Response("x".repeat(65_537))],
  ])(
    "rejects a provider response over the 64 KiB %s byte cap",
    async (_name, response) => {
      const { scope, integrationId } = await setup("Sheets response limit");
      const fetchBoundary = vi.fn<typeof fetch>(async () => response());

      await expect(
        executeGoogleSheetsAction(
          scope,
          integrationId,
          "append_lead",
          { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
          { fetch: fetchBoundary, metadata: VALID_METADATA },
        ),
      ).rejects.toMatchObject({
        code: "write_unknown",
        outcomeUnknown: true,
      });
    },
  );

  test.each([
    [
      "declared",
      () =>
        new Response("{}", {
          headers: { "content-length": "65537" },
        }),
    ],
    ["actual", () => new Response("x".repeat(65_537))],
  ])(
    "rejects an OAuth response over the 64 KiB %s byte cap",
    async (_name, response) => {
      const { scope, integrationId } = await setup("Sheets refresh limit");
      await replaceOAuthCredential(scope, integrationId, "google_sheets", {
        accessToken: "expired-access",
        refreshToken: "refresh-secret",
        expiresAt: "2026-01-01T00:00:00.000Z",
        scopes: ["https://www.googleapis.com/auth/spreadsheets"],
      });
      const fetchBoundary = vi.fn<typeof fetch>(async () => response());

      await expect(
        executeGoogleSheetsAction(
          scope,
          integrationId,
          "append_lead",
          { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
          {
            fetch: fetchBoundary,
            metadata: VALID_METADATA,
            now: new Date("2026-12-01T00:00:00.000Z"),
          },
        ),
      ).rejects.toMatchObject({ code: "oauth_refresh_failed" });
      expect(fetchBoundary).toHaveBeenCalledTimes(1);
    },
  );

  test("keeps the refresh timeout active while reading the OAuth body", async () => {
    const { scope, integrationId } = await setup("Sheets refresh body timeout");
    await replaceOAuthCredential(scope, integrationId, "google_sheets", {
      accessToken: "expired-access",
      refreshToken: "refresh-secret",
      expiresAt: "2026-01-01T00:00:00.000Z",
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    const fetchBoundary = vi.fn<typeof fetch>(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"access_token":'));
          init?.signal?.addEventListener("abort", () =>
            controller.error(new DOMException("timed out", "AbortError")),
          );
        },
      });
      return new Response(body, {
        headers: { "content-type": "application/json" },
      });
    });

    await expect(
      executeGoogleSheetsAction(
        scope,
        integrationId,
        "append_lead",
        { ...TRUSTED_TARGET, lead: { lastName: "Lead" } },
        {
          fetch: fetchBoundary,
          metadata: VALID_METADATA,
          now: new Date("2026-12-01T00:00:00.000Z"),
          timeoutMs: 100,
        },
      ),
    ).rejects.toMatchObject({ code: "oauth_refresh_failed" });
    expect(fetchBoundary).toHaveBeenCalledTimes(1);
  });
});

describe("Google Sheets caller rows", () => {
  const CALLER = "+919876543210";
  beforeEach(() => vi.stubEnv("RUNTIME_SECRET", "s".repeat(48)));

  /** Rows start at 1 (no first row in the range); undefined is a blank cell. */
  function sheet(phones: (string | undefined)[]) {
    return vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "GET")
        return Response.json({
          range: "Leads!D1:D5000",
          majorDimension: "ROWS",
          values: phones.map((phone) => (phone === undefined ? [] : [phone])),
        });
      const body = JSON.parse(String(init!.body));
      if (String(url).includes(":append"))
        return Response.json({
          spreadsheetId: "trusted-sheet",
          updates: {
            updatedRange: "Leads!A9:G9",
            updatedRows: 1,
            updatedColumns: 7,
            updatedCells: 2,
          },
        });
      return Response.json({
        spreadsheetId: "trusted-sheet",
        totalUpdatedCells: body.data.length,
        responses: body.data.map((entry: { range: string }) => ({
          updatedRange: entry.range.replace("'Leads'", "Leads"),
          updatedRows: 1,
          updatedColumns: 1,
          updatedCells: 1,
        })),
      });
    });
  }
  const writes = (f: ReturnType<typeof sheet>) =>
    f.mock.calls.filter(([, init]) => init?.method === "POST");
  const PHONES = [
    "Phone",
    "+91 11111 11111",
    "98765 43210",
    undefined,
    "+91-98765-43210",
  ];

  async function run(
    action: "append_lead" | "update_lead",
    lead: object,
    f: ReturnType<typeof sheet>,
    options: {
      phone?: boolean;
      key?: string;
      rowNumber?: number;
      settings?: typeof NO_PHONE_SETTINGS;
    } = {},
  ) {
    const { scope, integrationId } = await setup(
      "Sheets caller",
      options.settings,
    );
    const key = options.key ?? callerKey(scope.organizationId, CALLER);
    return executeGoogleSheetsAction(
      scope,
      integrationId,
      action,
      {
        ...TRUSTED_TARGET,
        ...(options.rowNumber ? { rowNumber: options.rowNumber } : {}),
        lead,
      },
      {
        fetch: f,
        metadata: VALID_METADATA,
        ...(options.phone ? { channel: "phone" as const, callerKey: key } : {}),
      },
    );
  }

  test("append_lead for a caller already in the sheet updates that row, never adds one, and never rewrites their phone", async () => {
    const f = sheet(PHONES);
    const result = await run(
      "append_lead",
      {
        lastName: "Rao",
        notes: "Wants a demo",
        phone: "+910000000000",
        company: "",
      },
      f,
      { phone: true },
    );
    expect(result).toMatchObject({ rowNumber: 3, existingRow: true });
    expect(f.mock.calls.some(([url]) => String(url).includes(":append"))).toBe(
      false,
    );
    expect(writes(f)).toHaveLength(1);
    expect(JSON.parse(String(writes(f)[0]![1]!.body)).data).toEqual([
      { range: "'Leads'!B3", majorDimension: "ROWS", values: [["Rao"]] },
      {
        range: "'Leads'!G3",
        majorDimension: "ROWS",
        values: [["Wants a demo"]],
      },
    ]);
  });

  test("the look-up reads only the phone column, capped at 5000 rows", async () => {
    const f = sheet(PHONES);
    await run("append_lead", { lastName: "Rao" }, f, { phone: true });
    const [url, init] = f.mock.calls[0]!;
    expect(init!.method).toBe("GET");
    expect(decodeURIComponent(String(url))).toContain(
      "/values/'Leads'!D1:D5000",
    );
  });

  test("a new caller is appended as before, and so is a call with no phone column match input", async () => {
    const f = sheet(["Phone", "+91 11111 11111"]);
    const result = await run("append_lead", { lastName: "New" }, f, {
      phone: true,
    });
    expect(result).toMatchObject({ rowNumber: 9 });
    expect(result).not.toHaveProperty("existingRow");
    expect(f.mock.calls.some(([url]) => String(url).includes(":append"))).toBe(
      true,
    );
    // A rehearsal with no phone given has nobody to match: no look-up at all.
    const g = sheet(PHONES);
    await run("append_lead", { lastName: "Tester" }, g);
    expect(g.mock.calls.every(([, init]) => init?.method === "POST")).toBe(
      true,
    );
  });

  test("update_lead without a rowNumber finds the caller's own row", async () => {
    const f = sheet(PHONES);
    const result = await run("update_lead", { notes: "Call back" }, f, {
      phone: true,
    });
    expect(result).toMatchObject({ rowNumber: 3, range: "Leads!G3" });
    expect(JSON.parse(String(writes(f)[0]![1]!.body)).data[0].range).toBe(
      "'Leads'!G3",
    );
  });

  test("update_lead for a caller with no row fails clearly and writes nothing", async () => {
    const f = sheet(["Phone", "+91 11111 11111"]);
    await expect(
      run("update_lead", { notes: "x" }, f, { phone: true }),
    ).rejects.toMatchObject({ code: "row_not_found" });
    expect(writes(f)).toEqual([]);
  });

  test("update_lead refuses a rowNumber that belongs to someone else, with no write", async () => {
    const f = sheet(PHONES);
    await expect(
      run("update_lead", { notes: "x" }, f, { phone: true, rowNumber: 2 }),
    ).rejects.toMatchObject({ code: "row_mismatch" });
    expect(writes(f)).toEqual([]);
    // Their own row is accepted.
    const ok = sheet(PHONES);
    await expect(
      run("update_lead", { notes: "x" }, ok, { phone: true, rowNumber: 5 }),
    ).resolves.toMatchObject({ rowNumber: 5 });
  });

  test("on a phone call the model's phone is never believed, only the caller key", async () => {
    const f = sheet(PHONES);
    const stranger = callerKey("another-org", "+919876543210")!;
    await expect(
      run("update_lead", { notes: "x", phone: CALLER }, f, {
        phone: true,
        key: stranger,
      }),
    ).rejects.toMatchObject({ code: "row_not_found" });
    expect(writes(f)).toEqual([]);
  });

  test("a rehearsal matches on the phone the model gave, in 10-digit and +91 formats", async () => {
    for (const given of ["9876543210", "+91 98765 43210", "098765 43210"]) {
      const f = sheet(PHONES);
      const result = await run(
        "append_lead",
        { lastName: "Tester", phone: given },
        f,
      );
      expect(result).toMatchObject({ rowNumber: 3, existingRow: true });
      expect(
        f.mock.calls.some(([url]) => String(url).includes(":append")),
      ).toBe(false);
    }
  });

  test("a failed look-up is a plain failure: nothing was written, so the outcome is not unknown", async () => {
    const f = vi.fn<typeof fetch>(
      async () => new Response("no", { status: 500 }),
    );
    await expect(
      run("append_lead", { lastName: "Rao" }, f as ReturnType<typeof sheet>, {
        phone: true,
      }),
    ).rejects.toMatchObject({ outcomeUnknown: false });
  });

  test("a phone call can never rewrite the phone cell of its own row", async () => {
    const f = sheet(PHONES);
    await run(
      "update_lead",
      { notes: "Call back", phone: "+910000000000" },
      f,
      { phone: true },
    );
    expect(JSON.parse(String(writes(f)[0]![1]!.body)).data).toEqual([
      { range: "'Leads'!G3", majorDimension: "ROWS", values: [["Call back"]] },
    ]);
    const only = sheet(PHONES);
    await expect(
      run("update_lead", { phone: "+910000000000" }, only, { phone: true }),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(only).not.toHaveBeenCalled();
  });

  test("a new row on a phone call gets a phone only if it is the caller's own number", async () => {
    const phoneCell = (f: ReturnType<typeof sheet>) =>
      JSON.parse(
        String(
          writes(f).find(([url]) => String(url).includes(":append"))![1]!.body,
        ),
      ).values[0][3];
    const planted = sheet(["Phone"]);
    await run(
      "append_lead",
      { lastName: "Rao", phone: "+912222222222" },
      planted,
      { phone: true },
    );
    expect(phoneCell(planted)).toBe("");
    const own = sheet(["Phone"]);
    await run("append_lead", { lastName: "Rao", phone: "98765 43210" }, own, {
      phone: true,
    });
    expect(phoneCell(own)).toBe("98765 43210");
  });

  test("a full 5000-row window with no match fails safely instead of appending a duplicate", async () => {
    const big = sheet(Array.from({ length: 5000 }, () => "+91 11111 11111"));
    await expect(
      run("append_lead", { lastName: "Rao" }, big, { phone: true }),
    ).rejects.toMatchObject({
      code: "sheet_too_large",
      outcomeUnknown: false,
    });
    expect(writes(big)).toEqual([]);
    const update = sheet(Array.from({ length: 5000 }, () => "+91 11111 11111"));
    await expect(
      run("update_lead", { notes: "x" }, update, { phone: true }),
    ).rejects.toMatchObject({
      code: "sheet_too_large",
    });
    expect(writes(update)).toEqual([]);
    // A match inside the window is still used, and a shorter sheet is simply not-found.
    const hit = sheet([
      "+91 11111 11111",
      "9876543210",
      ...Array.from({ length: 4998 }, () => "+91 11111 11111"),
    ]);
    await expect(
      run("update_lead", { notes: "x" }, hit, { phone: true }),
    ).resolves.toMatchObject({ rowNumber: 2 });
  });

  test("a phone call cannot update by rowNumber when no phone column can prove the row is theirs", async () => {
    const f = sheet(PHONES);
    await expect(
      run("update_lead", { notes: "x" }, f, {
        phone: true,
        rowNumber: 2,
        settings: NO_PHONE_SETTINGS,
      }),
    ).rejects.toMatchObject({ code: "caller_unverifiable" });
    expect(f).not.toHaveBeenCalled();
  });
});
