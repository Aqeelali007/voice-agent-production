import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { integrations } from "@/db/schema";
import { getIntegrationAction } from "@/server/integrations/catalog";
import {
  integrationOAuthConfig,
  loadOAuthCredential,
  rotateOAuthCredential,
} from "@/server/integrations/oauth";
import {
  type ColumnConfig,
  parseColumnConfig,
  validateRow,
} from "@/server/integrations/providers/google-sheets-columns";
import { callerKey as callerKeyOf } from "@/server/telephony/caller-key";
import { toE164 } from "@/server/telephony/vobiz";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Verified 2026-12-01 from Google's official Sheets and OAuth documentation.
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update
// https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdate
// https://developers.google.com/workspace/sheets/api/scopes
// https://developers.google.com/identity/protocols/oauth2/web-server
export const GOOGLE_SHEETS_API = Object.freeze({
  valuesOrigin: "https://sheets.googleapis.com",
  append:
    "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append",
  update:
    "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update",
  batchUpdate:
    "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchUpdate",
  scopes: "https://developers.google.com/workspace/sheets/api/scopes",
  oauth: "https://developers.google.com/identity/protocols/oauth2/web-server",
  token: "https://oauth2.googleapis.com/token",
  scope: "https://www.googleapis.com/auth/spreadsheets",
});

type GoogleSheetsAction = "append_lead" | "update_lead";
type ErrorCode =
  | "configuration"
  | "connection_unavailable"
  | "invalid_action"
  | "invalid_credential"
  | "invalid_input"
  | "oauth_refresh_failed"
  | "provider_bad_request"
  | "provider_forbidden"
  | "provider_not_found"
  | "provider_rate_limited"
  | "provider_unavailable"
  | "provider_unauthorized"
  | "caller_unverifiable"
  | "row_mismatch"
  | "row_not_found"
  | "sheet_too_large"
  | "unmapped_field"
  | "write_unknown";

const USER_MESSAGES: Record<ErrorCode, string> = {
  configuration: "The Google Sheets connection configuration is invalid.",
  connection_unavailable:
    "The Google Sheets connection is not available. Reconnect it before continuing.",
  invalid_action: "The requested Google Sheets action is not supported.",
  invalid_credential:
    "The Google Sheets connection credentials are invalid. Reconnect the integration.",
  invalid_input: "The Google Sheets action input is invalid.",
  oauth_refresh_failed:
    "The Google Sheets connection could not be refreshed. Reconnect the integration.",
  provider_bad_request: "Google Sheets rejected the requested write.",
  provider_forbidden:
    "Google Sheets did not permit access to the configured spreadsheet.",
  provider_not_found: "The configured spreadsheet or range was not found.",
  provider_rate_limited:
    "Google Sheets is temporarily rate limiting requests. No automatic retry was attempted.",
  provider_unavailable:
    "Google Sheets did not confirm the write. Reconcile the sheet before retrying.",
  provider_unauthorized:
    "Google Sheets no longer accepts the saved connection. Reconnect it.",
  caller_unverifiable:
    "This sheet has no phone column, so the caller's row cannot be verified. Nothing was changed.",
  sheet_too_large:
    "The sheet is too large to find this caller. Nothing was changed.",
  row_mismatch: "That row does not belong to this caller. Nothing was changed.",
  row_not_found:
    "No row for this caller was found in the sheet. Nothing was changed.",
  unmapped_field:
    "A lead field is not mapped to the configured spreadsheet columns.",
  write_unknown:
    "The Google Sheets write outcome is unknown. Reconcile the sheet before retrying.",
};

/** A safe, typed failure. Provider payloads, URLs, and OAuth tokens are deliberately excluded. */
export class GoogleSheetsActionError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly outcomeUnknown = false,
  ) {
    super(USER_MESSAGES[code]);
    this.name = "GoogleSheetsActionError";
  }
}

const LEAD_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "company",
  "source",
  "notes",
] as const;
type LeadField = (typeof LEAD_FIELDS)[number];
// Cell values by key: a lead field name (fixed fields) or a column key (the owner's own columns).
type Lead = Record<string, string | number>;

