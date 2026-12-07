import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { integrationCredentials, integrations } from "@/db/schema";
import { audit } from "@/server/agents/agents";
import {
  credentialsConfigured,
  sealSecret,
} from "@/server/integrations/secrets";
import {
  verifyMetaNumber,
  whatsappSettingsAreValid,
  whatsappSettingsProblem,
  WHATSAPP_SECRET,
} from "@/server/integrations/providers/whatsapp";
import {
  WHATSAPP_LANGUAGE,
  WHATSAPP_TEMPLATE,
} from "@/server/integrations/catalog";
import { BookingRules } from "@/server/integrations/providers/google-calendar";
import {
  googleSheetsConnectionSettingsAreValid,
  missingRequiredSheetFields,
} from "@/server/integrations/providers/google-sheets";
import {
  cleanLabel,
  COLUMN_TYPES,
  type ColumnConfig,
  keyFromHeader,
  letterNumber,
  MAX_COLUMNS,
  parseColumnConfig,
} from "@/server/integrations/providers/google-sheets-columns";
import { parseSpreadsheetRef } from "@/server/integrations/providers/google-sheets-setup";
import { type OrgScope, withOrg } from "@/server/tenancy";
import { canManage } from "@/server/workspace";

// Provider targets (which calendar, which sheet) a manager saves after OAuth. Always tenant-scoped via withOrg.

export const SHEET_LEAD_FIELDS = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "company",
  "source",
  "notes",
] as const;

const CalendarInput = z.strictObject({
  calendarId: z.string().trim().min(1, "Enter the calendar ID.").max(500),
  // Omitted: keep the saved rules (or the defaults).
  bookingRules: BookingRules.optional(),
});
const SheetsInput = z.strictObject({
  spreadsheetId: z.string().trim().min(1, "Enter the spreadsheet ID.").max(500),
  sheetName: z.string().trim().min(1, "Enter the sheet name.").max(300),
  range: z.string().trim().max(500).optional(),
  mapping: z.partialRecord(z.enum(SHEET_LEAD_FIELDS), z.string().trim().max(3)),
});

// The owner's own sheet: a link (or ID), a tab, the header row and one entry per column to fill.
const SheetsColumnsInput = z.strictObject({
  spreadsheetId: z
    .string()
    .trim()
    .min(1, "Paste the spreadsheet's link.")
    .max(1000),
  sheetName: z.string().trim().min(1, "Choose the sheet (tab).").max(300),
  headerRow: z.number().int().min(1).max(1000),
  columns: z
    .array(
      z.strictObject({
        letter: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{1,3}$/),
        header: z.string().max(200),
        description: z.string().max(400),
        type: z.enum(COLUMN_TYPES),
        required: z.boolean(),
        callerPhone: z.boolean().optional(),
      }),
    )
    .max(MAX_COLUMNS),
});

const MANAGERS_ONLY = "Only the workspace's owners and admins can change this.";

type Settings = Record<string, string | number | boolean | null>;

/** True once the connection can actually run: connected, an account, and a usable target. */
export function integrationSetupComplete(c: {
  provider: string;
  connectionStatus: string;
  providerAccountId: string | null;
  connectionSettings: Settings;
}) {
  if (c.connectionStatus !== "connected" || !c.providerAccountId) return false;
  if (c.provider === "google_calendar")
    return CalendarInput.safeParse({
      calendarId: c.connectionSettings.calendarId,
    }).success;
  if (c.provider === "google_sheets")
    return googleSheetsConnectionSettingsAreValid(c.connectionSettings);
  if (c.provider === "whatsapp")
    return whatsappSettingsAreValid(c.connectionSettings);
  return c.provider === "zoho_crm"; // trusted server config set at OAuth completion
}

export type ConnectionHealth =
  | "not_connected"
  | "needs_setup"
  | "ready"
  | "disconnected"
  | "needs_reconnect"
  | "error";

/**
 * The one status every surface (Integrations, an agent's Actions, approval, the runtime) agrees on. The runtime
 * and approval re-check the same fields, so anything other than "ready" can't run an action.
 */
export function connectionHealth(
  c:
    | {
        provider: string;
        connectionStatus: string;
        providerAccountId: string | null;
        connectionSettings: Settings;
      }
    | undefined,
): ConnectionHealth {
  if (!c) return "not_connected";
  if (c.connectionStatus === "connected")
    return integrationSetupComplete(c) ? "ready" : "needs_setup";
  if (c.connectionStatus === "needs_reconnect") return "needs_reconnect";
  if (c.connectionStatus === "error") return "error";
  return "disconnected";
}

export const HEALTH_LABEL: Record<ConnectionHealth, string> = {
  not_connected: "Not connected",
  needs_setup: "Setup incomplete",
  ready: "Connected",
  disconnected: "Disconnected",
  needs_reconnect: "Needs reconnect",
  error: "Connection error",
};

const Text = (message: string, max = 500) =>
  z.string().trim().min(1, message).max(max);
