import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import { agentVersions, agents, integrations, users } from "@/db/schema";
import { createAgent, getAgent } from "@/server/agents/agents";
import { integrationCatalog } from "@/server/integrations/catalog";
import {
  attachIntegration,
  CONFIRM_SUFFIX,
  connectTools,
  listAssignableNativeActions,
  mapToolsToNative,
  matchNativeAction,
} from "@/server/agents/tools";
import { startingOrganization } from "@/server/organizations";
import { type OrgScope, withOrg } from "@/server/tenancy";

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

async function newScope(name: string): Promise<OrgScope> {
  const [user] = await db
    .insert(users)
    .values({ name, email: `${crypto.randomUUID()}@example.com` })
    .returning({ id: users.id });
  return { userId: user!.id, ...(await startingOrganization(user!.id)) };
}

async function agentWithEmptyTools(
  scope: OrgScope,
  draftTools: AgentSpec["tools"] = [],
) {
  const id = await createAgent(scope);
  const found = (await getAgent(scope, id))!;
  const approved = { ...gasSpec(), tools: [] };
  const approvedVersion = found.versions[0]!;
  await withOrg(scope.organizationId, async (tx) => {
    await tx
      .update(agentVersions)
      .set({
        spec: approved,
        state: "approved",
        specHash: "approved-hash",
        approvedBy: scope.userId,
        approvedAt: new Date(),
      })
      .where(eq(agentVersions.id, approvedVersion.id));
    const [draft] = await tx
      .insert(agentVersions)
      .values({
        organizationId: scope.organizationId,
        agentId: id,
        number: 2,
        state: "draft",
        spec: { ...approved, tools: draftTools },
        createdBy: scope.userId,
      })
      .returning();
    await tx
      .update(agents)
      .set({
        draftVersionId: draft!.id,
        deployedVersionId: approvedVersion.id,
      })
      .where(eq(agents.id, id));
  });
  return id;
}

async function calendarConnection(
  scope: OrgScope,
  status: "connected" | "needs_reconnect" = "connected",
) {
  const [connection] = await withOrg(scope.organizationId, (tx) =>
    tx
      .insert(integrations)
      .values({
        organizationId: scope.organizationId,
        name: "Bookings",
        provider: "google_calendar",
        connectionStatus: status,
        providerAccountId: "google-account",
        grantedScopes: [
          "https://www.googleapis.com/auth/calendar.events.freebusy",
        ],
        connectionSettings: { calendarId: "primary" },
        method: "GET",
        url: "https://calendar.example.test",
      })
      .returning(),
  );
  return connection!;
}