const ActionMetadata = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(500),
});

const ConnectionSettings = z.looseObject({
  spreadsheetId: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[A-Za-z0-9_-]+$/),
  sheetName: z.string().trim().min(1).max(300),
  range: z.string().trim().min(1).max(500),
  // One of the two: the old fixed lead fields, or the owner's own columns (wins when both are present).
  columnMapping: z.string().min(2).max(16_000).optional(),
  columnConfig: z.string().min(2).max(64_000).optional(),
});
const Column = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{1,3}$/)
  .refine((column) => columnNumber(column) <= 18_278);
const ColumnMapping = z
  .partialRecord(z.enum(LEAD_FIELDS), Column)
  .refine((mapping) => Object.keys(mapping).length > 0)
  .refine((mapping) => missingRequiredSheetFields(mapping).length === 0)
  .refine(
    (mapping) =>
      new Set(Object.values(mapping)).size === Object.keys(mapping).length,
  );

/** Lead fields that append_lead's catalog schema requires, so every mapping must give them a column. */
export function missingRequiredSheetFields(
  mapping: Partial<Record<string, unknown>>,
): LeadField[] {
  const lead = (
    getIntegrationAction("google_sheets", "append_lead").inputSchema
      .schema as z.ZodObject<{ lead: z.ZodOptional<z.ZodObject> }>
  ).shape.lead.unwrap().shape;
  return LEAD_FIELDS.filter(
    (field) =>
      lead[field] &&
      !lead[field].safeParse(undefined).success &&
      !mapping[field],
  );
}

const UpdateValuesResponse = z.object({
  spreadsheetId: z.string().optional(),
  updatedRange: z.string().min(1).max(500),
  updatedRows: z.number().int().nonnegative(),
  updatedColumns: z.number().int().nonnegative(),
  updatedCells: z.number().int().nonnegative(),
});
const AppendResponse = z.object({
  spreadsheetId: z.string(),
  updates: UpdateValuesResponse.extend({
    spreadsheetId: z.string().optional(),
  }),
});
const BatchUpdateResponse = z.object({
  spreadsheetId: z.string(),
  totalUpdatedCells: z.number().int().nonnegative(),
  responses: z.array(UpdateValuesResponse),
});
const RefreshResponse = z.object({
  access_token: z.string().trim().min(1).max(16_384),
  expires_in: z.number().int().min(1).max(31_536_000),
  refresh_token: z.string().trim().min(1).max(16_384).optional(),
  scope: z.string().trim().max(64_000).optional(),
  token_type: z
    .string()
    .trim()
    .refine((value) => value.toLowerCase() === "bearer"),
});

export interface GoogleSheetsExecutionOptions {
  /** The caller keyed number hash from the trusted call session (never from the model). */
  callerKey?: string;
  /** "phone" on a real phone call; absent for a browser/rehearsal call. */
  channel?: "phone";
  fetch?: typeof fetch;
  metadata?: {
    idempotencyKey?: string;
  };
  now?: Date;
  timeoutMs?: number;
}

export interface GoogleSheetsActionResult {
  kind: "sheet_row";
  spreadsheetId: string;
  sheetName: string;
  range: string;
  rowNumber?: number;
  /** append_lead found the caller row and updated it instead of adding one. */
  existingRow?: true;
}

interface ConfiguredConnection {
  spreadsheetId: string;
  sheetName: string;
  range: string;
  /** key (lead field or column key) -> column letter. */
  mapping: Record<string, string>;
  /** The key of the column that holds the caller's phone number, when there is one. */
  phoneKey?: string;
  /** Set for the owner's own columns; absent for the old fixed lead fields. */
  columns?: ColumnConfig;
  rangeStartColumn: number;
  rangeEndColumn: number;
  firstRow?: number;
  lastRow?: number;
}

function columnNumber(column: string) {
  return [...column].reduce(
    (total, character) => total * 26 + character.charCodeAt(0) - 64,
    0,
  );
}