const WhatsAppCommon = {
  secret: z
    .string()
    .trim()
    .regex(WHATSAPP_SECRET, "Enter the key or token exactly as given."),
  templateName: z
    .string()
    .trim()
    .regex(WHATSAPP_TEMPLATE, "Enter the approved template name."),
  languageCode: z
    .string()
    .trim()
    .regex(WHATSAPP_LANGUAGE, "Use a language code like en or en_US."),
  optInAttested: z.literal(true, {
    error:
      "Confirm that every recipient has agreed to receive WhatsApp messages.",
  }),
  maxPerHour: z.coerce.number().int().min(1).max(1000).default(100),
};
const WhatsAppInput = z.discriminatedUnion("backend", [
  z.strictObject({
    backend: z.literal("meta"),
    phoneNumberId: Text("Enter the Phone Number ID.", 30),
    ...WhatsAppCommon,
  }),
  z.strictObject({ backend: z.literal("interakt"), ...WhatsAppCommon }),
  z.strictObject({ backend: z.literal("aisensy"), ...WhatsAppCommon }),
  z.strictObject({
    backend: z.literal("custom"),
    customUrl: Text("Enter the https address."),
    customAuth: z.enum(["bearer", "header", "body"]),
    customAuthName: z.string().trim().max(64).optional(),
    customBody: Text("Enter the JSON body.", 4000),
    customMessageIdPath: z.string().trim().max(100).optional(),
    ...WhatsAppCommon,
  }),
]);

/**
 * Manager-only. Saves (or replaces) the workspace's WhatsApp connection: validates it, seals the key/token, and
 * creates nothing if anything fails. The key is never returned, logged or audited.
 */
export async function connectWhatsApp(
  scope: OrgScope,
  input: unknown,
): Promise<{ error?: string; saved?: true }> {
  if (!canManage(scope)) return { error: MANAGERS_ONLY };
  const parsed = WhatsAppInput.safeParse(input);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { secret, ...fields } = parsed.data;
  const settings: Settings = {
    ...fields,
    customAuthName:
      fields.backend === "custom" ? fields.customAuthName || null : null,
    customMessageIdPath:
      fields.backend === "custom" ? fields.customMessageIdPath || null : null,
  } as Settings;
  for (const key of Object.keys(settings))
    if (settings[key] === null) delete settings[key];
  const problem = whatsappSettingsProblem(settings);
  if (problem) return { error: problem };
  if (!credentialsConfigured())
    return { error: "Saving credentials isn't available right now." };

  let account =
    fields.backend === "custom"
      ? new URL(fields.customUrl).host
      : fields.backend;
  if (fields.backend === "meta") {
    const checked = await verifyMetaNumber(secret, fields.phoneNumberId);
    if ("error" in checked) return { error: checked.error };
    settings.displayName = checked.name;
    account = fields.phoneNumberId;
  }
  await withOrg(scope.organizationId, async (tx) => {
    const [existing] = await tx
      .select({ id: integrations.id })
      .from(integrations)
      .where(eq(integrations.provider, "whatsapp"));
    const id = existing?.id ?? crypto.randomUUID();
    const row = {
      connectionStatus: "connected" as const,
      providerAccountId: account,
      connectionSettings: settings,
      connectionErrorCode: null,
      lastConnectionCheckAt: new Date(),
      updatedAt: new Date(),
    };
    if (existing)
      await tx.update(integrations).set(row).where(eq(integrations.id, id));
    else
      await tx.insert(integrations).values({
        id,
        organizationId: scope.organizationId,
        name: "WhatsApp",
        provider: "whatsapp",
        method: "POST",
        url: "https://whatsapp.invalid",
        auth: "none",
        createdBy: scope.userId,
        ...row,
      });
    const credential = {
      secret: sealSecret(secret, id),
      credentialKind: "static_token" as const,
      credentialState: "ready" as const,
      updatedAt: new Date(),
    };
    await tx
      .insert(integrationCredentials)
      .values({
        integrationId: id,
        organizationId: scope.organizationId,
        ...credential,
      })
      .onConflictDoUpdate({
        target: integrationCredentials.integrationId,
        set: credential,
      });
    await audit(
      tx,
      scope,
      "integration.connected",
      id,
      { provider: "whatsapp", backend: fields.backend },
      "integration",
    );
  });
  return { saved: true };
}

