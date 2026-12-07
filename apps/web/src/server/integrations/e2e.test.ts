// End-to-end integration flows with every provider SIMULATED (no real network, no paid API).
// Real code paths against PGlite: workspace credentials -> OAuth/key save -> target settings -> draft assignment
// (connectTools) -> approveAgent -> executeCoordinatedTool -> listExecutions. Only global fetch (Google, Zoho, runtime
// health) and the http.callEndpoint transport (WhatsApp, Custom API) are faked.
//
// Already covered elsewhere and not repeated here: OAuth state/PKCE/forgery/cross-tenant (oauth.test.ts,
// providers/google.test.ts, providers/zoho.test.ts), Google route handlers (providers/google.test.ts), adapter request
// shapes and bounded bodies (providers/google-*.test.ts, zoho-crm.test.ts), grant revocation/lock/concurrency
// (execute.test.ts), WhatsApp request shapes per backend and SSRF (whatsapp.test.ts).
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec, Tool } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  calls,
  integrationExecutions,
  integrations,
  users,
} from "@/db/schema";
import { createAgent, getAgent } from "@/server/agents/agents";
import { approveAgent } from "@/server/agents/approval";
import { getCall, summarize } from "@/server/calls/calls";
import {
  attachIntegration,
  connectTools,
  listAgentServices,
  listAssignableNativeActions,
  setIntegrationActions,
  setToolRole,
} from "@/server/agents/tools";
import { executeCoordinatedTool } from "@/server/integrations/execute";
import { listExecutions } from "@/server/integrations/history";
import * as http from "@/server/integrations/http";
import {
  executeTool,
  listIntegrations,
  saveIntegration,
} from "@/server/integrations/integrations";
import { saveOAuthClient } from "@/server/integrations/oauth-clients";
import {
  completeGoogleIntegrationOAuth,
  startGoogleIntegrationOAuth,
} from "@/server/integrations/providers/google";
import {
  completeZohoOAuth,
  startZohoOAuth,
} from "@/server/integrations/providers/zoho";
import {
  connectWhatsApp,
  disconnectIntegration,
  saveConnectionSettings,
} from "@/server/integrations/setup";
import { startingOrganization } from "@/server/organizations";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Regression: runs on PGlite's single connection with the real withOrg, so a provider adapter that opens its own
// transaction while dispatch still holds one (the grant lock) hangs these tests instead of passing.
vi.mock("@/server/integrations/http", async (original) => ({
  ...(await original<typeof import("@/server/integrations/http")>()),
  callEndpoint: vi.fn(),
}));
const callEndpoint = vi.mocked(http.callEndpoint);

const RUNTIME = "http://localhost:7999";
const APP = "https://app.example.test";
const GOOGLE_CB = `${APP}/api/integrations/google/callback`;
const ZOHO_CB = `${APP}/api/integrations/zoho/callback`;
const ZOHO_ACCOUNTS = "https://accounts.zoho.in";
const ZOHO_API = "https://www.zohoapis.in";
const CAL_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events.freebusy",
  "https://www.googleapis.com/auth/calendar.events",
  "openid",
  "email",
];
const SHEETS_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "openid",
  "email",
];

// Every one of these must never appear in a result, history row, stored row or log line.
const SECRETS = [
  "ACCESS-TOKEN-SECRET",
  "REFRESH-TOKEN-SECRET",
  "CLIENT-SECRET-VALUE",
  "AUTH-CODE-VALUE",
  "WA-KEY-1234567890",
  "CUSTOM-BEARER-SECRET",
];

// ---- simulated network -------------------------------------------------------------------------------------------

type Seen = { url: string; method: string; body: string; auth?: string };
let seen: Seen[];
let override:
  ((s: Seen) => Response | Promise<Response> | undefined) | undefined;
let grantedScopes: string[];
let logs: string[];
let phoneColumn: string[][]; // the sheet's phone cells, one array per row (what the caller look-up reads)

const body = (s: Seen) => (s.body ? JSON.parse(s.body) : {});

function providerRoute(s: Seen): Response {
  const u = new URL(s.url);
  if (s.url === `${RUNTIME}/health`) return Response.json({ ok: true });
  if (s.url === "https://oauth2.googleapis.com/token")
    return Response.json({
      access_token: SECRETS[0],
      refresh_token: SECRETS[1],
      expires_in: 3600,
      scope: grantedScopes.join(" "),
      token_type: "Bearer",
    });
  if (s.url === "https://openidconnect.googleapis.com/v1/userinfo")
    return Response.json({
      sub: "google-acct-1",
      email: "owner@example.com",
      email_verified: true,
    });
  if (u.pathname === "/calendar/v3/freeBusy")
    return Response.json({
      calendars: { primary: { busy: [] } },
      timeMin: body(s).timeMin,
      timeMax: body(s).timeMax,
    });
  if (u.pathname.endsWith("/events") && s.method === "POST") {
    const b = body(s);
    // Like Google: the stored event comes back with an offset (every test here books in Asia/Kolkata).
    const stored = (t: { dateTime: string }) => ({
      dateTime: `${t.dateTime}+05:30`,
    });
    return Response.json({
      id: b.id,
      start: stored(b.start),
      end: stored(b.end),
    });
  }
  if (s.method === "GET" && u.pathname.includes("/values/"))
    return Response.json({ majorDimension: "ROWS", values: phoneColumn });
  if (u.pathname.includes("/values/") && u.pathname.endsWith(":append"))
    return Response.json({
      spreadsheetId: "sheet-1",
      updates: {
        spreadsheetId: "sheet-1",
        updatedRange: "Leads!A5:G5",
        updatedRows: 1,
        updatedColumns: 7,
        updatedCells: 7,
      },
    });
  if (u.pathname.endsWith("/values:batchUpdate")) {
    const data: { range: string }[] = body(s).data;
    return Response.json({
      spreadsheetId: "sheet-1",
      totalUpdatedRows: 1,
      totalUpdatedColumns: data.length,
      totalUpdatedCells: data.length,
      totalUpdatedSheets: 1,
      responses: data.map((entry) => ({
        spreadsheetId: "sheet-1",
        updatedRange: entry.range.replace("'Leads'", "Leads"),
        updatedRows: 1,
        updatedColumns: 1,
        updatedCells: 1,
      })),
    });
  }
  if (s.url === `${ZOHO_ACCOUNTS}/oauth/v2/token`)
    return Response.json({
      access_token: SECRETS[0],
      refresh_token: SECRETS[1],
      token_type: "Bearer",
      expires_in: 3600,
      api_domain: ZOHO_API,
    });
  if (s.url === `${ZOHO_API}/crm/v8/org`)
    return Response.json({ org: [{ id: "zoho-org-9" }] });
  if (u.pathname.startsWith("/crm/v8/Leads"))
    return Response.json(
      {
        data: [
          {
            code: "SUCCESS",
            details: { id: "5550001" },
            message: "ok",
            status: "success",
          },
        ],
      },
      { status: s.method === "POST" ? 201 : 200 },
    );
  throw new Error(`unexpected request ${s.method} ${s.url}`);
}