function unquoteSheetName(value: string) {
  return value.startsWith("'") && value.endsWith("'")
    ? value.slice(1, -1).replaceAll("''", "'")
    : value;
}

function quoteSheetName(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function parseConnectionSettings(value: unknown): ConfiguredConnection {
  const parsed = ConnectionSettings.safeParse(value);
  if (!parsed.success) throw new GoogleSheetsActionError("configuration");
  const columns = parseColumnConfig(parsed.data.columnConfig);
  let mapping: { success: boolean; data?: Record<string, string> };
  if (parsed.data.columnConfig !== undefined) {
    mapping = {
      success: columns !== undefined,
      data: Object.fromEntries(
        (columns?.columns ?? []).map((c) => [c.key, c.letter]),
      ),
    };
  } else {
    let mappingValue: unknown;
    try {
      mappingValue = JSON.parse(parsed.data.columnMapping ?? "");
    } catch {
      throw new GoogleSheetsActionError("configuration");
    }
    mapping = ColumnMapping.safeParse(mappingValue);
  }
  if (!mapping.success || !mapping.data)
    throw new GoogleSheetsActionError("configuration");

  const a1 =
    /^(?:('(?:[^']|'')+'|[^!]+)!)?([A-Z]{1,3})([1-9]\d*)?(?::([A-Z]{1,3})([1-9]\d*)?)?$/i.exec(
      parsed.data.range,
    );
  if (!a1?.[2]) throw new GoogleSheetsActionError("configuration");
  const configuredSheet =
    a1[1] === undefined ? parsed.data.sheetName : unquoteSheetName(a1[1]);
  if (configuredSheet !== parsed.data.sheetName)
    throw new GoogleSheetsActionError("configuration");

  const rangeStartColumn = columnNumber(a1[2].toUpperCase());
  const rangeEndColumn = columnNumber((a1[4] ?? a1[2]).toUpperCase());
  const firstRow = a1[3] ? Number(a1[3]) : undefined;
  const lastRow = a1[5] ? Number(a1[5]) : undefined;
  if (
    rangeStartColumn > rangeEndColumn ||
    rangeEndColumn > 18_278 ||
    (firstRow !== undefined &&
      (!Number.isSafeInteger(firstRow) || firstRow > 10_000_000)) ||
    (lastRow !== undefined &&
      (!Number.isSafeInteger(lastRow) || lastRow > 10_000_000)) ||
    (firstRow !== undefined && lastRow !== undefined && firstRow > lastRow)
  )
    throw new GoogleSheetsActionError("configuration");
  for (const column of Object.values(mapping.data)) {
    const number = columnNumber(column);
    if (number < rangeStartColumn || number > rangeEndColumn)
      throw new GoogleSheetsActionError("configuration");
  }
  return {
    spreadsheetId: parsed.data.spreadsheetId,
    sheetName: parsed.data.sheetName,
    range: parsed.data.range,
    mapping: mapping.data,
    phoneKey: columns
      ? columns.columns.find((c) => c.callerPhone)?.key
      : mapping.data.phone
        ? "phone"
        : undefined,
    columns,
    rangeStartColumn,
    rangeEndColumn,
    firstRow,
    lastRow,
  };
}

export function googleSheetsConnectionSettingsAreValid(value: unknown) {
  try {
    parseConnectionSettings(value);
    return true;
  } catch {
    return false;
  }
}

function parsedInput(
  action: GoogleSheetsAction,
  input: unknown,
): {
  spreadsheetId: string;
  sheetName: string;
  rowNumber?: number;
  lead?: Lead;
  row?: Record<string, unknown>;
} {
  const parsed = getIntegrationAction(
    "google_sheets",
    action,
  ).inputSchema.schema.safeParse(input);
  if (!parsed.success) throw new GoogleSheetsActionError("invalid_input");
  return parsed.data as {
    spreadsheetId: string;
    sheetName: string;
    rowNumber?: number;
    lead?: Lead;
    row?: Record<string, unknown>;
  };
}

