import { z } from "zod";

import type {
  ActionSchema,
  IntegrationAction,
  IntegrationProvider,
  OfficialSource,
} from "@/server/integrations/types";
import type { EndpointResult } from "@/server/integrations/http";

// The model sends local wall-clock time in the action's timeZone. Any trailing Z or offset it adds is ignored
// (never trusted: the live bug booked 21:30 India time as 21:30 UTC).
const LOCAL_TIME =
  /^(\d{4}-\d\d-\d\dT\d\d:\d\d)(?::(\d\d))?(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/i;
/** "YYYY-MM-DDTHH:MM:SS" with any Z/offset dropped; the input unchanged when it is not a date-time. */
export function normalizeLocalTime(value: string) {
  const match = LOCAL_TIME.exec(value.trim());
  return match ? `${match[1]}:${match[2] ?? "00"}` : value;
}
const isLocalTime = (value: string) => {
  if (!LOCAL_TIME.test(value.trim())) return false;
  const local = normalizeLocalTime(value);
  const date = new Date(`${local}Z`);
  // The round trip rejects impossible dates such as 2026-02-30 or 25:00.
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === local
  );
};
const LocalTime = z
  .string()
  .trim()
  .max(40)
  .refine(isLocalTime, {
    message: "Use a local date and time like 2026-12-03T21:30:00.",
  })
  .describe(
    "Local time in timeZone, without Z or offset, e.g. 2026-12-03T21:30:00",
  );
const TimeZone = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(isIanaTimeZone, { message: "Use a valid IANA time zone." })
  .describe("IANA time zone the local times are in");

const customApiInput = z.record(z.string(), z.unknown());
const customApiOutput = z.strictObject({
  ok: z.boolean(),
  retryable: z.boolean().optional(),
  status: z.number().int().optional(),
  ms: z.number().int().nonnegative(),
  body: z.unknown().optional(),
  error: z.string().optional(),
}) satisfies z.ZodType<EndpointResult>;

function isIanaTimeZone(name: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return name.includes("/") || name === "UTC";
  } catch {
    return false;
  }
}

// endAt is optional where the business sets the length (create/reschedule): when sent it must still make sense.
const endsAfterStart = (value: { startAt: string; endAt?: string }) =>
  value.endAt === undefined ||
  normalizeLocalTime(value.endAt) > normalizeLocalTime(value.startAt);

const availabilityInput = z
  .strictObject({
    calendarId: z.string().trim().min(1).max(200),
    startAt: LocalTime,
    endAt: LocalTime,
    timeZone: TimeZone,
  })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });
const timeSlot = z
  .strictObject({ startAt: LocalTime, endAt: LocalTime })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });
const spokenSlot = z.strictObject({
  startAt: LocalTime,
  endAt: LocalTime,
  spoken: z.string().min(1).max(100),
});
const availabilityOutput = z.strictObject({
  kind: z.literal("availability"),
  timeZone: TimeZone,
  available: z.boolean(),
  slots: z.array(timeSlot).max(100),
  // Only when the requested time can't be booked: why, and the nearest open slots to offer instead.
  reason: z.enum(["busy", "outside_hours", "too_soon", "too_far"]).optional(),
  alternatives: z.array(spokenSlot).max(3).optional(),
});
const findFreeSlotsInput = z.strictObject({
  calendarId: z.string().trim().min(1).max(200),
  timeZone: TimeZone,
  date: z
    .string()
    .trim()
    .refine((value) => isLocalTime(`${value}T00:00`), {
      message: "Use a date like 2026-12-03.",
    })
    .optional()
    .describe("Local date YYYY-MM-DD to search from; defaults to today"),
  partOfDay: z
    .enum(["morning", "afternoon", "evening", "any"])
    .optional()
    .describe(
      "morning is before 12:00, afternoon 12:00-16:00, evening from 16:00",
    ),
  after: z
    .string()
    .trim()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 14:30.")
    .optional()
    .describe("Only slots starting at or after this local time, HH:MM"),
  limit: z.number().int().min(1).max(5).optional(),
});
const findFreeSlotsOutput = z.strictObject({
  kind: z.literal("free_slots"),
  timeZone: TimeZone,
  slots: z.array(spokenSlot).max(5),
  // Said when nothing was found, so the model can tell the caller how far it looked.
  note: z.string().max(300).optional(),
});