beforeEach(() => {
  phoneColumn = [];
  seen = [];
  override = undefined;
  logs = [];
  grantedScopes = CAL_SCOPES;
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("BETTER_AUTH_URL", APP);
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_ID", "platform-client-id");
  vi.stubEnv("GOOGLE_INTEGRATION_CLIENT_SECRET", SECRETS[2]);
  // Pinned: an empty value would fall back to the developer's repo-root .env (env() reads it too).
  vi.stubEnv("GOOGLE_INTEGRATION_REDIRECT_URI", GOOGLE_CB);
  vi.stubEnv("RUNTIME_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("RUNTIME_URL", RUNTIME);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const s: Seen = {
        url: String(input instanceof Request ? input.url : input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string" ? init.body : String(init?.body ?? ""),
        auth: headers.get("authorization") ?? undefined,
      };
      seen.push(s);
      return (await override?.(s)) ?? providerRoute(s);
    }),
  );
  for (const level of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      logs.push(
        args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "),
      );
    });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

const providerCalls = () => seen.filter((s) => !s.url.startsWith(RUNTIME));
const writes = (match: (s: Seen) => boolean) => providerCalls().filter(match);

// ---- world builders ----------------------------------------------------------------------------------------------

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

async function newScope(role = "owner"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)), role };
}

const customOf = new Map<string, string>();
const gasConnections = (agentId: string) =>
  Object.fromEntries(
    gasSpec().tools.map((t) => [t.id, customOf.get(agentId)!]),
  );

/** An agent ready for review whose original gas tools run on a no-auth Custom API (the flow needs them). */
async function readyAgent(scope: OrgScope, spec: AgentSpec = gasSpec()) {
  const agentId = await createAgent(scope);
  await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .update(agents)
      .set({ status: "READY_FOR_REVIEW" })
      .where(eq(agents.id, agentId))
      .returning();
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
  });
  const base = await saveIntegration(scope, undefined, {
    name: "Base",
    method: "GET",
    url: "https://base.example.in/api",
    auth: "none",
  });
  if (!("id" in base)) throw new Error(base.error);
  customOf.set(agentId, base.id);
  expect(
    await connectTools(scope, agentId, gasConnections(agentId)),
  ).not.toHaveProperty("error");
  return agentId;
}

async function sessionFor(scope: OrgScope, agentId: string): Promise<Session> {
  const found = (await getAgent(scope, agentId))!;
  const version = found.agent.deployedVersionId!;
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version,
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  await withOrg(scope.organizationId, (tx) =>
    tx.insert(calls).values({
      id: session.sid,
      organizationId: scope.organizationId,
      agentId,
      versionId: version,
      mode: "voice",
    }),
  );
  return session;
}

async function approvedTools(scope: OrgScope, agentId: string) {
  const found = (await getAgent(scope, agentId))!;
  return found.versions.find((v) => v.id === found.agent.deployedVersionId)!
    .spec!.tools;
}

type Native = "google_calendar" | "google_sheets" | "zoho_crm";
const SHEET_SETTINGS = {
  spreadsheetId: "sheet-1",
  sheetName: "Leads",
  range: "Leads!A:G",
  mapping: {
    firstName: "A",
    lastName: "B",
    email: "C",
    phone: "D",
    company: "E",
    source: "F",
    notes: "G",
  },
};

/** Platform Google client (env) or Zoho workspace client -> OAuth start/callback (faked token endpoint) -> target settings. */
async function connectNative(provider: Native, scope?: OrgScope) {
  scope ??= await newScope();
  if (provider === "zoho_crm") {
    const saved = await saveOAuthClient(scope, provider, {
      clientId: "client-id-1",
      clientSecret: SECRETS[2],
      region: "in",
    });
    expect(saved).toEqual({ saved: true });
    const state = new URL(await startZohoOAuth(scope)).searchParams.get(
      "state",
    )!;
    await completeZohoOAuth(
      scope,
      `${ZOHO_CB}?code=${SECRETS[3]}&state=${state}&location=in&accounts-server=${encodeURIComponent(ZOHO_ACCOUNTS)}`,
    );
  } else {
    grantedScopes = provider === "google_calendar" ? CAL_SCOPES : SHEETS_SCOPES;
    const state = new URL(
      await startGoogleIntegrationOAuth(scope, provider),
    ).searchParams.get("state")!;
    await completeGoogleIntegrationOAuth(
      scope,
      `${GOOGLE_CB}?code=${SECRETS[3]}&state=${state}`,
    );
  }
  const [row] = (await listIntegrations(scope)).filter(
    (i) => i.provider === provider,
  );
  expect(row).toMatchObject({ connectionStatus: "connected" });
  return { scope, row: row! };
}

/** Full chain through approval. `setup` false stops before target settings are saved. */
async function nativeWorld(
  provider: Native,
  actions: string[],
  beforeApproval?: (scope: OrgScope, agentId: string) => Promise<void>,
) {
  const { scope, row } = await connectNative(provider);
  const offered = () =>
    listAssignableNativeActions(scope).then((l) =>
      l.filter((a) => a.connectionId === row.id),
    );
  if (provider === "google_calendar" || provider === "google_sheets") {
    // OAuth alone must not make actions assignable: the target is still missing.
    expect(await offered()).toEqual([]);
    const saved = await saveConnectionSettings(
      scope,
      row.id,
      provider === "google_calendar"
        ? { calendarId: "primary" }
        : SHEET_SETTINGS,
    );
    expect(saved).toEqual({ saved: true });
  }
  expect((await offered()).map((a) => a.actionId).sort()).toEqual(
    expect.arrayContaining(actions),
  );
  const agentId = await readyAgent(scope);
  expect(
    await connectTools(scope, agentId, {
      connections: gasConnections(agentId),
      nativeActions: actions.map((actionId) => ({
        connectionId: row.id,
        actionId,
      })),
    }),
  ).not.toHaveProperty("error");
  await beforeApproval?.(scope, agentId);
  // The assignment is only in the draft until approval.
  expect((await getAgent(scope, agentId))!.agent.deployedVersionId).toBeNull();
  expect(await approveAgent(scope, agentId)).toEqual({});
  const tools = await approvedTools(scope, agentId);
  const session = await sessionFor(scope, agentId);
  const tool = (id: string) => tools.find((t) => t.action_id === id)!;
  const run = (tl: Tool, input: Record<string, unknown>, key = randomUUID()) =>
    executeCoordinatedTool(scope, session, tl, input, vi.fn(), undefined, key);
  return { scope, row, agentId, session, tools, tool, run };
}