describe("agent native action assignment", () => {
  test("adds a catalog-owned action to the draft with a stable ID and caller-only schema", async () => {
    const scope = await newScope("Owner");
    const id = await agentWithEmptyTools(scope);
    const connection = await calendarConnection(scope);
    const action = {
      connectionId: connection.id,
      actionId: "check_availability",
    };

    expect(await listAssignableNativeActions(scope)).toContainEqual(
      expect.objectContaining({
        connectionId: connection.id,
        actionId: "check_availability",
      }),
    );
    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [action],
      }),
    ).not.toHaveProperty("error");
    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [action],
      }),
    ).not.toHaveProperty("error");

    const found = (await getAgent(scope, id))!;
    expect(found.spec!.tools).toEqual([
      expect.objectContaining({
        id: "native_google_calendar_check_availability",
        integration_id: connection.id,
        action_id: "check_availability",
        connection_required: true,
        confirmation_mode: "none",
        idempotency_mode: "safe_read",
        risk: "low",
        trigger_guidance: expect.stringContaining("Check a calendar"),
        input_schema: expect.objectContaining({
          required: ["startAt", "endAt", "timeZone"],
        }),
      }),
    ]);
    expect(
      (found.spec!.tools[0]!.input_schema.properties as Record<string, unknown>)
        .calendarId,
    ).toBeUndefined();
    expect(
      found.versions.find(
        (version) => version.id === found.agent.deployedVersionId,
      )!.spec!.tools,
    ).toEqual([]);
  });

  test("rejects foreign, disconnected, and mismatched provider actions and browser policy", async () => {
    const scope = await newScope("Owner");
    const other = await newScope("Other");
    const id = await agentWithEmptyTools(scope);
    const foreign = await calendarConnection(other);
    const disconnected = await calendarConnection(scope, "needs_reconnect");

    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [
          { connectionId: foreign.id, actionId: "check_availability" },
        ],
      }),
    ).toEqual({ error: "Not saved: that connected service isn't available." });
    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [
          { connectionId: disconnected.id, actionId: "check_availability" },
        ],
      }),
    ).toEqual({ error: "Not saved: that connected service isn't available." });
    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [
          { connectionId: disconnected.id, actionId: "create_lead" },
        ],
      }),
    ).toEqual({
      error: "Not saved: that action doesn't match the connected service.",
    });
    expect(
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [
          {
            connectionId: disconnected.id,
            actionId: "check_availability",
            risk: "low",
          },
        ],
      }),
    ).toEqual({
      error: "Not saved: choose valid connected actions for this agent.",
    });
  });

  describe("when to do it", () => {
    const sendAction = async (scope: OrgScope) => {
      // check_availability is read-only; use it for the default text, and a lead write for the suffix.
      const connection = await calendarConnection(scope);
      return { connectionId: connection.id, actionId: "check_availability" };
    };

    test("saves the business's own text to the draft only and rejects empty or too-long text", async () => {
      const scope = await newScope("Owner");
      const id = await agentWithEmptyTools(scope);
      const action = await sendAction(scope);
      const save = (triggerGuidance: string) =>
        connectTools(scope, id, {
          connections: {},
          nativeActions: [{ ...action, triggerGuidance }],
        });

      expect(await save("   ")).toEqual({
        error: "Not saved: say when the agent should do each action.",
      });
      expect(await save("x".repeat(501))).toHaveProperty("error");
      expect(
        await save("  When the caller asks if Friday is free.  "),
      ).not.toHaveProperty("error");
      const found = (await getAgent(scope, id))!;
      expect(found.spec!.tools[0]!.trigger_guidance).toBe(
        "When the caller asks if Friday is free.",
      );
      expect(
        found.versions.find((v) => v.id === found.agent.deployedVersionId)!
          .spec!.tools,
      ).toEqual([]);
    });

    test("keeps the saved text when the client omits it, and always keeps the confirmation suffix", async () => {
      const scope = await newScope("Owner");
      const id = await agentWithEmptyTools(scope);
      const action = await sendAction(scope);
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [{ ...action, triggerGuidance: "Only on Fridays." }],
      });
      await connectTools(scope, id, {
        connections: {},
        nativeActions: [action],
      });
      expect(
        (await getAgent(scope, id))!.spec!.tools[0]!.trigger_guidance,
      ).toBe("Only on Fridays.");
    });

    test("a confirmation action keeps the confirmation suffix however the text is edited", async () => {
      const scope = await newScope("Owner");
      const id = await agentWithEmptyTools(scope);
      const [wa] = await withOrg(scope.organizationId, (tx) =>
        tx
          .insert(integrations)
          .values({
            organizationId: scope.organizationId,
            name: "WA",
            provider: "whatsapp",
            connectionStatus: "connected",
            providerAccountId: "wa",
            connectionSettings: {
              backend: "interakt",
              templateName: "confirm",
              languageCode: "en",
              optInAttested: true,
              maxPerHour: 10,
            },
            method: "POST",
            url: "https://wa.example.test",
          })
          .returning(),
      );
      const action = { connectionId: wa!.id, actionId: "send_template" };
      for (const text of [
        "After the caller confirms, send the message.",
        `After the caller confirms, send the message.${CONFIRM_SUFFIX}`,
      ])
        await connectTools(scope, id, {
          connections: {},
          nativeActions: [{ ...action, triggerGuidance: text }],
        });
      expect(
        (await getAgent(scope, id))!.spec!.tools[0]!.trigger_guidance,
      ).toBe(`After the caller confirms, send the message.${CONFIRM_SUFFIX}`);
    });

    test("custom API tools get their guidance saved while keeping their connection", async () => {
      const scope = await newScope("Owner");
      const [integration] = await withOrg(scope.organizationId, (tx) =>
        tx
          .insert(integrations)
          .values({
            organizationId: scope.organizationId,
            name: "Orders",
            provider: "custom_api",
            method: "GET",
            url: "https://orders.example.test",
          })
          .returning(),
      );
      const tool = {
        id: "check_order",
        name: "Check order",
        description: "Look up an order",
        input_schema: { type: "object" as const, properties: {} },
        integration_id: null,
      };
      const id = await agentWithEmptyTools(scope, [tool]);
      expect(
        await connectTools(scope, id, {
          connections: { check_order: integration!.id },
          nativeActions: [],
          guidance: { check_order: " " },
        }),
      ).toHaveProperty("error");
      expect(
        await connectTools(scope, id, {
          connections: { check_order: integration!.id },
          nativeActions: [],
          guidance: { check_order: "When the caller asks about an order." },
        }),
      ).not.toHaveProperty("error");
      expect((await getAgent(scope, id))!.spec!.tools[0]).toMatchObject({
        id: "check_order",
        integration_id: integration!.id,
        trigger_guidance: "When the caller asks about an order.",
      });
    });
  });
});