const eventInput = z
  .strictObject({
    calendarId: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(500),
    description: z.string().trim().max(4000).optional(),
    attendeeEmail: z.email().optional(),
    startAt: LocalTime,
    endAt: LocalTime.optional(),
    timeZone: TimeZone,
  })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });
const eventOutput = z
  .strictObject({
    kind: z.literal("calendar_event"),
    eventId: z.string().min(1).max(500),
    calendarId: z.string().min(1).max(200),
    timeZone: TimeZone,
    startAt: LocalTime,
    endAt: LocalTime,
  })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });

const eventTarget = {
  calendarId: z.string().trim().min(1).max(200),
  eventId: z.string().trim().min(1).max(500),
};
const listEventsInput = z
  .strictObject({
    calendarId: z.string().trim().min(1).max(200),
    startAt: LocalTime,
    endAt: LocalTime,
    timeZone: TimeZone,
  })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });
const listEventsOutput = z.strictObject({
  kind: z.literal("calendar_events"),
  timeZone: TimeZone,
  events: z
    .array(
      z.strictObject({
        eventId: z.string().min(1).max(500),
        summary: z.string().max(500),
        startAt: LocalTime,
        endAt: LocalTime,
      }),
    )
    .max(25),
});
const rescheduleEventInput = z
  .strictObject({
    ...eventTarget,
    startAt: LocalTime,
    endAt: LocalTime.optional(),
    timeZone: TimeZone,
  })
  .refine(endsAfterStart, {
    path: ["endAt"],
    message: "End time must be after start time.",
  });
const cancelEventInput = z.strictObject(eventTarget);
const cancelEventOutput = z.strictObject({
  kind: z.literal("calendar_event_cancelled"),
  eventId: z.string().min(1).max(500),
  calendarId: z.string().min(1).max(200),
});

const sheetLead = z.strictObject({
  firstName: z.string().trim().max(200).optional(),
  lastName: z.string().trim().min(1).max(200),
  email: z.email().optional(),
  phone: z.string().trim().max(80).optional(),
  company: z.string().trim().max(300).optional(),
  source: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(4000).optional(),
});
const sheetTarget = {
  spreadsheetId: z.string().trim().min(1).max(500),
  sheetName: z.string().trim().min(1).max(300),
};
// Two shapes: `lead` (connections set up with the fixed lead fields) or `row` (the owner's own columns, keyed by
// the column keys saved in the connection; checked against those columns at execution).
const sheetRow = z
  .record(z.string().max(60), z.union([z.string().max(2000), z.number()]))
  .refine((row) => Object.keys(row).length <= 60);
const oneShape = (value: { lead?: unknown; row?: unknown }) =>
  (value.lead === undefined) !== (value.row === undefined);
const appendLeadInput = z
  .strictObject({
    ...sheetTarget,
    lead: sheetLead.optional(),
    row: sheetRow.optional(),
  })
  .refine(oneShape, { message: "Provide the row to add." });
const updateLeadInput = z
  .strictObject({
    ...sheetTarget,
    // Optional: the caller's own row is found by their phone number; a row given here is checked against it.
    rowNumber: z.number().int().min(1).optional(),
    lead: sheetLead
      .partial()
      .refine((lead) => Object.keys(lead).length > 0, {
        message: "Provide at least one lead field to update.",
      })
      .optional(),
    row: sheetRow.optional(),
  })
  .refine(oneShape, { message: "Provide the values to update." });
const sheetRowOutput = z.strictObject({
  kind: z.literal("sheet_row"),
  spreadsheetId: z.string().min(1).max(500),
  sheetName: z.string().min(1).max(300),
  range: z.string().min(1).max(500),
  rowNumber: z.number().int().min(1).optional(),
  existingRow: z.boolean().optional(), // append_lead found the caller's row and updated it
});

const zohoLead = z.strictObject({
  firstName: z.string().trim().max(200).optional(),
  lastName: z.string().trim().min(1).max(200),
  email: z.email().optional(),
  phone: z.string().trim().max(80).optional(),
  company: z.string().trim().max(300).optional(),
  source: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(4000).optional(),
});
const createZohoLeadInput = z.strictObject({ lead: zohoLead });
const updateZohoLeadInput = z.strictObject({
  leadId: z.string().trim().min(1).max(200),
  lead: zohoLead.partial().refine((lead) => Object.keys(lead).length > 0, {
    message: "Provide at least one lead field to update.",
  }),
});
const zohoLeadOutput = z.strictObject({
  kind: z.literal("crm_lead"),
  leadId: z.string().min(1).max(200),
});