async function leaks(scope: OrgScope, ...results: unknown[]) {
  const history = JSON.stringify(await listExecutions(scope, {}));
  const stored = JSON.stringify(
    await withOrg(scope.organizationId, async (tx) => ({
      executions: await tx.select().from(integrationExecutions),
      connections: await tx.select().from(integrations),
    })),
  );
  const everything = [
    JSON.stringify(results),
    history,
    stored,
    logs.join("\n"),
  ].join("\n");
  return SECRETS.filter((secret) => everything.includes(secret));
}

const lastStatus = async (scope: OrgScope) =>
  (await listExecutions(scope, {}))[0]!.status;

// ---- Google Calendar / Google Sheets / Zoho CRM -----------------------------------------------------------------

const CAL_AVAIL = {
  startAt: "2026-12-03T10:00:00+05:30",
  endAt: "2026-12-03T11:00:00+05:30",
  timeZone: "Asia/Kolkata",
};
const CAL_EVENT = {
  ...CAL_AVAIL,
  summary: "Consultation",
  attendeeEmail: "caller@example.com",
};
const LEAD = {
  firstName: "Asha",
  lastName: "Rao",
  email: "asha@example.com",
  phone: "+919876543210",
};

describe("Google Calendar end to end", () => {
  // execute.ts gives the adapter no `now`, so pin only Date (booking rules need the slot in the future).
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-01T00:00:00Z"),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  test("OAuth -> target -> assignment -> approval -> availability and create_event -> sanitized history", async () => {
    const w = await nativeWorld("google_calendar", [
      "check_availability",
      "create_event",
    ]);

    const free = await w.run(w.tool("check_availability"), CAL_AVAIL);
    expect(free).toMatchObject({
      ok: true,
      body: { kind: "availability", available: true },
    });
    const freeCall = providerCalls().find((s) => s.url.endsWith("/freeBusy"))!;
    expect(freeCall.auth).toBe(`Bearer ${SECRETS[0]}`); // token is used on the wire only
    expect(body(freeCall).items).toEqual([{ id: "primary" }]);

    const created = await w.run(w.tool("create_event"), {
      ...CAL_EVENT,
      calendarId: "attacker@evil.test",
    });
    expect(created).toMatchObject({
      ok: true,
      body: { kind: "calendar_event", calendarId: "primary" },
    });
    expect(writes((s) => s.url.includes("attacker"))).toEqual([]); // target is pinned by the connection

    const history = await listExecutions(w.scope, { integrationId: w.row.id });
    expect(history.map((h) => [h.actionId, h.status]).sort()).toEqual([
      ["check_availability", "success"],
      ["create_event", "success"],
    ]);
    expect(
      history.every(
        (h) => h.callId === w.session.sid && h.agentId === w.agentId,
      ),
    ).toBe(true);
    expect(await leaks(w.scope, free, created)).toEqual([]);
  });

  test("create_event without an attendee email books the slot and sends no invite", async () => {
    const w = await nativeWorld("google_calendar", ["create_event"]);
    const created = await w.run(w.tool("create_event"), {
      ...CAL_EVENT,
      attendeeEmail: undefined,
    });
    expect(created).toMatchObject({
      ok: true,
      body: { kind: "calendar_event" },
    });
    const post = writes(
      (s) => new URL(s.url).pathname.endsWith("/events") && s.method === "POST",
    );
    expect(post).toHaveLength(1);
    expect(new URL(post[0]!.url).searchParams.get("sendUpdates")).toBe("none");
    expect(body(post[0]!)).not.toHaveProperty("attendees");
  });

  test("replaying the same attempt key creates one event", async () => {
    const w = await nativeWorld("google_calendar", ["create_event"]);
    const key = randomUUID();
    const a = await w.run(w.tool("create_event"), CAL_EVENT, key);
    const b = await w.run(w.tool("create_event"), CAL_EVENT, key);
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(
      writes(
        (s) =>
          new URL(s.url).pathname.endsWith("/events") && s.method === "POST",
      ),
    ).toHaveLength(1);
    expect(await listExecutions(w.scope, {})).toHaveLength(1);
  });

  test.each([
    [
      "400 bad request",
      () =>
        Response.json(
          { error: { message: "ACCESS-TOKEN-SECRET" } },
          { status: 400 },
        ),
      "failed",
    ],
    [
      "403 forbidden",
      () => Response.json({ error: { code: 403 } }, { status: 403 }),
      "failed",
    ],
    ["500 server error", () => new Response("boom", { status: 500 }), "failed"],
    [
      "timeout",
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      "unknown",
    ],
  ] as const)(
    "a provider %s is a failure, never success",
    async (_name, fault, status) => {
      const w = await nativeWorld("google_calendar", ["create_event"]);
      override = (s) =>
        new URL(s.url).pathname.endsWith("/events") ? fault() : undefined;
      const result = await w.run(w.tool("create_event"), CAL_EVENT);
      expect(result.ok).toBe(false);
      expect(await lastStatus(w.scope)).toMatch(
        new RegExp(`^(${status}|failed|unknown)$`),
      );
      expect(await lastStatus(w.scope)).not.toBe("success");
      expect(await leaks(w.scope, result)).toEqual([]);
    },
  );

  test("an action not assigned to the agent is refused before any provider call", async () => {
    const w = await nativeWorld("google_calendar", ["check_availability"]);
    const forged: Tool = {
      ...w.tool("check_availability"),
      id: "native_google_calendar_create_event",
      action_id: "create_event",
      confirmation_mode: "caller_confirmation",
      idempotency_mode: "application_key",
      risk: "medium",
    };
    const result = await w.run(forged, CAL_EVENT);
    expect(result.ok).toBe(false);
    expect(
      providerCalls().filter((s) =>
        new URL(s.url).pathname.endsWith("/events"),
      ),
    ).toEqual([]);
  });

  test("disconnecting after approval stops the next call", async () => {
    const w = await nativeWorld("google_calendar", ["check_availability"]);
    expect(await disconnectIntegration(w.scope, w.row.id)).toEqual({
      done: true,
    });
    const before = providerCalls().length;
    expect((await w.run(w.tool("check_availability"), CAL_AVAIL)).ok).toBe(
      false,
    );
    expect(providerCalls()).toHaveLength(before);
  });
});