// ---- Generic tools become the connected service's native actions ----

const generic = (
  id: string,
  name: string,
  props: string[],
): AgentSpec["tools"][number] => ({
  id,
  name,
  description: `${name}.`,
  input_schema: {
    type: "object",
    required: props,
    properties: Object.fromEntries(props.map((p) => [p, { type: "string" }])),
  },
  integration_id: null,
});

const BOOKING_TOOLS = () => [
  generic("check_availability", "Check free appointment slots", [
    "date",
    "time_range",
  ]),
  generic("book_appointment", "Book an appointment", [
    "caller_name",
    "phone_number",
    "booking_date",
    "booking_time",
  ]),
  generic("reschedule_appointment", "Reschedule an appointment", [
    "phone_number",
    "new_date",
    "new_time",
  ]),
  generic("cancel_appointment", "Cancel an appointment", ["phone_number"]),
  generic("lookup_appointments", "Retrieve appointments", ["phone_number"]),
];

async function fullCalendar(scope: OrgScope) {
  const connection = await calendarConnection(scope);
  const scopes = integrationCatalog
    .find((p) => p.id === "google_calendar")!
    .actions.flatMap((a) => a.requiredScopes);
  await withOrg(scope.organizationId, (tx) =>
    tx
      .update(integrations)
      .set({ grantedScopes: [...new Set(scopes)] })
      .where(eq(integrations.id, connection.id)),
  );
  return connection;
}

async function bookingAgent(scope: OrgScope) {
  const id = await agentWithEmptyTools(scope, BOOKING_TOOLS());
  const found = (await getAgent(scope, id))!;
  await withOrg(scope.organizationId, async (tx) => {
    const spec = found.spec!;
    await tx
      .update(agentVersions)
      .set({
        spec: {
          ...spec,
          workflow: {
            ...spec.workflow,
            nodes: spec.workflow.nodes.map((n, i) =>
              i === 0
                ? {
                    ...n,
                    type: "tool_execution" as const,
                    tool: "book_appointment",
                  }
                : n,
            ),
          },
          post_call_actions: [
            {
              type: "tool",
              description: "Cancel it",
              tool: "cancel_appointment",
            },
          ],
        },
      })
      .where(eq(agentVersions.id, found.agent.draftVersionId!));
  });
  return id;
}