function requireWriteMetadata(
  metadata: GoogleSheetsExecutionOptions["metadata"],
) {
  // T10 owns duplicate claims; this adapter only enforces the coordinator precondition.
  const parsed = ActionMetadata.safeParse(metadata);
  if (!parsed.success) throw new GoogleSheetsActionError("invalid_input");
}

// Optional fields with no column are skipped; required ones always have a column (see ColumnMapping).
function mappedLead(config: ConfiguredConnection, lead: Lead): Lead {
  const mapped = Object.fromEntries(
    Object.entries(lead).filter(([field]) => config.mapping[field]),
  );
  if (!Object.keys(mapped).length)
    throw new GoogleSheetsActionError("unmapped_field");
  return mapped;
}

async function loadConnection(scope: OrgScope, integrationId: string) {
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .select({
        provider: integrations.provider,
        status: integrations.connectionStatus,
        grantedScopes: integrations.grantedScopes,
        settings: integrations.connectionSettings,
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
    !connection ||
    connection.provider !== "google_sheets" ||
    connection.status !== "connected" ||
    !connection.grantedScopes.includes(GOOGLE_SHEETS_API.scope)
  )
    throw new GoogleSheetsActionError("connection_unavailable");
  return parseConnectionSettings(connection.settings);
}

export async function authorizedFetch<T>(
  fetchBoundary: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parse: (value: unknown) => T,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchBoundary(url, {
      ...init,
      signal: controller.signal,
    });
    const body = await readBoundedBody(response, maxBytes);
    if (!response.ok) {
      if (response.status === 400)
        throw new GoogleSheetsActionError("provider_bad_request");
      if (response.status === 401)
        throw new GoogleSheetsActionError("provider_unauthorized");
      if (response.status === 403)
        throw new GoogleSheetsActionError("provider_forbidden");
      if (response.status === 404)
        throw new GoogleSheetsActionError("provider_not_found");
      if (response.status === 429)
        throw new GoogleSheetsActionError("provider_rate_limited");
      throw new GoogleSheetsActionError("provider_unavailable", true);
    }
    try {
      return parse(JSON.parse(new TextDecoder().decode(body)));
    } catch {
      throw new GoogleSheetsActionError("write_unknown", true);
    }
  } catch (error) {
    if (error instanceof GoogleSheetsActionError) throw error;
    throw new GoogleSheetsActionError("write_unknown", true);
  } finally {
    clearTimeout(timeout);
  }
}

const MAX_RESPONSE_BYTES = 64 * 1024;

async function readBoundedBody(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
) {
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const bytes = Number(declared);
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxBytes)
      throw new Error("Provider response is too large.");
  }
  if (!response.body) return new Uint8Array();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Provider response is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function validAccessToken(
  scope: OrgScope,
  integrationId: string,
  options: Required<
    Pick<GoogleSheetsExecutionOptions, "fetch" | "now" | "timeoutMs">
  >,
) {
  const current = await loadOAuthCredential(scope, integrationId);
  if (!current || !current.scopes.includes(GOOGLE_SHEETS_API.scope))
    throw new GoogleSheetsActionError("invalid_credential");
  const expiresAt = current.expiresAt
    ? Date.parse(current.expiresAt)
    : Number.POSITIVE_INFINITY;
  if (expiresAt > options.now.getTime() + 30_000) return current.accessToken;
  if (!current.refreshToken)
    throw new GoogleSheetsActionError("invalid_credential");
  const oauth = await integrationOAuthConfig(scope, "google_sheets");
  if (!oauth) throw new GoogleSheetsActionError("configuration");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await options.fetch(GOOGLE_SHEETS_API.token, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        refresh_token: current.refreshToken,
        grant_type: "refresh_token",
      }),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
    const body = await readBoundedBody(response);
    if (!response.ok) throw new GoogleSheetsActionError("oauth_refresh_failed");
    const parsed = RefreshResponse.safeParse(
      JSON.parse(new TextDecoder().decode(body)),
    );
    if (!parsed.success)
      throw new GoogleSheetsActionError("oauth_refresh_failed");
    const refreshedScopes = parsed.data.scope
      ? parsed.data.scope.split(/\s+/).filter(Boolean)
      : current.scopes;
    if (!refreshedScopes.includes(GOOGLE_SHEETS_API.scope))
      throw new GoogleSheetsActionError("oauth_refresh_failed");
    const rotated = await rotateOAuthCredential(
      scope,
      integrationId,
      "google_sheets",
      {
        accessToken: parsed.data.access_token,
        refreshToken: parsed.data.refresh_token ?? current.refreshToken,
        expiresIn: parsed.data.expires_in,
        scopes: refreshedScopes,
      },
      options.now,
    );
    if (!rotated.scopes.includes(GOOGLE_SHEETS_API.scope))
      throw new GoogleSheetsActionError("oauth_refresh_failed");
    return rotated.accessToken;
  } catch {
    throw new GoogleSheetsActionError("oauth_refresh_failed");
  } finally {
    clearTimeout(timeout);
  }
}