export const WHATSAPP_PHONE = /^\+[1-9]\d{7,14}$/;
export const WHATSAPP_TEMPLATE = /^[\w][\w .-]{0,199}$/;
export const WHATSAPP_LANGUAGE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
// templateName and languageCode are pinned in the connection settings; the model supplies the rest.
const whatsappInput = z.strictObject({
  to: z
    .string()
    .trim()
    .regex(WHATSAPP_PHONE, "Use the number in +countrycode format."),
  templateName: z.string().trim().regex(WHATSAPP_TEMPLATE),
  languageCode: z.string().trim().regex(WHATSAPP_LANGUAGE),
  bodyParams: z.array(z.string().trim().min(1).max(1024)).max(10),
  recipientName: z.string().trim().min(1).max(100).optional(),
});
const whatsappOutput = z.strictObject({
  kind: z.literal("whatsapp_message"),
  messageId: z.string().min(1).max(200).nullable(),
  to: z.string().max(20),
});

function schema(id: string, value: z.ZodType): ActionSchema {
  return Object.freeze({ id, schema: value });
}

function source(title: string, url: `https://${string}`): OfficialSource {
  return Object.freeze({ title, url });
}

function action(definition: IntegrationAction): IntegrationAction {
  return Object.freeze({
    ...definition,
    requiredScopes: Object.freeze([...definition.requiredScopes]),
  });
}

function provider(definition: IntegrationProvider): IntegrationProvider {
  return Object.freeze({
    ...definition,
    actions: Object.freeze([...definition.actions]),
  });
}

const customApiProvider = provider({
  id: "custom_api",
  name: "Custom API",
  description: "Call a customer-configured HTTP endpoint with trusted inputs.",
  category: "Custom API",
  authentication: "custom",
  actions: [
    action({
      id: "execute",
      providerId: "custom_api",
      name: "Execute API request",
      description: "Run an existing Custom API tool with its saved connection.",
      category: "Custom API",
      inputSchema: schema("custom_api.execute.input.v1", customApiInput),
      outputSchema: schema("custom_api.execute.output.v1", customApiOutput),
      requiredScopes: [],
      normalizedResult: "custom_api",
      access: "method_dependent",
      risk: "high",
      confirmationPolicy: "configured",
      idempotency: "method_dependent",
      implementationState: "implemented",
      officialSource: source(
        "IETF HTTP Semantics",
        "https://www.rfc-editor.org/rfc/rfc9110",
      ),
    }),
  ],
});