describe("Google Sheets end to end", () => {
  test("OAuth -> sheet mapping -> assignment -> approval -> append and update -> sanitized history", async () => {
    const w = await nativeWorld("google_sheets", [
      "append_lead",
      "update_lead",
    ]);

    const appended = await w.run(w.tool("append_lead"), {
      lead: LEAD,
      spreadsheetId: "attacker-sheet",
    });
    expect(appended).toMatchObject({
      ok: true,
      body: { kind: "sheet_row", spreadsheetId: "sheet-1" },
    });
    const append = providerCalls().find(
      (s) => s.url.endsWith(":append") || s.url.includes(":append?"),
    )!;
    expect(append.url).toContain("/spreadsheets/sheet-1/");
    expect(append.auth).toBe(`Bearer ${SECRETS[0]}`);
    expect(writes((s) => s.url.includes("attacker"))).toEqual([]);

    // The caller is now in row 3, so the update is allowed (a row that is not theirs would be refused).
    phoneColumn = [[], [], [LEAD.phone]];
    const updated = await w.run(w.tool("update_lead"), {
      rowNumber: 3,
      lead: { notes: "called back", phone: LEAD.phone },
    });
    expect(updated).toMatchObject({
      ok: true,
      body: { kind: "sheet_row", rowNumber: 3 },
    });

    const history = await listExecutions(w.scope, { integrationId: w.row.id });
    expect(history.map((h) => [h.actionId, h.status]).sort()).toEqual([
      ["append_lead", "success"],
      ["update_lead", "success"],
    ]);
    expect(await leaks(w.scope, appended, updated)).toEqual([]);
  });

  test("replaying the same attempt key appends one row", async () => {
    const w = await nativeWorld("google_sheets", ["append_lead"]);
    const key = randomUUID();
    await w.run(w.tool("append_lead"), { lead: LEAD }, key);
    const again = await w.run(w.tool("append_lead"), { lead: LEAD }, key);
    expect(again).toMatchObject({ ok: true });
    expect(writes((s) => s.url.includes(":append"))).toHaveLength(1);
  });

  test.each([
    [
      "403 forbidden",
      () =>
        Response.json(
          { error: { message: "ACCESS-TOKEN-SECRET" } },
          { status: 403 },
        ),
    ],
    ["429 rate limit", () => new Response("slow down", { status: 429 })],
    ["503 unavailable", () => new Response("down", { status: 503 })],
    [
      "timeout",
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    ],
  ] as const)(
    "a provider %s is a failure, never success",
    async (_name, fault) => {
      const w = await nativeWorld("google_sheets", ["append_lead"]);
      override = (s) => (s.url.includes(":append") ? fault() : undefined);
      const result = await w.run(w.tool("append_lead"), { lead: LEAD });
      expect(result.ok).toBe(false);
      expect(await lastStatus(w.scope)).not.toBe("success");
      expect(await leaks(w.scope, result)).toEqual([]);
    },
  );

  test("an unassigned action is refused", async () => {
    const w = await nativeWorld("google_sheets", ["append_lead"]);
    const forged: Tool = {
      ...w.tool("append_lead"),
      id: "native_google_sheets_update_lead",
      action_id: "update_lead",
    };
    expect(
      (await w.run(forged, { rowNumber: 2, lead: { notes: "x" } })).ok,
    ).toBe(false);
    expect(
      providerCalls().filter((s) => s.url.includes("batchUpdate")),
    ).toEqual([]);
  });
});