export function requestHeaders(accessToken: string) {
  return {
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
}

function parseProviderRange(reference: string) {
  const match =
    /^(?:('(?:[^']|'')+'|[^!]+))!([A-Z]{1,3})([1-9]\d*)(?::([A-Z]{1,3})([1-9]\d*))?$/i.exec(
      reference,
    );
  if (!match) throw new Error("Invalid provider range.");
  const row = Number(match[3]);
  if (
    !Number.isSafeInteger(row) ||
    row < 1 ||
    (match[5] !== undefined && Number(match[5]) !== row)
  )
    throw new Error("Invalid provider range.");
  return {
    sheetName: unquoteSheetName(match[1]!),
    startColumn: columnNumber(match[2]!.toUpperCase()),
    endColumn: columnNumber((match[4] ?? match[2]!).toUpperCase()),
    row,
    normalized: `${unquoteSheetName(match[1]!)}!${match[2]!.toUpperCase()}${row}${
      match[4] ? `:${match[4].toUpperCase()}${row}` : ""
    }`,
  };
}

// 5000 phone cells is about 100 KB of JSON.
const MAX_LOOKUP_ROWS = 5000;
const MAX_LOOKUP_BYTES = 256 * 1024;
const PhoneColumn = z.object({
  values: z.array(z.array(z.unknown())).max(MAX_LOOKUP_ROWS).optional(),
});

/** A cell or typed number as E.164: 10 digits are Indian numbers (+91), +CC numbers are kept. */
function normalizePhone(raw: string) {
  const compact = raw.replace(/[\s().-]/g, "");
  if (/^\d{10}$/.test(compact)) return `+91${compact}`;
  if (/^0\d{10}$/.test(compact)) return `+91${compact.slice(1)}`;
  return toE164(compact);
}

/**
 * Who a row must belong to: on a phone call the caller keyed hash from the trusted session (the phone the model
 * gives is never believed there); otherwise (browser rehearsal) the phone the model gave. Undefined: nobody to match.
 */
function callerMatcher(
  organizationId: string,
  options: GoogleSheetsExecutionOptions,
  leadPhone: string | undefined,
): ((cell: string) => boolean) | undefined {
  if (options.channel === "phone") {
    const key = options.callerKey;
    return key
      ? (cell) => {
          const number = normalizePhone(cell);
          return (
            number !== undefined && callerKeyOf(organizationId, number) === key
          );
        }
      : undefined;
  }
  const wanted = leadPhone ? normalizePhone(leadPhone) : undefined;
  return wanted ? (cell) => normalizePhone(cell) === wanted : undefined;
}

/**
 * Row numbers whose phone cell matches the caller: reads only the mapped phone column.
 * shortcut: only the first 5000 rows from the range start are searched; a longer sheet needs a paged search.
 */
