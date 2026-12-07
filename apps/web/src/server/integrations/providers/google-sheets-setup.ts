import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import {
  authorizedFetch,
  GOOGLE_SHEETS_API,
  GoogleSheetsActionError,
  requestHeaders,
  validAccessToken,
} from "@/server/integrations/providers/google-sheets";
import {
  cleanLabel,
  type ColumnType,
  MAX_COLUMNS,
} from "@/server/integrations/providers/google-sheets-columns";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Setup reads only: spreadsheets.get (tab titles) and spreadsheets.values.get (the header row), by code. No AI call.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/get
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get

const ID = /^[A-Za-z0-9_-]{10,500}$/;

/** The spreadsheet ID from a Google Sheets link, or the ID itself. Undefined when it is neither. */
export function parseSpreadsheetRef(value: string): string | undefined {
  const text = value.trim();
  if (ID.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.hostname !== "docs.google.com")
      return undefined;
    const id = /^\/spreadsheets\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/.exec(
      url.pathname,
    )?.[1];
    return id && ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Simple code rules (never an AI call): what a header most likely holds. The owner can always change it. */
export function suggestColumn(header: string): {
  type: ColumnType;
  callerPhone: boolean;
} {
  const h = header.toLowerCase();
  if (/phone|mobile|contact\s*(no|num)|whatsapp|cell/.test(h))
    return { type: "phone", callerPhone: true };
  if (/e-?mail|mail id/.test(h)) return { type: "email", callerPhone: false };
  if (/\bdate\b|dob|birth|\bday\b/.test(h))
    return { type: "date", callerPhone: false };
  if (/\btime\b|slot/.test(h)) return { type: "time", callerPhone: false };
  if (
    /amount|price|qty|quantity|\bage\b|count|\bno\.?\b|number of|budget/.test(h)
  )
    return { type: "number", callerPhone: false };
  return { type: "text", callerPhone: false };
}

export type SheetHeader = {
  letter: string;
  header: string;
  description: string; // prefilled with the header text
  type: ColumnType;
  callerPhone: boolean; // only the first phone-like header is suggested
};

function letterOf(index: number) {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const Spreadsheet = z.object({
  sheets: z
    .array(
      z.object({
        properties: z.object({
          title: z.string().min(1).max(300),
          hidden: z.boolean().optional(),
        }),
      }),
    )
    .max(200),
});
const Values = z.object({
  values: z.array(z.array(z.unknown())).max(1).optional(),
});

const readMessage: Partial<Record<string, string>> = {
  provider_forbidden:
    "Google didn't let this connection open that spreadsheet. Share it with the connected Google account.",
  provider_not_found:
    "That spreadsheet or tab wasn't found. Check the link and the tab name.",
  provider_bad_request:
    "Google couldn't read that tab. Check the tab name and header row.",
  provider_unauthorized:
    "Google no longer accepts this connection. Reconnect it.",
  invalid_credential: "Google no longer accepts this connection. Reconnect it.",
  oauth_refresh_failed:
    "Google no longer accepts this connection. Reconnect it.",
  connection_unavailable:
    "Connect your Google account first, then read your sheet.",
  provider_rate_limited: "Google is busy. Try again in a minute.",
};
const readError = (error: unknown) => ({
  error:
    (error instanceof GoogleSheetsActionError && readMessage[error.code]) ||
    "Couldn't read the sheet. You can still enter the details by hand.",
});

async function readAccess(scope: OrgScope, integrationId: string) {
  if (!canManage(scope)) throw new GoogleSheetsActionError("configuration");
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        provider: integrations.provider,
        status: integrations.connectionStatus,
        scopes: integrations.grantedScopes,
      })
      .from(integrations)
      .where(
        and(
          eq(integrations.id, integrationId),
          eq(integrations.organizationId, scope.organizationId),
        ),
      ),
  );
  if (
    !row ||
    row.provider !== "google_sheets" ||
    row.status !== "connected" ||
    !row.scopes.includes(GOOGLE_SHEETS_API.scope)
  )
    throw new GoogleSheetsActionError("connection_unavailable");
  return validAccessToken(scope, integrationId, {
    fetch,
    now: new Date(),
    timeoutMs: 10_000,
  });
}

type Fetcher = typeof fetch;
async function get<T>(
  token: string,
  path: string,
  query: Record<string, string>,
  parse: (value: unknown) => T,
  fetcher: Fetcher,
) {
  const url = new URL(path, GOOGLE_SHEETS_API.valuesOrigin);
  url.search = new URLSearchParams(query).toString();
  return authorizedFetch(
    fetcher,
    url.toString(),
    {
      method: "GET",
      headers: requestHeaders(token),
      cache: "no-store",
      redirect: "error",
    },
    10_000,
    parse,
  );
}

/** Manager-only. The tab names of the spreadsheet a link points to. */
export async function listSheetTabs(
  scope: OrgScope,
  integrationId: string,
  link: string,
): Promise<{ spreadsheetId: string; tabs: string[] } | { error: string }> {
  const spreadsheetId = parseSpreadsheetRef(link);
  if (!spreadsheetId)
    return { error: "Paste the spreadsheet's link (or its ID)." };
  try {
    const token = await readAccess(scope, integrationId);
    const found = await get(
      token,
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}`,
      { fields: "sheets.properties(title,hidden)" },
      (value) => Spreadsheet.parse(value),
      fetch,
    );
    const tabs = found.sheets
      .filter((s) => !s.properties.hidden)
      .map((s) => s.properties.title);
    return tabs.length
      ? { spreadsheetId, tabs }
      : { error: "That spreadsheet has no visible tabs." };
  } catch (error) {
    return readError(error);
  }
}

/** Manager-only. The header row of one tab, with each column's prefilled description and suggested type. */
export async function readSheetHeaders(
  scope: OrgScope,
  integrationId: string,
  link: string,
  tab: string,
  headerRow = 1,
): Promise<
  | { spreadsheetId: string; headerRow: number; headers: SheetHeader[] }
  | { error: string }
> {
  const spreadsheetId = parseSpreadsheetRef(link);
  if (!spreadsheetId)
    return { error: "Paste the spreadsheet's link (or its ID)." };
  const sheetName = tab.trim();
  if (!sheetName || sheetName.length > 300 || !Number.isInteger(headerRow))
    return { error: "Choose a tab and a header row number." };
  if (headerRow < 1 || headerRow > 1000)
    return { error: "The header row must be between 1 and 1000." };
  try {
    const token = await readAccess(scope, integrationId);
    const range = `'${sheetName.replaceAll("'", "''")}'!A${headerRow}:${letterOf(MAX_COLUMNS - 1)}${headerRow}`;
    const found = await get(
      token,
      `/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
      { majorDimension: "ROWS" },
      (value) => Values.parse(value),
      fetch,
    );
    let phoneSuggested = false;
    const headers = (found.values?.[0] ?? []).flatMap((cell, index) => {
      const header = cleanLabel(cell, 80);
      if (!header) return [];
      const guess = suggestColumn(header);
      const callerPhone = guess.callerPhone && !phoneSuggested;
      phoneSuggested ||= callerPhone;
      return [
        {
          letter: letterOf(index),
          header,
          description: header,
          type: guess.type,
          callerPhone,
        },
      ];
    });
    return headers.length
      ? { spreadsheetId, headerRow, headers }
      : {
          error: `Row ${headerRow} of "${cleanLabel(sheetName, 60)}" is empty. Check the header row number.`,
        };
  } catch (error) {
    return readError(error);
  }
}