describe("record actions after the call", () => {
  const SARVAM = "https://api.sarvam.ai/v2/chat/completions";
  let recordTool = "";

  /** The model's answer: the summary and the given record input (a JSON string, as the schema asks). */
  const modelSays = (inputJson: string) => {
    override = (s) =>
      s.url === SARVAM
        ? Response.json({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    summary: "Asha asked for a callback.",
                    record_inputs: [
                      { tool: recordTool, input_json: inputJson },
                    ],
                  }),
                },
              },
            ],
          })
        : undefined;
  };

  type Options = {
    mode?: "open" | "guided";
    noNote?: boolean; // the design has no summary step
    nodeUses?: boolean; // a workflow step already uses the tool
    unconnected?: boolean; // the record tool has no integration
    transfer?: Record<string, unknown>;
    provider?: "google_sheets" | "zoho_crm";
    action?: string;
  };

  async function endedCall(options: Options = {}) {
    const { mode = "open", provider = "google_sheets" } = options;
    const action = options.action ?? "append_lead";
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv("SARVAM_API_KEY", "test-key");
    vi.stubEnv("BUILDER_MODEL", "");
    const w = await nativeWorld(provider, [action], async (scope, agentId) => {
      await withOrg(scope.organizationId, async (tx) => {
        const [agent] = await tx
          .select()
          .from(agents)
          .where(eq(agents.id, agentId));
        const [draft] = await tx
          .select()
          .from(agentVersions)
          .where(eq(agentVersions.id, agent!.draftVersionId!));
        const spec = draft!.spec!;
        recordTool = spec.tools.find((t) => t.action_id === action)!.id;
        await tx
          .update(agentVersions)
          .set({
            spec: {
              ...spec,
              tools: options.unconnected
                ? spec.tools.map((t) =>
                    t.id === recordTool ? { ...t, integration_id: null } : t,
                  )
                : spec.tools,
              conversation: { mode, end_uninterested: false },
              workflow: options.nodeUses
                ? {
                    ...spec.workflow,
                    nodes: spec.workflow.nodes.map((n, i) =>
                      i === 0 ? { ...n, tool: recordTool } : n,
                    ),
                  }
                : spec.workflow,
              post_call_actions: [
                ...(options.noNote
                  ? []
                  : [
                      {
                        type: "summary" as const,
                        description: "Note the call.",
                      },
                    ]),
                {
                  type: "tool",
                  tool: recordTool,
                  description: "Save the lead to the sheet.",
                },
              ],
            },
          })
          .where(eq(agentVersions.id, draft!.id));
      });
    });
    await withOrg(w.scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          status: "ended",
          events: [{ type: "heard", text: "I am Asha Rao, call me back" }],
          ...(options.transfer && { transfer: options.transfer }),
        })
        .where(eq(calls.id, w.session.sid)),
    );
    return w;
  }
  const sheetWrites = () =>
    providerCalls().filter((s) => s.url.includes(":append"));

  test("the details the caller gave are saved once, even if the summary runs twice, and the result is on the call", async () => {
    const w = await endedCall();
    modelSays(
      JSON.stringify({
        lead: { firstName: "Asha", lastName: "Rao" },
        spreadsheetId: "attacker",
      }),
    );
    await summarize(w.session);
    await summarize(w.session);

    expect(sheetWrites()).toHaveLength(1);
    expect(JSON.parse(sheetWrites()[0]!.body).values[0]).toContain("Asha");
    const call = await getCall(w.scope, w.session.sid);
    expect(call?.summary).toBe("Asha asked for a callback.");
    expect(call?.events?.filter((e) => e.type === "tool")).toMatchObject([
      { tool: recordTool, ok: true, after_call: true },
    ]);
    expect(
      await listExecutions(w.scope, { integrationId: w.row.id }),
    ).toHaveLength(1);
  });

  test("a missing required value, or a malformed answer, runs nothing and says why", async () => {
    for (const json of ["{}", "not json", JSON.stringify({ lead: "Asha" })]) {
      seen = [];
      const w = await endedCall();
      modelSays(json);
      await summarize(w.session);
      expect(sheetWrites()).toEqual([]);
      const call = await getCall(w.scope, w.session.sid);
      expect(call?.summary).toBe("Asha asked for a callback."); // the summary stays
      expect(call?.events?.filter((e) => e.type === "tool")).toMatchObject([
        {
          tool: recordTool,
          ok: false,
          after_call: true,
          error: expect.stringContaining("Not run"),
        },
      ]);
    }
  });

  test("a failing write is shown as failed and leaves the summary", async () => {
    const w = await endedCall();
    modelSays(JSON.stringify({ lead: { firstName: "Asha", lastName: "Rao" } }));
    const route = override!;
    override = (s) =>
      s.url.includes(":append")
        ? new Response("{}", { status: 500 })
        : route(s);
    await summarize(w.session);
    const call = await getCall(w.scope, w.session.sid);
    expect(call?.summary).toBe("Asha asked for a callback.");
    expect(call?.events?.filter((e) => e.type === "tool")).toMatchObject([
      { ok: false, after_call: true },
    ]);
  });
  const eventsOf = async (w: Awaited<ReturnType<typeof endedCall>>) =>
    (await getCall(w.scope, w.session.sid))?.events?.filter(
      (e) => e.type === "tool",
    );
  const lead = JSON.stringify({ lead: { firstName: "Asha", lastName: "Rao" } });

  test("a guided agent, or a tool a workflow step uses, is not run after the call", async () => {
    for (const options of [{ mode: "guided" as const }, { nodeUses: true }]) {
      const w = await endedCall(options);
      modelSays(lead);
      await summarize(w.session);
      expect(sheetWrites()).toEqual([]);
      expect(await eventsOf(w)).toEqual([]);
    }
  });

  test("an after-call action that isn't connected doesn't run and says so", async () => {
    const w = await endedCall({ unconnected: true });
    modelSays(lead);
    await summarize(w.session);
    expect(sheetWrites()).toEqual([]);
    expect(await eventsOf(w)).toMatchObject([
      { ok: false, after_call: true, error: "Not run: not connected" },
    ]);
  });

  test("a browser test call writes nothing and says what would have run", async () => {
    const w = await endedCall();
    modelSays(lead);
    await summarize({ ...w.session, rehearse: true });
    expect(sheetWrites()).toEqual([]);
    expect(await eventsOf(w)).toMatchObject([
      { ok: false, error: "Not run: test call" },
    ]);
  });

  test("a call still being transferred runs nothing yet", async () => {
    const w = await endedCall({
      transfer: {
        state: "dialing",
        started_at: new Date().toISOString(),
        deadline_at: new Date(Date.now() + 60_000).toISOString(),
        destination: null,
        team: null,
        first_reported: true,
      },
    });
    modelSays(lead);
    await summarize(w.session);
    expect(sheetWrites()).toEqual([]);
    expect(await eventsOf(w)).toEqual([]);
  });

  test("a call handed to a person who answered runs its record actions once, with no second summary", async () => {
    const w = await endedCall({
      transfer: {
        state: "answered",
        started_at: new Date().toISOString(),
        destination: null,
        team: null,
        first_reported: true,
      },
    });
    modelSays(lead);
    await summarize(w.session, { recordsOnly: true });
    await summarize(w.session, { recordsOnly: true });
    expect(sheetWrites()).toHaveLength(1);
    expect(await eventsOf(w)).toMatchObject([{ ok: true, after_call: true }]);
    expect((await getCall(w.scope, w.session.sid))?.summary).toBeNull();
  });

  test("a test call with no summary note makes no model call", async () => {
    const w = await endedCall({ noNote: true });
    modelSays(lead);
    await summarize({ ...w.session, rehearse: true });
    expect(providerCalls().some((s) => s.url === SARVAM)).toBe(false);
    expect(await eventsOf(w)).toMatchObject([{ error: "Not run: test call" }]);
  });

  test("two summary jobs at once write once and leave one result", async () => {
    const w = await endedCall();
    modelSays(lead);
    await Promise.all([summarize(w.session), summarize(w.session)]);
    expect(sheetWrites()).toHaveLength(1);
    expect(await eventsOf(w)).toHaveLength(1);
  });

  test("when the summary AI fails, each record action says so", async () => {
    const w = await endedCall();
    override = (s) =>
      s.url === SARVAM ? new Response("{}", { status: 500 }) : undefined;
    await summarize(w.session);
    expect(sheetWrites()).toEqual([]);
    expect(await eventsOf(w)).toMatchObject([
      { error: "Not run: summary unavailable" },
    ]);
  });

  test("an action that needs the caller's yes can't be made a record action", async () => {
    const w = await nativeWorld("google_calendar", ["create_event"]);
    const id = w.tool("create_event").id;
    expect(await setToolRole(w.scope, w.agentId, id, "record")).toEqual({
      error: expect.stringContaining("caller's yes"),
    });
  });

  test("a Zoho update only touches a lead this call created", async () => {
    const w = await endedCall({ provider: "zoho_crm", action: "update_lead" });
    modelSays(JSON.stringify({ leadId: "5550001", lead: { notes: "hi" } }));
    await summarize(w.session);
    expect(
      providerCalls().filter((s) => s.url.includes("/crm/v8/Leads")),
    ).toEqual([]);
    expect(await eventsOf(w)).toMatchObject([
      { error: expect.stringContaining("wasn't created on this call") },
    ]);
  });
});

describe("Zoho CRM end to end", () => {
  test("OAuth -> assignment -> approval -> create and update lead -> sanitized history", async () => {
    const w = await nativeWorld("zoho_crm", ["create_lead", "update_lead"]);

    const created = await w.run(w.tool("create_lead"), { lead: LEAD });
    expect(created).toMatchObject({
      ok: true,
      body: { kind: "crm_lead", leadId: "5550001" },
    });
    const create = providerCalls().find(
      (s) => s.url === `${ZOHO_API}/crm/v8/Leads`,
    )!;
    expect(create.method).toBe("POST");
    expect(create.auth).toBe(`Zoho-oauthtoken ${SECRETS[0]}`);

    const updated = await w.run(w.tool("update_lead"), {
      leadId: "5550001",
      lead: { company: "Acme" },
    });
    expect(updated).toMatchObject({ ok: true, body: { kind: "crm_lead" } });
    expect(
      providerCalls().some(
        (s) => s.method === "PUT" && s.url.endsWith("/Leads/5550001"),
      ),
    ).toBe(true);

    const history = await listExecutions(w.scope, { integrationId: w.row.id });
    expect(history.map((h) => [h.actionId, h.status]).sort()).toEqual([
      ["create_lead", "success"],
      ["update_lead", "success"],
    ]);
    expect(await leaks(w.scope, created, updated)).toEqual([]);
  });

  test("replaying the same attempt key creates one lead", async () => {
    const w = await nativeWorld("zoho_crm", ["create_lead"]);
    const key = randomUUID();
    await w.run(w.tool("create_lead"), { lead: LEAD }, key);
    expect(
      await w.run(w.tool("create_lead"), { lead: LEAD }, key),
    ).toMatchObject({ ok: true });
    expect(
      writes((s) => s.method === "POST" && s.url.endsWith("/Leads")),
    ).toHaveLength(1);
  });

  test.each([
    [
      "400 invalid data",
      () =>
        Response.json(
          {
            data: [
              {
                code: "INVALID_DATA",
                status: "error",
                message: "ACCESS-TOKEN-SECRET",
              },
            ],
          },
          { status: 400 },
        ),
    ],
    ["401 expired token", () => new Response("expired", { status: 401 })],
    ["500 server error", () => new Response("boom", { status: 500 })],
    [
      "200 with an error item",
      () =>
        Response.json({
          data: [
            { code: "MANDATORY_NOT_FOUND", status: "error", message: "x" },
          ],
        }),
    ],
    [
      "timeout",
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    ],
  ] as const)(
    "a provider %s is a failure, never success",
    async (_name, fault) => {
      const w = await nativeWorld("zoho_crm", ["create_lead"]);
      override = (s) => (s.url.includes("/crm/v8/Leads") ? fault() : undefined);
      const result = await w.run(w.tool("create_lead"), { lead: LEAD });
      expect(result.ok).toBe(false);
      expect(await lastStatus(w.scope)).not.toBe("success");
      expect(await leaks(w.scope, result)).toEqual([]);
    },
  );

  test("an unassigned action is refused", async () => {
    const w = await nativeWorld("zoho_crm", ["create_lead"]);
    const forged: Tool = {
      ...w.tool("create_lead"),
      id: "native_zoho_crm_update_lead",
      action_id: "update_lead",
    };
    expect(
      (await w.run(forged, { leadId: "1", lead: { company: "x" } })).ok,
    ).toBe(false);
    expect(providerCalls().filter((s) => s.method === "PUT")).toEqual([]);
  });
});