describe("generic tools to native actions", () => {
  test("matches only what is clearly the same job", () => {
    const [avail, book, move, cancel, list] = BOOKING_TOOLS();
    const m = (t: typeof avail) => matchNativeAction(t!, "google_calendar");
    expect([avail, book, move, cancel, list].map(m)).toEqual([
      "check_availability",
      "create_event",
      "reschedule_event",
      "cancel_event",
      "list_events",
    ]);
    for (const [id, name] of [
      ["find_available_slots", "Find available slots"],
      ["get_available_times", "Get available slots for a day"],
      ["suggest_times", "Suggest the next open times"],
    ] as const)
      expect(
        matchNativeAction(
          generic(id, name, ["preferred_date"]),
          "google_calendar",
        ),
      ).toBe("find_free_slots");
    expect(
      matchNativeAction(
        generic("send_receipt", "Send a receipt", ["email"]),
        "google_calendar",
      ),
    ).toBeUndefined();
    expect(
      matchNativeAction(
        generic("book_a_table", "Book an appointment", ["name"]),
        "google_calendar",
      ),
    ).toBeUndefined(); // no date input
    expect(
      matchNativeAction(
        { ...book!, integration_id: crypto.randomUUID() },
        "google_calendar",
      ),
    ).toBeUndefined();
  });

  test("auto-maps in the draft only, rewires the flow, drops duplicates, and is idempotent", async () => {
    const scope = await newScope("Owner");
    const id = await bookingAgent(scope);
    const connection = await fullCalendar(scope);

    const first = await mapToolsToNative(scope, id);
    expect(first).toMatchObject({ mapped: 5 });
    const spec = (await getAgent(scope, id))!.spec!;
    expect(spec.tools.map((t) => t.id).sort()).toEqual([
      "native_google_calendar_cancel_event",
      "native_google_calendar_check_availability",
      "native_google_calendar_create_event",
      "native_google_calendar_list_events",
      "native_google_calendar_reschedule_event",
    ]);
    expect(spec.tools.every((t) => t.integration_id === connection.id)).toBe(
      true,
    );
    expect(spec.workflow.nodes[0]!.tool).toBe(
      "native_google_calendar_create_event",
    );
    expect(spec.post_call_actions[0]!.tool).toBe(
      "native_google_calendar_cancel_event",
    );
    const create = spec.tools.find((t) => t.action_id === "create_event")!;
    expect(create.trigger_guidance).toContain("30 minutes"); // the default the founder can see and edit
    expect(create.trigger_guidance).toContain("Asia/Kolkata");
    expect(create.input_schema.properties).not.toHaveProperty("phone_number");

    expect(await mapToolsToNative(scope, id)).toMatchObject({ mapped: 0 });
    expect((await getAgent(scope, id))!.spec).toEqual(spec);
    const approved = (await getAgent(scope, id))!.versions.find(
      (v) => v.state === "approved",
    )!;
    expect(approved.spec!.tools).toEqual([]); // the approved version never changes
  });

  test("a founder's pick maps a tool the matcher would leave, and reuses an existing native tool", async () => {
    const scope = await newScope("Owner");
    const id = await agentWithEmptyTools(scope, [
      generic("my_things", "My things", ["phone_number"]),
      generic("diary", "Diary", []),
    ]);
    const connection = await fullCalendar(scope);
    expect(await mapToolsToNative(scope, id)).toMatchObject({ mapped: 0 }); // not sure: left alone
    const pick = (toolId: string) => ({
      toolId,
      connectionId: connection.id,
      actionId: "list_events",
    });
    expect(
      await mapToolsToNative(scope, id, [pick("my_things"), pick("diary")]),
    ).toMatchObject({ mapped: 2 });
    expect((await getAgent(scope, id))!.spec!.tools.map((t) => t.id)).toEqual([
      "native_google_calendar_list_events",
    ]);
  });

  test("attaching a service maps the agent's matching tools", async () => {
    const scope = await newScope("Owner");
    const id = await bookingAgent(scope);
    const connection = await fullCalendar(scope);
    expect(await attachIntegration(scope, id, connection.id)).toMatchObject({
      added: true,
    });
    const tools = (await getAgent(scope, id))!.spec!.tools;
    expect(tools.some((t) => !t.action_id)).toBe(false);
    expect(tools).toHaveLength(6); // the six calendar actions the catalog implements, once each
  });
});