async function findCallerRows(
  config: ConfiguredConnection,
  matches: (cell: string) => boolean,
  accessToken: string,
  options: Required<Pick<GoogleSheetsExecutionOptions, "fetch" | "timeoutMs">>,
): Promise<number[]> {
  const column = config.mapping[config.phoneKey!]!;
  const first = Math.max(
    config.firstRow ?? 1,
    config.columns ? config.columns.headerRow + 1 : 1,
  );
  const last = Math.min(
    config.lastRow ?? Number.POSITIVE_INFINITY,
    first + MAX_LOOKUP_ROWS - 1,
  );
  const url = new URL(
    `/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${quoteSheetName(config.sheetName)}!${column}${first}:${column}${last}`,
    )}`,
    GOOGLE_SHEETS_API.valuesOrigin,
  );
  url.search = new URLSearchParams({ majorDimension: "ROWS" }).toString();
  try {
    const found = await authorizedFetch(
      options.fetch,
      url.toString(),
      {
        method: "GET",
        headers: requestHeaders(accessToken),
        cache: "no-store",
        redirect: "error",
      },
      options.timeoutMs,
      (value) => PhoneColumn.parse(value),
      MAX_LOOKUP_BYTES,
    );
    // Blank cells come back as [] and trailing blanks are omitted, so index i is row first + i.
    const rows = (found.values ?? []).flatMap((cells, index) =>
      (typeof cells[0] === "string" || typeof cells[0] === "number") &&
      matches(String(cells[0]))
        ? [first + index]
        : [],
    );
    // A full window with more sheet below it: "no match" would be a guess (a duplicate append, a false not-found).
    if (
      !rows.length &&
      (found.values?.length ?? 0) >= MAX_LOOKUP_ROWS &&
      (config.lastRow ?? Number.POSITIVE_INFINITY) > last
    )
      throw new GoogleSheetsActionError("sheet_too_large");
    return rows;
  } catch (error) {
    // Nothing has been written yet, so a failed look-up is a plain failure, never an unknown outcome.
    throw error instanceof GoogleSheetsActionError
      ? new GoogleSheetsActionError(
          error.code === "write_unknown" ? "provider_unavailable" : error.code,
          false,
        )
      : error;
  }
}

async function appendLead(
  config: ConfiguredConnection,
  lead: Lead,
  accessToken: string,
  options: Required<Pick<GoogleSheetsExecutionOptions, "fetch" | "timeoutMs">>,
): Promise<GoogleSheetsActionResult> {
  const values = Array.from(
    { length: config.rangeEndColumn - config.rangeStartColumn + 1 },
    (_, offset) => {
      const column = offset + config.rangeStartColumn;
      const entry = Object.keys(config.mapping).find(
        (key) => columnNumber(config.mapping[key]!) === column,
      );
      return entry ? (lead[entry] ?? "") : "";
    },
  );
  const url = new URL(
    `/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(config.range)}:append`,
    GOOGLE_SHEETS_API.valuesOrigin,
  );
  url.search = new URLSearchParams({
    valueInputOption: "RAW",
    insertDataOption: "INSERT_ROWS",
    includeValuesInResponse: "false",
  }).toString();
  const response = await authorizedFetch(
    options.fetch,
    url.toString(),
    {
      method: "POST",
      headers: requestHeaders(accessToken),
      body: JSON.stringify({
        majorDimension: "ROWS",
        values: [values],
      }),
      cache: "no-store",
      redirect: "error",
    },
    options.timeoutMs,
    (value) => {
      const parsed = AppendResponse.parse(value);
      if (
        parsed.spreadsheetId !== config.spreadsheetId ||
        (parsed.updates.spreadsheetId &&
          parsed.updates.spreadsheetId !== config.spreadsheetId) ||
        parsed.updates.updatedRows !== 1 ||
        parsed.updates.updatedCells < 1
      )
        throw new Error("Invalid append response.");
      const range = parseProviderRange(parsed.updates.updatedRange);
      if (
        range.sheetName !== config.sheetName ||
        range.startColumn < config.rangeStartColumn ||
        range.endColumn > config.rangeEndColumn ||
        (config.firstRow !== undefined && range.row < config.firstRow) ||
        (config.lastRow !== undefined && range.row > config.lastRow)
      )
        throw new Error("Unexpected append range.");
      return { range: range.normalized, rowNumber: range.row };
    },
  );
  return {
    kind: "sheet_row",
    spreadsheetId: config.spreadsheetId,
    sheetName: config.sheetName,
    range: response.range,
    rowNumber: response.rowNumber,
  };
}

async function updateLead(
  config: ConfiguredConnection,
  rowNumber: number,
  lead: Lead,
  accessToken: string,
  options: Required<Pick<GoogleSheetsExecutionOptions, "fetch" | "timeoutMs">>,
): Promise<GoogleSheetsActionResult> {
  if (
    (config.firstRow !== undefined && rowNumber < config.firstRow) ||
    (config.lastRow !== undefined && rowNumber > config.lastRow) ||
    (config.columns && rowNumber <= config.columns.headerRow) // never the header
  )
    throw new GoogleSheetsActionError("invalid_input");
  const data = Object.entries(lead).map(([field, value]) => ({
    range: `${quoteSheetName(config.sheetName)}!${config.mapping[field]}${rowNumber}`,
    majorDimension: "ROWS",
    values: [[value]],
  }));
  const url = new URL(
    `/v4/spreadsheets/${encodeURIComponent(config.spreadsheetId)}/values:batchUpdate`,
    GOOGLE_SHEETS_API.valuesOrigin,
  );
  const response = await authorizedFetch(
    options.fetch,
    url.toString(),
    {
      method: "POST",
      headers: requestHeaders(accessToken),
      body: JSON.stringify({
        valueInputOption: "RAW",
        includeValuesInResponse: false,
        data,
      }),
      cache: "no-store",
      redirect: "error",
    },
    options.timeoutMs,
    (value) => {
      const parsed = BatchUpdateResponse.parse(value);
      if (
        parsed.spreadsheetId !== config.spreadsheetId ||
        parsed.totalUpdatedCells !== data.length ||
        parsed.responses.length !== data.length
      )
        throw new Error("Invalid batch update response.");
      const ranges = parsed.responses.map((entry, index) => {
        const actualRange = parseProviderRange(entry.updatedRange);
        if (
          (entry.spreadsheetId &&
            entry.spreadsheetId !== config.spreadsheetId) ||
          entry.updatedCells !== 1 ||
          entry.updatedRows !== 1 ||
          entry.updatedColumns !== 1 ||
          actualRange.sheetName !== config.sheetName ||
          actualRange.row !== rowNumber ||
          actualRange.startColumn !== actualRange.endColumn
        )
          throw new Error("Invalid updated cell.");
        const expected = parseProviderRange(data[index]!.range);
        if (actualRange.normalized !== expected.normalized)
          throw new Error("Unexpected updated cell.");
        return actualRange.normalized;
      });
      return ranges;
    },
  );
  const compactRanges = response.map((range) =>
    range.replace(/^'(.+)'!/, "$1!"),
  );
  return {
    kind: "sheet_row",
    spreadsheetId: config.spreadsheetId,
    sheetName: config.sheetName,
    range: `${config.sheetName}!${compactRanges
      .map((range) => range.slice(config.sheetName.length + 1))
      .join(",")}`,
    rowNumber,
  };
}

/**
 * Executes one catalog action against a connected Google Sheets resource.
 * Catalog targets must exactly match trusted connection configuration; they never
 * select a provider URL or a different resource.
 */
export async function executeGoogleSheetsAction(
  scope: OrgScope,
  integrationId: string,
  actionValue: string,
  input: unknown,
  executionOptions: GoogleSheetsExecutionOptions = {},
): Promise<GoogleSheetsActionResult> {
  if (actionValue !== "append_lead" && actionValue !== "update_lead")
    throw new GoogleSheetsActionError("invalid_action");
  const action = actionValue as GoogleSheetsAction;
  requireWriteMetadata(executionOptions.metadata);
  const parsed = parsedInput(action, input);
  const config = await loadConnection(scope, integrationId);
  if (
    parsed.spreadsheetId !== config.spreadsheetId ||
    parsed.sheetName !== config.sheetName
  )
    throw new GoogleSheetsActionError("invalid_input");
  // The owner's own columns take `row`, checked against the CURRENT columns; the old fixed fields take `lead`.
  let lead: Lead;
  if (config.columns) {
    const cells = parsed.row
      ? validateRow(config.columns, parsed.row, action === "update_lead")
      : undefined;
    if (!cells) throw new GoogleSheetsActionError("invalid_input");
    lead = cells;
  } else {
    if (!parsed.lead) throw new GoogleSheetsActionError("invalid_input");
    lead = mappedLead(config, parsed.lead);
  }
  const phoneKey = config.phoneKey;
  const phoneColumn = phoneKey ? config.mapping[phoneKey] : undefined;
  const givenPhone = phoneKey
    ? String((parsed.lead ?? parsed.row)?.[phoneKey] ?? "") || undefined
    : undefined;
  const options = {
    fetch: executionOptions.fetch ?? fetch,
    now: executionOptions.now ?? new Date(),
    timeoutMs: Math.min(
      Math.max(executionOptions.timeoutMs ?? 10_000, 100),
      30_000,
    ),
  };
  const phoneCall = executionOptions.channel === "phone";
  if (action === "update_lead" && phoneCall) {
    // The caller must never rewrite their phone cell, and a row can only be proven theirs by a phone column.
    if (phoneKey) delete lead[phoneKey];
    if (!Object.keys(lead).length)
      throw new GoogleSheetsActionError("invalid_input");
    if (!phoneColumn) throw new GoogleSheetsActionError("caller_unverifiable");
  }
  const accessToken = await validAccessToken(scope, integrationId, options);
  const matches = phoneColumn
    ? callerMatcher(scope.organizationId, executionOptions, givenPhone)
    : undefined;
  const rows = matches
    ? await findCallerRows(config, matches, accessToken, options)
    : [];
  let result: GoogleSheetsActionResult;
  if (action === "append_lead") {
    // The caller is already in the sheet: update their row with what was given instead of adding a duplicate.
    if (rows[0] === undefined) {
      // On a phone call only the caller's own number may be written, so the model cannot plant a row under
      // someone else's number.
      if (
        phoneCall &&
        phoneKey &&
        lead[phoneKey] !== undefined &&
        !matches?.(String(lead[phoneKey]))
      )
        delete lead[phoneKey];
      result = await appendLead(config, lead, accessToken, options);
    } else {
      // The row already holds the caller's number; a phone call must not be able to change it.
      const given = Object.fromEntries(
        Object.entries(lead).filter(
          ([field, value]) =>
            value !== "" &&
            !(executionOptions.channel === "phone" && field === phoneKey),
        ),
      ) as Lead;
      result = Object.keys(given).length
        ? await updateLead(config, rows[0], given, accessToken, options)
        : {
            kind: "sheet_row",
            spreadsheetId: config.spreadsheetId,
            sheetName: config.sheetName,
            range: `${config.sheetName}!${phoneColumn}${rows[0]}`,
            rowNumber: rows[0],
          };
      result.existingRow = true;
    }
  } else {
    let row = parsed.rowNumber;
    if (phoneColumn) {
      // With a phone column the row is always proven to be the caller's.
      if (row === undefined) {
        if (rows[0] === undefined)
          throw new GoogleSheetsActionError("row_not_found");
        row = rows[0];
      } else if (!rows.includes(row))
        throw new GoogleSheetsActionError("row_mismatch");
    } else if (row === undefined)
      throw new GoogleSheetsActionError("invalid_input");
    // shortcut: on a non-phone (rehearsal) session with no phone column mapped, nothing ties a row to anyone, so
    // the model's rowNumber is trusted as before; a phone call is refused above.
    result = await updateLead(config, row, lead, accessToken, options);
  }
  const output = getIntegrationAction(
    "google_sheets",
    action,
  ).outputSchema.schema.safeParse(result);
  if (!output.success) throw new GoogleSheetsActionError("write_unknown", true);
  return output.data as GoogleSheetsActionResult;
}
