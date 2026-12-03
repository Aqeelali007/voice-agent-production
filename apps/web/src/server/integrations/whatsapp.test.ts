import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec, Tool } from "@voice/agent-config";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import {
  agentActionGrants,
  agents,
  agentVersions,
  calls,
  integrationCredentials,
  integrationExecutions,
  integrations,
  users,
} from "@/db/schema";
import { canonical } from "@/lib/versions";
import { createAgent } from "@/server/agents/agents";
import { getIntegrationAction } from "@/server/integrations/catalog";
import { executeCoordinatedTool } from "@/server/integrations/execute";
import * as http from "@/server/integrations/http";
import { sendWhatsAppTemplate } from "@/server/integrations/providers/whatsapp";
import { openSecret } from "@/server/integrations/secrets";
import {
  connectWhatsApp,
  integrationSetupComplete,
} from "@/server/integrations/setup";
import { startingOrganization } from "@/server/organizations";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

vi.mock("@/server/integrations/http", async (original) => ({
  ...(await original<typeof import("@/server/integrations/http")>()),
  callEndpoint: vi.fn(),
}));
const callEndpoint = vi.mocked(http.callEndpoint);

const KEY = "SECRET-KEY-1234567890";
const ok = (body: unknown, status = 200) => ({ ok: true, status, ms: 3, body });
const bad = (status: number, body: unknown = {}) => ({
  ok: false,
  status,
  ms: 3,
  body,
  error: `The endpoint answered with error ${status}.`,
});
const lastCall = () => callEndpoint.mock.calls.at(-1)![0];

const base = {
  secret: KEY,
  templateName: "booking_confirm",
  languageCode: "en",
  optInAttested: true,
  maxPerHour: 100,
};
const backends = {
  meta: { backend: "meta", phoneNumberId: "1234567890", ...base },
  interakt: { backend: "interakt", ...base },
  aisensy: { backend: "aisensy", ...base },
  custom: {
    backend: "custom",
    customUrl: "https://sms.example.com/send",
    customAuth: "bearer",
    customBody: JSON.stringify({
      to: "{{to}}",
      tpl: "{{templateName}}",
      values: "{{params}}",
      name: "{{recipientName}}",
    }),
    customMessageIdPath: "data.id",
    ...base,
  },
} as const;
const send = { to: "+919876543210", bodyParams: ["Asha", "5 pm"] };