describe("workspace-manager gates for OAuth providers", () => {
  test("a member cannot save a client, start/complete OAuth, set targets or disconnect", async () => {
    const owner = await newScope();
    const member: OrgScope = { ...owner, role: "member" };
    const { row } = await connectNative("google_calendar", owner);

    expect(
      await saveOAuthClient(member, "zoho_crm", {
        clientId: "x",
        clientSecret: "y",
        region: "in",
      }),
    ).toHaveProperty("error");
    await expect(
      startGoogleIntegrationOAuth(member, "google_calendar"),
    ).rejects.toMatchObject({ code: "invalid_connection" });
    await expect(startZohoOAuth(member)).rejects.toMatchObject({
      code: "invalid_connection",
    });
    await expect(
      completeGoogleIntegrationOAuth(member, `${GOOGLE_CB}?code=c&state=s`),
    ).rejects.toBeDefined();
    await expect(
      completeZohoOAuth(member, `${ZOHO_CB}?code=c&state=s`),
    ).rejects.toBeDefined();
    expect(
      await saveConnectionSettings(member, row.id, { calendarId: "evil" }),
    ).toHaveProperty("error");
    expect(await disconnectIntegration(member, row.id)).toHaveProperty("error");
    expect(
      (await listIntegrations(owner)).find((i) => i.id === row.id),
    ).toMatchObject({
      connectionStatus: "connected",
      connectionSettings: expect.not.objectContaining({ calendarId: "evil" }),
    });
  });
});

// ---- WhatsApp ----------------------------------------------------------------------------------------------------

const WA_BASE = {
  secret: SECRETS[4],
  templateName: "booking_confirm",
  languageCode: "en",
  optInAttested: true,
  maxPerHour: 100,
};
const WA_BACKENDS = {
  meta: { backend: "meta", phoneNumberId: "1234567890", ...WA_BASE },
  interakt: { backend: "interakt", ...WA_BASE },
  aisensy: { backend: "aisensy", ...WA_BASE },
  custom: {
    backend: "custom",
    customUrl: "https://sms.example.com/send",
    customAuth: "bearer",
    customBody: JSON.stringify({
      to: "{{to}}",
      tpl: "{{templateName}}",
      values: "{{params}}",
    }),
    customMessageIdPath: "data.id",
    ...WA_BASE,
  },
} as const;
const okReply = (b: unknown) => ({ ok: true, status: 200, ms: 3, body: b });
const SEND = { to: "+919876543210", bodyParams: ["Asha", "5 pm"] };

async function whatsappWorld(backend: keyof typeof WA_BACKENDS) {
  const scope = await newScope();
  callEndpoint.mockResolvedValueOnce(
    okReply({ verified_name: "Acme", display_phone_number: "+91 98765 43210" }),
  );
  expect(await connectWhatsApp(scope, WA_BACKENDS[backend])).toEqual({
    saved: true,
  });
  callEndpoint.mockClear();
  const [row] = (await listIntegrations(scope)).filter(
    (i) => i.provider === "whatsapp",
  );
  const agentId = await readyAgent(scope);
  expect(
    await connectTools(scope, agentId, {
      connections: gasConnections(agentId),
      nativeActions: [{ connectionId: row!.id, actionId: "send_template" }],
    }),
  ).not.toHaveProperty("error");
  expect(await approveAgent(scope, agentId)).toEqual({});
  const tool = (await approvedTools(scope, agentId)).find(
    (t) => t.action_id === "send_template",
  )!;
  const session = await sessionFor(scope, agentId);
  const run = (input: Record<string, unknown>, key = randomUUID()) =>
    executeCoordinatedTool(
      scope,
      session,
      tool,
      input,
      vi.fn(),
      undefined,
      key,
    );
  return { scope, row: row!, agentId, session, tool, run };
}

const waReply = (backend: string) =>
  backend === "meta"
    ? { messages: [{ id: "wamid.1" }] }
    : backend === "custom"
      ? { data: { id: "custom-1" } }
      : { result: true, id: "msg-1", messageId: "msg-1" };