const googleCalendarProvider = provider({
  id: "google_calendar",
  name: "Google Calendar",
  description:
    "Check availability, book, look up, move and cancel appointments on your calendar.",
  category: "Calendar and Scheduling",
  authentication: "oauth",
  actions: [
    action({
      id: "check_availability",
      providerId: "google_calendar",
      name: "Check availability",
      description:
        "Check a calendar for conflicts in a requested time range. Pass startAt/endAt as local time in timeZone, without Z or offset. When the time can't be booked the answer gives a reason and open alternatives to offer.",
      category: "Calendar and Scheduling",
      inputSchema: schema(
        "google_calendar.check_availability.input.v1",
        availabilityInput,
      ),
      outputSchema: schema(
        "google_calendar.check_availability.output.v1",
        availabilityOutput,
      ),
      requiredScopes: [
        "https://www.googleapis.com/auth/calendar.events.freebusy",
      ],
      normalizedResult: "availability",
      access: "read",
      risk: "low",
      confirmationPolicy: "none",
      idempotency: "safe_read",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Freebusy query",
        "https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query",
      ),
    }),
    action({
      id: "find_free_slots",
      providerId: "google_calendar",
      name: "Find free slots",
      description:
        "List the next open appointment times (business hours, slot length and notice rules already applied). Use it when the caller asks what is available or the wanted time is taken. Optional: date (YYYY-MM-DD, default today), partOfDay, after (HH:MM), limit. Read the times back from `spoken`.",
      category: "Calendar and Scheduling",
      inputSchema: schema(
        "google_calendar.find_free_slots.input.v1",
        findFreeSlotsInput,
      ),
      outputSchema: schema(
        "google_calendar.find_free_slots.output.v1",
        findFreeSlotsOutput,
      ),
      requiredScopes: [
        "https://www.googleapis.com/auth/calendar.events.freebusy",
      ],
      normalizedResult: "free_slots",
      access: "read",
      risk: "low",
      confirmationPolicy: "none",
      idempotency: "safe_read",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Freebusy query",
        "https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query",
      ),
    }),
    action({
      id: "create_event",
      providerId: "google_calendar",
      name: "Create event",
      description:
        "Create one calendar event at startAt; its length is set by the business (endAt is ignored). attendeeEmail is optional: include it only when the caller gave an email, to send them an invite. Pass startAt as local time in timeZone, without Z or offset. If the time is taken the answer lists open times to offer.",
      category: "Calendar and Scheduling",
      inputSchema: schema("google_calendar.create_event.input.v1", eventInput),
      outputSchema: schema(
        "google_calendar.create_event.output.v1",
        eventOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/calendar.events"],
      normalizedResult: "calendar_event",
      access: "write",
      risk: "medium",
      confirmationPolicy: "none",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Events insert",
        "https://developers.google.com/workspace/calendar/api/v3/reference/events/insert",
      ),
    }),
    action({
      id: "list_events",
      providerId: "google_calendar",
      name: "Retrieve appointments",
      description:
        "List this caller's own upcoming appointments that this agent booked, in a time range. Other people's events are never shown. Pass startAt/endAt as local time in timeZone, without Z or offset.",
      category: "Calendar and Scheduling",
      inputSchema: schema(
        "google_calendar.list_events.input.v1",
        listEventsInput,
      ),
      outputSchema: schema(
        "google_calendar.list_events.output.v1",
        listEventsOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/calendar.events"],
      normalizedResult: "calendar_events",
      access: "read",
      risk: "low",
      confirmationPolicy: "none",
      idempotency: "safe_read",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Events list",
        "https://developers.google.com/workspace/calendar/api/v3/reference/events/list",
      ),
    }),
    action({
      id: "reschedule_event",
      providerId: "google_calendar",
      name: "Reschedule appointment",
      description:
        "Move one of this caller's own appointments (use its eventId from Retrieve appointments) to a new startAt; its length is set by the business (endAt is ignored). Pass startAt as local time in timeZone, without Z or offset.",
      category: "Calendar and Scheduling",
      inputSchema: schema(
        "google_calendar.reschedule_event.input.v1",
        rescheduleEventInput,
      ),
      outputSchema: schema(
        "google_calendar.reschedule_event.output.v1",
        eventOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/calendar.events"],
      normalizedResult: "calendar_event",
      access: "write",
      risk: "medium",
      confirmationPolicy: "caller_confirmation",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Events patch",
        "https://developers.google.com/workspace/calendar/api/v3/reference/events/patch",
      ),
    }),
    action({
      id: "cancel_event",
      providerId: "google_calendar",
      name: "Cancel appointment",
      description:
        "Cancel one of this caller's own appointments (use its eventId from Retrieve appointments).",
      category: "Calendar and Scheduling",
      inputSchema: schema(
        "google_calendar.cancel_event.input.v1",
        cancelEventInput,
      ),
      outputSchema: schema(
        "google_calendar.cancel_event.output.v1",
        cancelEventOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/calendar.events"],
      normalizedResult: "calendar_event_cancelled",
      access: "write",
      risk: "medium",
      confirmationPolicy: "caller_confirmation",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Google Calendar API Events delete",
        "https://developers.google.com/workspace/calendar/api/v3/reference/events/delete",
      ),
    }),
  ],
});