async function newScope(role: "owner" | "member" = "owner"): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name: "Owner", email: `${randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)), role };
}

async function connect(
  scope: OrgScope,
  input: Record<string, unknown> = backends.meta,
) {
  if (input.backend === "meta")
    callEndpoint.mockResolvedValueOnce(
      ok({ verified_name: "Acme", display_phone_number: "+91 98765 43210" }),
    );
  const result = await connectWhatsApp(scope, input);
  callEndpoint.mockClear();
  const [row] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(integrations).where(eq(integrations.provider, "whatsapp")),
  );
  return { result, row };
}

const sendTo = (scope: OrgScope, id: string, input = send) =>
  sendWhatsAppTemplate(scope, id, {
    ...input,
    templateName: "booking_confirm",
    languageCode: "en",
  });

beforeEach(() => {
  vi.stubEnv("CREDENTIALS_KEY", randomBytes(32).toString("base64"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("whatsapp catalog", () => {
  const action = getIntegrationAction("whatsapp", "send_template");
  test("defaults are high-risk, confirmed, idempotent and scope-free", () => {
    expect(action).toMatchObject({
      access: "write",
      risk: "high",
      confirmationPolicy: "caller_confirmation",
      idempotency: "application_key",
      requiredScopes: [],
      implementationState: "implemented",
    });
  });
  test("input accepts only E.164, <=10 params and no extra fields", () => {
    const parse = (v: object) =>
      action.inputSchema.schema.safeParse({
        templateName: "t",
        languageCode: "en",
        bodyParams: [],
        to: "+919876543210",
        ...v,
      }).success;
    expect(parse({})).toBe(true);
    expect(parse({ to: "9876543210" })).toBe(false);
    expect(parse({ to: "+91 98765" })).toBe(false);
    expect(parse({ bodyParams: Array(11).fill("x") })).toBe(false);
    expect(parse({ bodyParams: ["x".repeat(1025)] })).toBe(false);
    expect(parse({ url: "https://evil.example" })).toBe(false);
  });
});

describe("whatsapp setup", () => {
  test("non-managers and missing consent create no row", async () => {
    const member = await newScope("member");
    expect((await connect(member)).result).toMatchObject({
      error: expect.any(String),
    });
    const owner = await newScope();
    const noConsent = await connect(owner, {
      ...backends.meta,
      optInAttested: false,
    });
    expect(noConsent.result.error).toMatch(/agreed/);
    expect(noConsent.row).toBeUndefined();
    expect(callEndpoint).not.toHaveBeenCalled();
  });

  test("a failed Meta check creates no row and never echoes the token", async () => {
    const scope = await newScope();
    callEndpoint.mockResolvedValueOnce(
      bad(401, { error: { code: 190, message: KEY } }),
    );
    const result = await connectWhatsApp(scope, backends.meta);
    expect(result.error).toBeDefined();
    expect(JSON.stringify(result)).not.toContain(KEY);
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrations),
    );
    expect(rows.filter((r) => r.provider === "whatsapp")).toHaveLength(0);
  });

  test("saves sealed static_token credentials; the key is only in the Authorization header", async () => {
    const scope = await newScope();
    callEndpoint.mockResolvedValueOnce(ok({ verified_name: "Acme" }));
    expect(await connectWhatsApp(scope, backends.meta)).toEqual({
      saved: true,
    });
    expect(lastCall()).toMatchObject({
      method: "GET",
      headers: { authorization: `Bearer ${KEY}` },
    });
    const [row] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrations)
        .where(eq(integrations.provider, "whatsapp")),
    );
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationCredentials)
        .where(eq(integrationCredentials.integrationId, row!.id)),
    );
    expect(credential).toMatchObject({
      credentialKind: "static_token",
      credentialState: "ready",
    });
    expect(credential!.secret).not.toContain(KEY);
    expect(openSecret(credential!.secret, row!.id)).toBe(KEY);
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(integrationSetupComplete(row!)).toBe(true);
    expect(
      integrationSetupComplete({
        ...row!,
        connectionSettings: {
          ...row!.connectionSettings,
          optInAttested: false,
        },
      }),
    ).toBe(false);
  });

  test.each([
    ["http address", { customUrl: "http://sms.example.com/x" }],
    ["userinfo", { customUrl: "https://u:p@sms.example.com/x" }],
    ["private address", { customUrl: "https://10.0.0.5/x" }],
    [
      "spliced placeholder",
      { customBody: '{"to":"{{to}}","m":"Hi {{params}}"}' },
    ],
    ["placeholder key", { customBody: '{"to":"{{to}}","{{secret}}":1}' }],
    ["no {{to}}", { customBody: '{"x":"y"}' }],
    [
      "secret without body auth",
      { customBody: '{"to":"{{to}}","k":"{{secret}}"}' },
    ],
    ["bad header", { customAuth: "header", customAuthName: "Host" }],
  ])("custom backend rejects %s", async (_name, patch) => {
    const scope = await newScope();
    const { result, row } = await connect(scope, {
      ...backends.custom,
      ...patch,
    });
    expect(result.error).toBeDefined();
    expect(row).toBeUndefined();
  });
});

describe("whatsapp requests and answers", () => {
  test.each([
    [
      "meta",
      "https://graph.facebook.com/v25.0/1234567890/messages",
      { authorization: `Bearer ${KEY}` },
      ok({ messages: [{ id: "wamid.1" }] }),
      "wamid.1",
    ],
    [
      "interakt",
      "https://api.interakt.ai/v1/public/message/",
      { authorization: `Basic ${KEY}` },
      ok({ result: true, id: "ik-1" }, 201),
      "ik-1",
    ],
    [
      "aisensy",
      "https://backend.aisensy.com/campaign/t1/api/v2",
      {},
      ok({ ok: true }),
      null,
    ],
    [
      "custom",
      "https://sms.example.com/send",
      { authorization: `Bearer ${KEY}` },
      ok({ data: { id: 77 } }),
      "77",
    ],
  ] as const)(
    "%s request shape and success",
    async (name, url, headers, answer, id) => {
      const scope = await newScope();
      const { row } = await connect(scope, backends[name]);
      callEndpoint.mockResolvedValueOnce(answer);
      const result = await sendTo(scope, row!.id);
      expect(result).toEqual({
        kind: "whatsapp_message",
        messageId: id,
        to: send.to,
      });
      const call = lastCall();
      expect(call).toMatchObject({ method: "POST", url, headers });
      const body = call.input as Record<string, unknown>;
      if (name === "meta")
        expect(body).toMatchObject({
          messaging_product: "whatsapp",
          to: send.to,
          type: "template",
          template: {
            name: "booking_confirm",
            language: { code: "en" },
            components: [
              {
                type: "body",
                parameters: [
                  { type: "text", text: "Asha" },
                  { type: "text", text: "5 pm" },
                ],
              },
            ],
          },
        });
      if (name === "interakt")
        expect(body).toEqual({
          countryCode: "+91",
          phoneNumber: "9876543210",
          type: "Template",
          template: {
            name: "booking_confirm",
            languageCode: "en",
            bodyValues: ["Asha", "5 pm"],
          },
        });
      if (name === "aisensy")
        expect(body).toEqual({
          apiKey: KEY,
          campaignName: "booking_confirm",
          destination: "919876543210",
          userName: "Customer",
          templateParams: ["Asha", "5 pm"],
        });
      if (name === "custom")
        expect(body).toEqual({
          to: send.to,
          tpl: "booking_confirm",
          values: ["Asha", "5 pm"],
          name: "",
        });
    },
  );

  test("error mapping, retryability and unknown outcomes", async () => {
    const scope = await newScope();
    const { row } = await connect(scope);
    const meta = (code: number, status = 400) =>
      bad(status, { error: { code } });
    const cases: [
      http.EndpointResult,
      string,
      boolean,
      "failed" | "unknown",
    ][] = [
      [meta(131047), "window_closed", false, "failed"],
      [meta(130429, 429), "rate_limited", true, "failed"],
      [meta(131026), "recipient_unreachable", false, "failed"],
      [meta(132001), "template_error", false, "failed"],
      [meta(131049), "recipient_unreachable", false, "failed"],
      [bad(500), "outcome_unknown", false, "unknown"],
      [
        {
          ok: false,
          ms: 1,
          error: "The endpoint didn't answer within 10 seconds.",
        },
        "outcome_unknown",
        false,
        "unknown",
      ],
      [
        {
          ok: false,
          ms: 1,
          error: "That address is private or internal, so it can't be called.",
        },
        "not_sent",
        false,
        "failed",
      ],
      [ok({ unexpected: true }), "invalid_response", false, "unknown"],
      [ok("x… (cut at 64 KB)"), "invalid_response", false, "unknown"],
    ];
    for (const [answer, code, retryable, outcome] of cases) {
      callEndpoint.mockResolvedValueOnce(answer);
      const error = await sendTo(scope, row!.id).catch((e) => e);
      expect(error).toMatchObject({ code, retryable, outcome });
    }
    callEndpoint.mockResolvedValueOnce(meta(190, 401));
    await expect(sendTo(scope, row!.id)).rejects.toMatchObject({
      code: "invalid_credentials",
    });
    const [credential] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationCredentials),
    );
    expect(credential!.credentialState).toBe("invalid");
    await expect(sendTo(scope, row!.id)).rejects.toMatchObject({
      code: "credential_unavailable",
    });
  });

  test("Interakt 429 is retryable", async () => {
    const scope = await newScope();
    const { row } = await connect(scope, backends.interakt);
    callEndpoint.mockResolvedValueOnce(bad(429));
    await expect(sendTo(scope, row!.id)).rejects.toMatchObject({
      retryable: true,
      outcome: "failed",
    });
  });

  test("the AiSensy key never reaches errors or results", async () => {
    const scope = await newScope();
    const { row } = await connect(scope, backends.aisensy);
    for (const answer of [
      bad(400, { message: `bad apiKey ${KEY}`, apiKey: KEY }),
      bad(500, KEY),
      { ok: false, ms: 1, error: `failed for ${KEY}` },
      ok({ success: false, apiKey: KEY }),
    ]) {
      callEndpoint.mockResolvedValueOnce(answer);
      const error = await sendTo(scope, row!.id).catch((e) => e);
      expect(JSON.stringify({ m: error.message, c: error.code })).not.toContain(
        KEY,
      );
    }
    callEndpoint.mockResolvedValueOnce(ok({ id: KEY })); // an echoed key is not taken as a message id
    const done = await sendTo(scope, row!.id);
    expect(JSON.stringify(done)).not.toContain(KEY);
  });

  test("custom templates substitute structurally; caller text cannot alter the JSON", async () => {
    const scope = await newScope();
    const { row } = await connect(scope, backends.custom);
    callEndpoint.mockResolvedValueOnce(ok({}));
    const hostile = ['"},"admin":true,"x":{"', "{{secret}}", "{{params}}"];
    await sendWhatsAppTemplate(scope, row!.id, {
      to: send.to,
      templateName: "booking_confirm",
      languageCode: "en",
      bodyParams: hostile,
      recipientName: "{{secret}}",
    });
    const body = lastCall().input;
    expect(body).toEqual({
      to: send.to,
      tpl: "booking_confirm",
      values: hostile,
      name: "{{secret}}",
    });
    expect(JSON.stringify(body)).not.toContain(KEY);
  });

  test("a custom address that resolves private is refused by callEndpoint (SSRF)", async () => {
    const scope = await newScope();
    const { row } = await connect(scope, backends.custom);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({
          connectionSettings: {
            ...row!.connectionSettings,
            customUrl: "https://10.0.0.5/send",
          },
        })
        .where(eq(integrations.id, row!.id)),
    );
    // Bypass setup (which also refuses it) to prove the send path blocks it too. Sending must be refused.
    callEndpoint.mockImplementationOnce(
      (await vi.importActual<typeof http>("@/server/integrations/http"))
        .callEndpoint,
    );
    await expect(sendTo(scope, row!.id)).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(callEndpoint).toHaveBeenCalledTimes(0);
    // And the transport itself still blocks it.
    const actual = await vi.importActual<typeof http>(
      "@/server/integrations/http",
    );
    expect(
      await actual.callEndpoint({
        method: "POST",
        url: "https://10.0.0.5/send",
        headers: {},
        input: {},
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("private") });
  });
});

// ---- the coordinated path ---------------------------------------------------------------------------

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

async function world(settings: Record<string, unknown> = backends.meta) {
  const scope = await newScope();
  const { row } = await connect(scope, settings);
  const tool: Tool = {
    id: "native_whatsapp_send_template",
    name: "Send WhatsApp template",
    description: "Send a WhatsApp template.",
    input_schema: {
      type: "object",
      properties: { to: { type: "string" }, bodyParams: { type: "array" } },
      required: ["to", "bodyParams"],
    },
    integration_id: row!.id,
    action_id: "send_template",
    connection_required: true,
    trigger_guidance: "Use it.",
    confirmation_mode: "caller_confirmation",
    idempotency_mode: "application_key",
    risk: "high",
  };
  const agentId = await createAgent(scope);
  const spec = gasSpec();
  spec.tools = [tool];
  const specHash = createHash("sha256")
    .update(JSON.stringify(canonical(spec)))
    .digest("hex");
  const [agent] = await withOrg(scope.organizationId, (tx) =>
    tx.select().from(agents).where(eq(agents.id, agentId)),
  );
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version: agent!.draftVersionId!,
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  await withOrg(scope.organizationId, async (tx) => {
    await tx
      .update(agentVersions)
      .set({
        spec,
        state: "approved",
        specHash,
        approvedBy: scope.userId,
        approvedAt: new Date(),
      })
      .where(eq(agentVersions.id, session.version));
    await tx.insert(calls).values({
      id: session.sid,
      organizationId: scope.organizationId,
      agentId,
      versionId: session.version,
      mode: "voice",
    });
    await tx.insert(agentActionGrants).values({
      organizationId: scope.organizationId,
      agentId,
      agentVersionId: session.version,
      integrationId: row!.id,
      provider: "whatsapp",
      actionId: "send_template",
    });
  });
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
  return { scope, row: row!, run };
}

describe("whatsapp coordinated execution", () => {
  test("replaying an attempt sends once and returns the stored result", async () => {
    const { run } = await world();
    callEndpoint.mockResolvedValue(ok({ messages: [{ id: "wamid.9" }] }));
    const key = randomUUID();
    const first = await run(send, key);
    const second = await run(send, key);
    expect(first).toMatchObject({
      ok: true,
      body: { kind: "whatsapp_message", messageId: "wamid.9" },
    });
    expect(second).toMatchObject({ ok: true, body: { messageId: "wamid.9" } });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test("the model cannot override the pinned template or backend fields", async () => {
    const { run } = await world();
    callEndpoint.mockResolvedValue(ok({ messages: [{ id: "w" }] }));
    expect(
      await run({
        ...send,
        templateName: "other",
        url: "https://evil.example",
      }),
    ).toMatchObject({ ok: false });
    expect(await run({ ...send, templateName: "other" })).toMatchObject({
      ok: true,
    });
    expect(lastCall().input).toMatchObject({
      template: { name: "booking_confirm" },
    });
  });

  test("a timeout is unknown, not retried, and replays as unknown", async () => {
    const { scope, run } = await world();
    callEndpoint.mockResolvedValue({
      ok: false,
      ms: 1,
      error: "The endpoint didn't answer within 10 seconds.",
    });
    const key = randomUUID();
    expect(await run(send, key)).toMatchObject({ ok: false, retryable: false });
    expect(await run(send, key)).toMatchObject({ ok: false, retryable: false });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    const [execution] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(integrationExecutions),
    );
    expect(execution!.status).toBe("unknown");
  });

  test("a 429 fails as retryable with a fixed message", async () => {
    const { run } = await world();
    callEndpoint.mockResolvedValue(
      bad(429, { error: { code: 130429, message: KEY } }),
    );
    const result = await run(send);
    expect(result).toMatchObject({ ok: false, retryable: true });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  test("changed settings are rejected for the same attempt key", async () => {
    const { scope, row, run } = await world();
    callEndpoint.mockResolvedValue(ok({ messages: [{ id: "w" }] }));
    const key = randomUUID();
    await run(send, key);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(integrations)
        .set({
          connectionSettings: {
            ...row.connectionSettings,
            templateName: "changed",
          },
        })
        .where(eq(integrations.id, row.id)),
    );
    expect(await run(send, key)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/different input/),
    });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
  });

  test("a revoked grant or disconnected connection blocks the send", async () => {
    const { scope, row, run } = await world();
    callEndpoint.mockResolvedValue(ok({ messages: [{ id: "w" }] }));
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentActionGrants)
        .set({ enabled: false, revokedAt: new Date(), revocationReason: "off" })
        .where(eq(agentActionGrants.integrationId, row.id)),
    );
    expect(await run(send)).toMatchObject({ ok: false });
    expect(callEndpoint).not.toHaveBeenCalled();
  });

  test("maxPerHour caps sends", async () => {
    const { scope, row, run } = await world({
      ...backends.meta,
      maxPerHour: 1,
    });
    callEndpoint.mockResolvedValue(ok({ messages: [{ id: "w" }] }));
    expect(await run(send)).toMatchObject({ ok: true });
    const second = await run(send);
    expect(second).toMatchObject({
      ok: false,
      error: expect.stringMatching(/hourly/),
    });
    expect(callEndpoint).toHaveBeenCalledTimes(1);
    const rows = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(integrationExecutions)
        .where(and(eq(integrationExecutions.integrationId, row.id))),
    );
    expect(rows).toHaveLength(2);
  });
});