export async function saveConnectionSettings(
  scope: OrgScope,
  integrationId: string,
  input: unknown,
): Promise<{ error?: string; saved?: true }> {
  if (!canManage(scope)) return { error: MANAGERS_ONLY };
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .select({
        provider: integrations.provider,
        settings: integrations.connectionSettings,
      })
      .from(integrations)
      .where(eq(integrations.id, integrationId));
    if (!row) return { error: "This connection doesn't exist." };

    let next: Settings;
    if (row.provider === "google_calendar") {
      const parsed = CalendarInput.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
          error:
            issue?.path[0] === "bookingRules"
              ? "Check the booking hours and numbers: closing must be after opening, and each number must be in range."
              : (issue?.message ?? "Check the form."),
        };
      }
      next = {
        ...row.settings,
        calendarId: parsed.data.calendarId,
        ...(parsed.data.bookingRules
          ? { bookingRules: JSON.stringify(parsed.data.bookingRules) }
          : {}),
      };
    } else if (row.provider === "google_sheets") {
      const dynamic = SheetsColumnsInput.safeParse(input);
      if (dynamic.success) {
        const spreadsheetId = parseSpreadsheetRef(dynamic.data.spreadsheetId);
        if (!spreadsheetId)
          return { error: "Paste the spreadsheet's link (or its ID)." };
        const before = parseColumnConfig(row.settings.columnConfig);
        const taken = new Set<string>();
        const picked = dynamic.data.columns.filter((c) =>
          cleanLabel(c.header, 80),
        );
        const columns: ColumnConfig["columns"] = picked.map((c) => {
          const header = cleanLabel(c.header, 80);
          // A column that is unchanged keeps its key, so agents already set up keep working.
          const same = before?.columns.find(
            (old) =>
              old.letter === c.letter.toUpperCase() && old.header === header,
          );
          const key =
            same && !taken.has(same.key)
              ? (taken.add(same.key), same.key)
              : keyFromHeader(header, c.letter, taken);
          return {
            key,
            letter: c.letter.toUpperCase(),
            header,
            description: cleanLabel(c.description, 200) || header,
            type: c.type,
            required: c.required,
            ...(c.callerPhone ? { callerPhone: true } : {}),
          };
        });
        const config = { headerRow: dynamic.data.headerRow, columns };
        const last = Math.max(0, ...columns.map((c) => letterNumber(c.letter)));
        const { columnMapping: _old, ...kept } = row.settings;
        void _old;
        next = {
          ...kept,
          spreadsheetId,
          sheetName: dynamic.data.sheetName,
          range: `A:${columnLetter(last)}`,
          columnConfig: JSON.stringify(config),
        };
        if (!columns.length)
          return { error: "Choose at least one column for the agent to fill." };
        if (columns.some((c) => c.callerPhone && c.type !== "phone"))
          return {
            error: "The caller's phone column must have the type Phone.",
          };
        if (
          columns.filter((c) => c.callerPhone).length > 1 ||
          !googleSheetsConnectionSettingsAreValid(next)
        )
          return {
            error:
              "Check the columns: each column letter once, and only one caller's phone number.",
          };
        await tx
          .update(integrations)
          .set({ connectionSettings: next, updatedAt: new Date() })
          .where(eq(integrations.id, integrationId));
        await audit(
          tx,
          scope,
          "integration.configured",
          integrationId,
          { provider: row.provider },
          "integration",
        );
        return { saved: true as const };
      }
      const parsed = SheetsInput.safeParse(input);
      if (!parsed.success)
        return { error: parsed.error.issues[0]?.message ?? "Check the form." };
      const mapping = Object.fromEntries(
        Object.entries(parsed.data.mapping).filter(([, col]) => col),
      );
      next = {
        ...row.settings,
        spreadsheetId: parsed.data.spreadsheetId,
        sheetName: parsed.data.sheetName,
        range: parsed.data.range || "A:Z",
        columnMapping: JSON.stringify(mapping),
      };
      const missing = missingRequiredSheetFields(mapping);
      if (missing.length)
        return {
          // "lastName" -> "Last name", matching the form's labels.
          error: `Enter a column for ${missing
            .map((f) => f.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`))
            .map((f) => f[0]!.toUpperCase() + f.slice(1))
            .join(", ")}: every lead needs it.`,
        };
      if (!googleSheetsConnectionSettingsAreValid(next))
        return {
          error:
            "Check the sheet details: map at least one field to a different column (like A or B) inside the range.",
        };
    } else return { error: "This service needs no extra setup." };

    await tx
      .update(integrations)
      .set({ connectionSettings: next, updatedAt: new Date() })
      .where(eq(integrations.id, integrationId));
    await audit(
      tx,
      scope,
      "integration.configured",
      integrationId,
      { provider: row.provider },
      "integration",
    );
    return { saved: true as const };
  });
}

function columnLetter(n: number) {
  let out = "";
  for (; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out || "A";
}

/** Stops all future execution at once; history and the row stay. */
export async function disconnectIntegration(
  scope: OrgScope,
  integrationId: string,
): Promise<{ error?: string; done?: true }> {
  if (!canManage(scope)) return { error: MANAGERS_ONLY };
  return withOrg(scope.organizationId, async (tx) => {
    const [row] = await tx
      .update(integrations)
      .set({ connectionStatus: "disconnected", updatedAt: new Date() })
      .where(
        and(
          eq(integrations.id, integrationId),
          // Custom APIs are removed by deleting them, not here.
          ne(integrations.provider, "custom_api"),
          ne(integrations.connectionStatus, "disconnected"),
        ),
      )
      .returning({ provider: integrations.provider });
    if (!row) return { error: "This connection can't be disconnected." };
    await tx
      .update(integrationCredentials)
      .set({ credentialState: "revoked", updatedAt: new Date() })
      .where(eq(integrationCredentials.integrationId, integrationId));
    await audit(
      tx,
      scope,
      "integration.disconnected",
      integrationId,
      { provider: row.provider },
      "integration",
    );
    return { done: true as const };
  });
}