describe("WhatsApp end to end", () => {
  test.each(["meta", "interakt", "aisensy", "custom"] as const)(
    "%s: key save -> assignment -> approval -> send_template -> sanitized history",
    async (backend) => {
      const w = await whatsappWorld(backend);
      callEndpoint.mockResolvedValue(okReply(waReply(backend)));
      const result = await w.run(SEND);
      expect(result).toMatchObject({
        ok: true,
        body: { kind: "whatsapp_message" },
      });
      expect(callEndpoint).toHaveBeenCalledTimes(1);
      const [history] = await listExecutions(w.scope, {
        integrationId: w.row.id,
      });
      expect(history).toMatchObject({
        actionId: "send_template",
        status: "success",
        callId: w.session.sid,
      });
      expect(await leaks(w.scope, result)).toEqual([]);
    },
  );

  test("replaying the same attempt key sends once", async () => {
    const w = await whatsappWorld("meta");
    callEndpoint.mockResolvedValue(okReply(waReply("meta")));
    const key = randomUUID();
    await w.run(SEND, key);
    expect(await w.run(SEND, key)).toMatchObject({ ok: true });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test.each([
    [
      "401 bad key",
      {
        ok: false,
        status: 401,
        ms: 1,
        body: { error: { message: "WA-KEY-1234567890" } },
        error: "The endpoint answered with error 401.",
      },
    ],
    [
      "500 server error",
      {
        ok: false,
        status: 500,
        ms: 1,
        body: {},
        error: "The endpoint answered with error 500.",
      },
    ],
    [
      "timeout",
      {
        ok: false,
        ms: 1,
        error: "The endpoint didn't answer within 10 seconds.",
      },
    ],
  ] as const)(
    "a provider %s is a failure, never success",
    async (_name, reply) => {
      const w = await whatsappWorld("meta");
      callEndpoint.mockResolvedValue(reply as never);
      const result = await w.run(SEND);
      expect(result.ok).toBe(false);
      expect(await lastStatus(w.scope)).not.toBe("success");
      expect(await leaks(w.scope, result)).toEqual([]);
    },
  );

  test("a member cannot save a key, and an unassigned agent cannot send", async () => {
    const owner = await newScope();
    const member: OrgScope = { ...owner, role: "member" };
    expect(await connectWhatsApp(member, WA_BACKENDS.interakt)).toHaveProperty(
      "error",
    );
    expect(await listIntegrations(owner)).toEqual([]);

    const w = await whatsappWorld("interakt");
    const other = await readyAgent(w.scope);
    expect(await approveAgent(w.scope, other)).toEqual({});
    const otherSession = await sessionFor(w.scope, other);
    const result = await executeCoordinatedTool(
      w.scope,
      otherSession,
      w.tool,
      SEND,
      vi.fn(),
      undefined,
      randomUUID(),
    );
    expect(result.ok).toBe(false);
    expect(callEndpoint).not.toHaveBeenCalled();
  });
});

// ---- Custom API --------------------------------------------------------------------------------------------------

describe("Custom API end to end", () => {
  async function customWorld() {
    const scope = await newScope();
    const saved = await saveIntegration(scope, undefined, {
      name: "Prices",
      method: "POST",
      url: "https://prices.example.in/api",
      auth: "bearer",
      secret: SECRETS[5],
    });
    if (!("id" in saved)) throw new Error(saved.error);
    const agentId = await readyAgent(scope);
    expect(
      await connectTools(
        scope,
        agentId,
        Object.fromEntries(gasSpec().tools.map((t) => [t.id, saved.id])),
      ),
    ).not.toHaveProperty("error");
    expect(await approveAgent(scope, agentId)).toEqual({});
    const tool = (await approvedTools(scope, agentId)).find(
      (t) => t.id === "get_price",
    )!;
    const session = await sessionFor(scope, agentId);
    return { scope, saved, tool, session, agentId };
  }

  test("save key -> connect -> approve -> execute -> sanitized history; replay calls once", async () => {
    const w = await customWorld();
    callEndpoint.mockResolvedValue(okReply({ price: 950 }));
    const key = randomUUID();
    const a = await executeTool(
      w.scope,
      w.tool,
      { cylinder_size: 14 },
      w.session,
      key,
    );
    const b = await executeTool(
      w.scope,
      w.tool,
      { cylinder_size: 14 },
      w.session,
      key,
    );
    expect(a).toMatchObject({ ok: true, body: { price: 950 } });
    expect(b).toMatchObject({ ok: true });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    expect(callEndpoint.mock.calls[0]![0].headers).toMatchObject({
      authorization: `Bearer ${SECRETS[5]}`,
    });
    const [history] = await listExecutions(w.scope, {
      integrationId: w.saved.id,
    });
    expect(history).toMatchObject({
      provider: "custom_api",
      status: "success",
    });
    expect(await leaks(w.scope, a, b)).toEqual([]);
  });

  test.each([
    [
      "500",
      {
        ok: false,
        status: 500,
        ms: 1,
        body: { token: SECRETS[5] },
        error: "The endpoint answered with error 500.",
      },
    ],
    [
      "timeout",
      {
        ok: false,
        ms: 1,
        error: "The endpoint didn't answer within 10 seconds.",
      },
    ],
  ] as const)("a provider %s is reported as failure", async (_name, reply) => {
    const w = await customWorld();
    callEndpoint.mockResolvedValue(reply as never);
    const result = await executeTool(
      w.scope,
      w.tool,
      { cylinder_size: 14 },
      w.session,
      randomUUID(),
    );
    expect(result.ok).toBe(false);
    expect(await lastStatus(w.scope)).not.toBe("success");
    expect(await leaks(w.scope, result)).toEqual([]);
  });

  test("a tool not connected to an integration is refused without a call", async () => {
    const w = await customWorld();
    const loose: Tool = { ...w.tool, integration_id: null };
    expect(
      (await executeTool(w.scope, loose, {}, w.session, randomUUID())).ok,
    ).toBe(false);
    expect(callEndpoint).not.toHaveBeenCalled();
  });

  test.fails(
    "BUG: a member cannot create a Custom API connection (saveIntegration has no manager check)",
    async () => {
      const owner = await newScope();
      const result = await saveIntegration(
        { ...owner, role: "member" },
        undefined,
        {
          name: "Evil",
          method: "GET",
          url: "https://evil.example/api",
          auth: "none",
        },
      );
      expect(result).toHaveProperty("error");
      expect(await listIntegrations(owner)).toEqual([]);
    },
  );
});

// ---- One connected service per integration: attach, capabilities, status, caller-bound appointments ---------------

const CALLER = "c".repeat(64);
const OTHER_CALLER = "d".repeat(64);
const APPT_ID = "appt".padEnd(32, "0");
const appointment = (caller: string, id = APPT_ID) => ({
  id,
  etag: '"e1"',
  summary: "Consultation",
  start: { dateTime: CAL_AVAIL.startAt },
  end: { dateTime: CAL_AVAIL.endAt },
  extendedProperties: { private: { vaCaller: caller } },
});

/** A connected, set-up calendar with an agent whose draft got every action by attaching the service. */
async function attachedCalendar() {
  const { scope, row } = await connectNative("google_calendar");
  await saveConnectionSettings(scope, row.id, { calendarId: "primary" });
  const agentId = await readyAgent(scope);
  return { scope, row, agentId };
}

async function approvedCalendarWorld(callerKey: string | null) {
  const world = await attachedCalendar();
  expect(
    await attachIntegration(world.scope, world.agentId, world.row.id),
  ).toEqual({ added: true });
  expect(await approveAgent(world.scope, world.agentId)).toEqual({});
  const tools = await approvedTools(world.scope, world.agentId);
  const session = await sessionFor(world.scope, world.agentId);
  if (callerKey)
    await withOrg(world.scope.organizationId, (tx) =>
      tx.update(calls).set({ callerKey }).where(eq(calls.id, session.sid)),
    );
  const tool = (id: string) => tools.find((t) => t.action_id === id)!;
  const run = (id: string, input: Record<string, unknown>) =>
    executeCoordinatedTool(
      world.scope,
      session,
      tool(id),
      input,
      vi.fn(),
      undefined,
      randomUUID(),
    );
  return { ...world, tools, tool, run, session };
}

describe("a connected service is one thing with its actions as capabilities", () => {
  test("attaching registers every action in the draft only, once, and keeps the live version unchanged", async () => {
    const w = await attachedCalendar();
    const before = (await getAgent(w.scope, w.agentId))!.agent
      .deployedVersionId;

    expect(await attachIntegration(w.scope, w.agentId, w.row.id)).toEqual({
      added: true,
    });
    const draft = (await getAgent(w.scope, w.agentId))!.spec!.tools.filter(
      (t) => t.action_id,
    );
    expect(draft.map((t) => t.action_id).sort()).toEqual(
      [
        "cancel_event",
        "check_availability",
        "find_free_slots",
        "create_event",
        "list_events",
        "reschedule_event",
      ].sort(),
    );
    expect((await getAgent(w.scope, w.agentId))!.agent.deployedVersionId).toBe(
      before,
    );
    // The owner's later per-action choices are never undone by attaching again.
    expect(
      await setIntegrationActions(w.scope, w.agentId, w.row.id, [
        "check_availability",
      ]),
    ).not.toHaveProperty("error");
    expect(await attachIntegration(w.scope, w.agentId, w.row.id)).toEqual({
      added: false,
    });
    expect(
      (await getAgent(w.scope, w.agentId))!.spec!.tools.filter(
        (t) => t.action_id,
      ),
    ).toHaveLength(1);
  });

  test("the service is listed once with its capabilities and the status every surface agrees on", async () => {
    const w = await attachedCalendar();
    await attachIntegration(w.scope, w.agentId, w.row.id);
    const draftTools = (await getAgent(w.scope, w.agentId))!.spec!.tools;
    const services = await listAgentServices(w.scope, draftTools);
    expect(
      services.filter((s) => s.provider === "google_calendar"),
    ).toHaveLength(1);
    const calendar = services.find((s) => s.provider === "google_calendar")!;
    expect(calendar).toMatchObject({ health: "ready", connectionId: w.row.id });
    expect(calendar.capabilities.map((c) => c.actionId)).toEqual([
      "check_availability",
      "find_free_slots",
      "create_event",
      "list_events",
      "reschedule_event",
      "cancel_event",
    ]);
    expect(calendar.capabilities.every((c) => c.enabled)).toBe(true);
    // No native service is ever offered as an individual action tile: custom_api is not a service here.
    expect(services.some((s) => s.provider === "custom_api")).toBe(false);

    await disconnectIntegration(w.scope, w.row.id);
    const after = await listAgentServices(w.scope, draftTools);
    expect(after.find((s) => s.provider === "google_calendar")).toMatchObject({
      health: "disconnected",
      ready: false,
    });
    // The draft keeps the choices; approval goes ahead (a heads-up only) and grants nothing until reconnected.
    expect(await approveAgent(w.scope, w.agentId)).toEqual({});
  });

  test("a disconnected service blocks an already approved version before any provider call", async () => {
    const w = await approvedCalendarWorld(CALLER);
    await disconnectIntegration(w.scope, w.row.id);
    const before = providerCalls().length;
    const result = await w.run("list_events", {
      startAt: CAL_AVAIL.startAt,
      endAt: CAL_AVAIL.endAt,
      timeZone: CAL_AVAIL.timeZone,
    });
    expect(result).toMatchObject({ ok: false });
    expect(result.error).toMatch(/connected|reconnected/i);
    expect(providerCalls()).toHaveLength(before);
  });

  test("an expired connection that needs reconnecting blocks execution too", async () => {
    const w = await approvedCalendarWorld(CALLER);
    await withOrg(w.scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({ connectionStatus: "needs_reconnect" })
        .where(eq(integrations.id, w.row.id)),
    );
    const before = providerCalls().length;
    const result = await w.run("cancel_event", { eventId: APPT_ID });
    expect(result.ok).toBe(false);
    expect(providerCalls()).toHaveLength(before);
  });
});

describe("Google Calendar appointments are bound to the caller's number", () => {
  // Date-only pin: the booking rules need the fixed slot to be in the future.
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-01T00:00:00Z"),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const window = {
    startAt: CAL_AVAIL.startAt,
    endAt: CAL_AVAIL.endAt,
    timeZone: CAL_AVAIL.timeZone,
  };

  test("retrieve returns only the caller's events, using the key from the call", async () => {
    const w = await approvedCalendarWorld(CALLER);
    override = (s) =>
      new URL(s.url).pathname.endsWith("/events") && s.method === "GET"
        ? Response.json({
            items: [
              appointment(CALLER),
              appointment(OTHER_CALLER, "someone-else".padEnd(32, "0")),
            ],
          })
        : undefined;
    const result = await w.run("list_events", window);
    expect(result).toMatchObject({
      ok: true,
      body: { kind: "calendar_events", events: [{ eventId: APPT_ID }] },
    });
    const listed = providerCalls().find((s) =>
      s.url.includes("privateExtendedProperty"),
    )!;
    expect(
      new URL(listed.url).searchParams.get("privateExtendedProperty"),
    ).toBe(`vaCaller=${CALLER}`);
  });

  test("cancelling another caller's event is refused and nothing is deleted", async () => {
    const w = await approvedCalendarWorld(CALLER);
    override = (s) =>
      new URL(s.url).pathname.includes("/events/") && s.method === "GET"
        ? Response.json(appointment(OTHER_CALLER))
        : undefined;
    const result = await w.run("cancel_event", { eventId: APPT_ID });
    expect(result).toMatchObject({ ok: false });
    expect(writes((s) => s.method === "DELETE")).toEqual([]);
    expect(await lastStatus(w.scope)).toBe("failed");
  });

  test("a phone number supplied by the model is not accepted and never used", async () => {
    const w = await approvedCalendarWorld(CALLER);
    const result = await w.run("cancel_event", {
      eventId: APPT_ID,
      callerPhone: "+919876543210",
    });
    expect(result.ok).toBe(false);
    expect(providerCalls().filter((s) => s.url.includes("/events"))).toEqual(
      [],
    );
  });

  test("a call with no verified number (browser test call) cannot look up or change appointments", async () => {
    const w = await approvedCalendarWorld(null);
    const result = await w.run("list_events", window);
    expect(result).toMatchObject({ ok: false });
    expect(result.error).toMatch(/phone call/i);
    expect(providerCalls().filter((s) => s.url.includes("/events"))).toEqual(
      [],
    );
  });

  test("an ambiguous timeout on cancel is unknown and is not retried", async () => {
    const w = await approvedCalendarWorld(CALLER);
    override = (s) => {
      if (new URL(s.url).pathname.includes("/events/")) {
        if (s.method === "GET") return Response.json(appointment(CALLER));
        throw new DOMException("timed out", "TimeoutError");
      }
      return undefined;
    };
    const result = await w.run("cancel_event", { eventId: APPT_ID });
    expect(result.ok).toBe(false);
    expect(await lastStatus(w.scope)).toBe("unknown");
    expect(writes((s) => s.method === "DELETE")).toHaveLength(1);
  });
});