const googleSheetsProvider = provider({
  id: "google_sheets",
  name: "Google Sheets",
  description: "Add and update rows in your own connected spreadsheet.",
  category: "CRM and Lead Management",
  authentication: "oauth",
  actions: [
    action({
      id: "append_lead",
      providerId: "google_sheets",
      name: "Add a row",
      description:
        "Save the caller's details as a row in your spreadsheet. A caller already in the sheet has their row updated, not duplicated.",
      category: "CRM and Lead Management",
      inputSchema: schema(
        "google_sheets.append_lead.input.v1",
        appendLeadInput,
      ),
      outputSchema: schema(
        "google_sheets.append_lead.output.v1",
        sheetRowOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/spreadsheets"],
      normalizedResult: "sheet_row",
      access: "write",
      risk: "medium",
      confirmationPolicy: "none",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Google Sheets API Values append",
        "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/append",
      ),
    }),
    action({
      id: "update_lead",
      providerId: "google_sheets",
      name: "Update the caller's row",
      description:
        "Update this caller's own spreadsheet row. Leave rowNumber out: the row is found by the caller's phone number.",
      category: "CRM and Lead Management",
      inputSchema: schema(
        "google_sheets.update_lead.input.v1",
        updateLeadInput,
      ),
      outputSchema: schema(
        "google_sheets.update_lead.output.v1",
        sheetRowOutput,
      ),
      requiredScopes: ["https://www.googleapis.com/auth/spreadsheets"],
      normalizedResult: "sheet_row",
      access: "write",
      risk: "medium",
      confirmationPolicy: "none",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Google Sheets API Values update",
        "https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update",
      ),
    }),
  ],
});

const zohoCrmProvider = provider({
  id: "zoho_crm",
  name: "Zoho CRM",
  description: "Create and update leads in Zoho CRM.",
  category: "CRM and Lead Management",
  authentication: "oauth",
  actions: [
    action({
      id: "create_lead",
      providerId: "zoho_crm",
      name: "Create lead",
      description: "Create a lead in Zoho CRM.",
      category: "CRM and Lead Management",
      inputSchema: schema("zoho_crm.create_lead.input.v1", createZohoLeadInput),
      outputSchema: schema("zoho_crm.create_lead.output.v1", zohoLeadOutput),
      requiredScopes: ["ZohoCRM.modules.leads.CREATE"],
      normalizedResult: "crm_lead",
      access: "write",
      risk: "medium",
      confirmationPolicy: "none",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Zoho CRM API Insert records",
        "https://www.zoho.com/crm/developer/docs/api/v8/insert-records.html",
      ),
    }),
    action({
      id: "update_lead",
      providerId: "zoho_crm",
      name: "Update lead",
      description: "Update an identified lead in Zoho CRM.",
      category: "CRM and Lead Management",
      inputSchema: schema("zoho_crm.update_lead.input.v1", updateZohoLeadInput),
      outputSchema: schema("zoho_crm.update_lead.output.v1", zohoLeadOutput),
      requiredScopes: ["ZohoCRM.modules.leads.UPDATE"],
      normalizedResult: "crm_lead",
      access: "write",
      risk: "medium",
      confirmationPolicy: "none",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "Zoho CRM API Update records",
        "https://www.zoho.com/crm/developer/docs/api/v8/update-records.html",
      ),
    }),
  ],
});

const whatsappProvider = provider({
  id: "whatsapp",
  name: "WhatsApp",
  description:
    "Send an approved WhatsApp template message through Meta, Interakt, AiSensy or your own provider.",
  category: "Messaging",
  authentication: "api_token",
  actions: [
    action({
      id: "send_template",
      providerId: "whatsapp",
      name: "Send WhatsApp template",
      description:
        "Send one pre-approved WhatsApp template message to a caller who agreed to receive it. Success means accepted by the provider, not delivered.",
      category: "Messaging",
      inputSchema: schema("whatsapp.send_template.input.v1", whatsappInput),
      outputSchema: schema("whatsapp.send_template.output.v1", whatsappOutput),
      requiredScopes: [],
      normalizedResult: "whatsapp_message",
      access: "write",
      risk: "high",
      confirmationPolicy: "caller_confirmation",
      idempotency: "application_key",
      implementationState: "implemented",
      officialSource: source(
        "WhatsApp Cloud API messages",
        "https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages",
      ),
    }),
  ],
});

export const integrationCatalog: readonly IntegrationProvider[] = Object.freeze(
  [
    customApiProvider,
    googleCalendarProvider,
    googleSheetsProvider,
    zohoCrmProvider,
    whatsappProvider,
  ],
);

export function getIntegrationProvider(
  providerId: string,
): IntegrationProvider {
  const provider = integrationCatalog.find((entry) => entry.id === providerId);
  if (!provider)
    throw new Error(`Unknown integration provider "${providerId}".`);
  return provider;
}

export function getIntegrationAction(
  providerId: string,
  actionId: string,
): IntegrationAction {
  const provider = getIntegrationProvider(providerId);
  const action = provider.actions.find((entry) => entry.id === actionId);
  if (!action)
    throw new Error(`Unknown integration action "${providerId}.${actionId}".`);
  return action;
}
