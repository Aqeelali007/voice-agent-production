import { readFileSync } from "node:fs";

import {
  type AgentSpec,
  DEFAULT_HANDOFF,
  DEFAULT_SPEECH,
} from "@voice/agent-config";
import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";

import { db } from "@/db";
import { agents, agentVersions, auditLogs, users } from "@/db/schema";
import {
  archiveAgent,
  createAgent,
  duplicateAgent,
  getAgent,
  listAgents,
  overview,
  saveDraftWorkflow,
} from "@/server/agents/agents";
import { connectTools } from "@/server/agents/tools";
import { saveVoice } from "@/server/agents/voice";
import { saveIntegration } from "@/server/integrations/integrations";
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

/** Puts a spec into an agent's draft version, as the builder will. */
async function giveSpec(scope: OrgScope, agentId: string, spec: AgentSpec) {
  await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, agentId));
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
  });
}

const setStatus = (scope: OrgScope, id: string, status: "ONLINE") =>
  withOrg(scope.organizationId, (tx) =>
    tx.update(agents).set({ status }).where(eq(agents.id, id)),
  );

describe("agents", () => {
  test("a new agent is a DRAFT with an empty draft version 1, and the creation is audited", async () => {
    const scope = await newScope("Owner");
    const id = await createAgent(scope);

    const found = await getAgent(scope, id);
    expect(found?.agent).toMatchObject({
      name: "Untitled agent",
      status: "DRAFT",
      createdBy: scope.userId,
    });
    expect(found?.versions).toMatchObject([
      { number: 1, state: "draft", spec: null },
    ]);
    expect(found?.agent.draftVersionId).toBe(found?.versions[0]?.id);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(auditLogs),
    );
    expect(log).toMatchObject([
      { action: "agent.created", targetId: id, actorId: scope.userId },
    ]);
  });

  test("another workspace can't list, open, copy or delete it", async () => {
    const owner = await newScope("Owner");
    const other = await newScope("Other");
    const id = await createAgent(owner);

    expect(await listAgents(other)).toEqual([]);
    expect(await getAgent(other, id)).toBeUndefined();
    expect(await duplicateAgent(other, id)).toBeUndefined();
    expect(await archiveAgent(other, id)).toMatchObject({ ok: false });
    expect((await listAgents(owner)).map((a) => a.id)).toEqual([id]);
  });

  test("the list shows the voice and languages from the agent's spec", async () => {
    const scope = await newScope("Owner");
    const id = await createAgent(scope);
    await giveSpec(scope, id, gasSpec());

    const [summary] = await listAgents(scope);
    expect(summary).toMatchObject({
      voice: "Kavitha · conversation",
      languages: ["Telugu", "English"],
    });
  });

  test("a copy is a separate agent with its own version 1, renamed, and never online", async () => {
    const scope = await newScope("Owner");
    const id = await createAgent(scope, "Gas helpline");
    await giveSpec(scope, id, gasSpec());
    await setStatus(scope, id, "ONLINE");

    const copyId = await duplicateAgent(scope, id);
    const copy = await getAgent(scope, copyId!);

    expect(copy?.agent).toMatchObject({
      name: "Copy of Gas helpline",
      status: "READY_FOR_REVIEW",
    });
    expect(copy?.versions).toHaveLength(1);
    expect(copy?.spec?.agent.name).toBe("Copy of Gas helpline");
    expect(copy?.spec?.workflow).toEqual(gasSpec().workflow);
  });

  test("deleting archives the agent; an online agent can't be deleted", async () => {
    const scope = await newScope("Owner");
    const keep = await createAgent(scope, "Live one");
    const drop = await createAgent(scope, "Old one");
    await setStatus(scope, keep, "ONLINE");

    expect(await archiveAgent(scope, keep)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/offline/),
    });
    expect(await archiveAgent(scope, drop)).toEqual({ ok: true });
    expect((await listAgents(scope)).map((a) => a.name)).toEqual(["Live one"]);
    expect(await getAgent(scope, drop)).toBeUndefined();
  });

  test("the overview counts agents by group and shows recent activity", async () => {
    const scope = await newScope("Asha");
    const live = await createAgent(scope, "Live");
    await createAgent(scope, "Draft");
    const gone = await createAgent(scope, "Gone");
    await setStatus(scope, live, "ONLINE");
    await archiveAgent(scope, gone);

    const { counts, activity } = await overview(scope);
    expect(counts).toEqual({ total: 2, online: 1, offline: 0, setup: 1 });
    expect(activity[0]).toMatchObject({
      action: "agent.archived",
      actor: "Asha",
      agent: "Gone",
    });
  });
});

describe("agent versions", () => {
  async function approvedVersion() {
    const scope = await newScope("Owner");
    const id = await createAgent(scope);
    await giveSpec(scope, id, gasSpec());
    const versionId = (await getAgent(scope, id))!.versions[0]!.id;
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, versionId)),
    );
    return { scope, versionId };
  }

  test("an approved version can't be changed (database trigger)", async () => {
    const { scope, versionId } = await approvedVersion();
    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentVersions)
          .set({ specHash: "other" })
          .where(eq(agentVersions.id, versionId)),
      ),
    ).rejects.toThrow();
  });

  test("a version can't be marked approved without its spec, hash, approver and time", async () => {
    const scope = await newScope("Owner");
    const id = await createAgent(scope);
    const versionId = (await getAgent(scope, id))!.versions[0]!.id;
    await expect(
      withOrg(scope.organizationId, (tx) =>
        tx
          .update(agentVersions)
          .set({ state: "approved" })
          .where(eq(agentVersions.id, versionId)),
      ),
    ).rejects.toThrow();
  });
});

describe("saving an edited flow", () => {
  async function designed(spec = gasSpec()) {
    const scope = await newScope("Owner");
    const id = await createAgent(scope);
    await giveSpec(scope, id, spec);
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(agents)
        .set({ status: "READY_FOR_REVIEW" })
        .where(eq(agents.id, id)),
    );
    return { scope, id };
  }

  test("a valid edit is saved with its layout, and the agent stays ready for review", async () => {
    const { scope, id } = await designed();
    const workflow = gasSpec().workflow;
    workflow.nodes[1] = {
      ...workflow.nodes[1]!,
      say: "నమస్కారం అండి!",
      position: { x: 40, y: 120 },
    };

    expect(await saveDraftWorkflow(scope, id, workflow)).toEqual({
      problems: 0,
    });
    const found = await getAgent(scope, id);
    expect(found?.spec?.workflow.nodes[1]).toMatchObject({
      say: "నమస్కారం అండి!",
      position: { x: 40, y: 120 },
    });
    expect(found?.agent.status).toBe("READY_FOR_REVIEW");
  });

  test("a flow with problems is saved, and the agent goes back to configuring", async () => {
    const { scope, id } = await designed();
    const workflow = gasSpec().workflow;
    workflow.edges = workflow.edges.filter((e) => e.id !== "e_greet");

    expect(
      (await saveDraftWorkflow(scope, id, workflow)).problems,
    ).toBeGreaterThan(0);
    expect((await getAgent(scope, id))?.agent.status).toBe("CONFIGURING");
  });

  test("an invalid flow is refused and nothing changes", async () => {
    const { scope, id } = await designed();
    const workflow = gasSpec().workflow;
    workflow.nodes[1] = { ...workflow.nodes[1]!, name: "" };

    expect(await saveDraftWorkflow(scope, id, workflow)).toEqual({
      error: "Not saved: Name can't be empty.",
    });
    expect(await saveDraftWorkflow(scope, id, "not a flow")).toMatchObject({
      error: expect.any(String),
    });
    expect((await getAgent(scope, id))?.spec?.workflow).toEqual(
      gasSpec().workflow,
    );
  });

  test("another workspace can't save into it", async () => {
    const { id } = await designed();
    const other = await newScope("Other");
    expect(await saveDraftWorkflow(other, id, gasSpec().workflow)).toEqual({
      error: "This agent doesn't exist.",
    });
  });

  test("voice and languages are saved into the draft and audited", async () => {
    const { scope, id } = await designed();
    const languages = {
      primary: "hi-IN",
      secondary: ["en-IN"],
      auto_detect: true,
      allow_switching: true,
      keep_english_terms: true,
    };
    const voice = {
      provider: "sarvam",
      voice_id: "aarti_hi_customer",
      speed: 1.1,
      pitch: -0.2,
    };

    expect(await saveVoice(scope, id, { languages, voice })).toEqual({
      problems: 0,
    });

    const found = await getAgent(scope, id);
    expect(found?.spec).toMatchObject({ languages, voice });
    expect(found?.spec?.workflow).toEqual(gasSpec().workflow);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "agent.voice_changed")),
    );
    expect(log).toMatchObject([{ targetId: id }]);
  });

  test("speech delivery is saved with the voice; left at the defaults, it isn't written", async () => {
    const plain = gasSpec();
    delete plain.speech;
    const { scope, id } = await designed(plain);
    const { languages, voice } = plain;
    const save = (speech: unknown) =>
      saveVoice(scope, id, { languages, voice, speech });
    const saved = async () => (await getAgent(scope, id))?.spec;

    expect(await save(DEFAULT_SPEECH)).toEqual({ problems: 0 });
    expect(await saved()).not.toHaveProperty("speech");

    const speech = {
      backchannel: { enabled: true, min_speech_secs: 4, cooldown_secs: 12 },
      match_caller_pace: false,
      honorific: "గారు",
      pronunciations: [{ word: "LPG", say_as: "ఎల్ పీ జీ" }],
    };
    expect(await save(speech)).toEqual({ problems: 0 });
    expect((await saved())?.speech).toEqual(speech);
    // Once an agent has speech settings, going back to the defaults is a change like any other.
    expect(await save(DEFAULT_SPEECH)).toEqual({ problems: 0 });
    expect((await saved())?.speech).toEqual(DEFAULT_SPEECH);

    for (const bad of [
      { ...speech, backchannel: { ...speech.backchannel, min_speech_secs: 1 } },
      { ...speech, pronunciations: [{ word: " ", say_as: "x" }] },
      { ...speech, tone: "warm" },
    ])
      expect(await save(bad)).toMatchObject({
        error: expect.stringMatching(/^Not saved: /),
      });
    expect((await saved())?.speech).toEqual(DEFAULT_SPEECH);
  });

  test("the call time limit and human handoff are saved into the draft and validated on the server", async () => {
    const plain = gasSpec();
    const { scope, id } = await designed(plain);
    const { languages, voice } = plain;
    const save = (settings: object) =>
      saveVoice(scope, id, { languages, voice, ...settings });
    const saved = async () => (await getAgent(scope, id))?.spec;
    const handoff = {
      enabled: true,
      team: "the duty manager",
      destination: "+91 40 1234 5678",
      hours: [{ days: ["mon", "sat"], opens: "09:00", closes: "18:00" }],
      timezone: "Asia/Kolkata",
      max_wait_secs: 45,
      fallback: "message",
      callback_allowed: false,
    };
    const off = {
      ...handoff,
      enabled: false,
      team: undefined,
      destination: undefined,
    };

    // At the defaults on an agent without them: nothing is written, so an untouched agent shows no change.
    expect(await save({ call_limit: null, handoff: DEFAULT_HANDOFF })).toEqual({
      problems: 0,
    });
    expect(await saved()).not.toHaveProperty("call_limit");
    expect(await saved()).not.toHaveProperty("handoff");
    // Switched off but with its own fallback: kept, since the agent offers that fallback when asked.
    expect(await save({ handoff: off })).toEqual({ problems: 0 });
    expect((await saved())?.handoff).toEqual(off);

    const call_limit = { max_seconds: 300, warn_seconds: 60 };
    expect(await save({ call_limit, handoff })).toEqual({ problems: 0 });
    expect(await saved()).toMatchObject({ call_limit, handoff });
    // Saving the voice alone leaves them as they are; null switches the limit off.
    expect(await save({})).toEqual({ problems: 0 });
    expect(await saved()).toMatchObject({ call_limit, handoff });
    expect(await save({ call_limit: null, handoff: off })).toEqual({
      problems: 0,
    });
    expect(await saved()).not.toHaveProperty("call_limit");
    expect((await saved())?.handoff).toEqual(off); // kept, switched off

    for (const [bad, message] of [
      [
        { call_limit: { max_seconds: 120, warn_seconds: 120 } },
        "The warning must come before the end of the call.",
      ],
      // Plain messages, in words that fit the form's minutes and seconds alike.
      [
        { call_limit: { max_seconds: 0, warn_seconds: 0 } },
        "The longest call must be from 1 minute to 2 hours.",
      ],
      [
        { call_limit: { max_seconds: 121 * 60, warn_seconds: 0 } },
        "The longest call must be from 1 minute to 2 hours.",
      ],
      [
        { call_limit: { max_seconds: 1200, warn_seconds: 601 } },
        "The warning must come from 0 seconds to 10 minutes before the end.",
      ],
      [
        { handoff: { ...handoff, max_wait_secs: 601 } },
        "The longest wait for someone to answer must be from 10 seconds to 10 minutes.",
      ],
      [
        {
          handoff: {
            ...handoff,
            hours: [{ days: ["mon"], opens: "09:00", closes: "09:00" }],
          },
        },
        "Opening and closing times must differ.",
      ],
      [
        { handoff: { ...handoff, destination: " " } },
        "Say where transfers go.",
      ],
      [
        { handoff: { ...handoff, destination: undefined } },
        "Say where transfers go.",
      ],
      [
        { handoff: { ...handoff, fallback: "callback" } },
        "A call back can't be the fallback unless call backs are allowed.",
      ],
      [
        { handoff: { ...handoff, timezone: "IST" } },
        "Choose a time zone from the list, like Asia/Kolkata.",
      ],
      [
        { handoff: { ...handoff, timezone: "asia/kolkata" } },
        "Choose a time zone from the list, like Asia/Kolkata.",
      ],
      [
        {
          handoff: {
            ...handoff,
            hours: [{ days: ["mon"], opens: "9am", closes: "18:00" }],
          },
        },
        undefined,
      ],
      [
        {
          handoff: {
            ...handoff,
            hours: [{ days: [], opens: "09:00", closes: "18:00" }],
          },
        },
        "Choose at least one day for each set of hours.",
      ],
      [
        { handoff: { ...handoff, max_wait_secs: 5 } },
        "The longest wait for someone to answer must be from 10 seconds to 10 minutes.",
      ],
      [{ handoff: { ...handoff, extra: true } }, undefined],
    ] as const)
      expect(await save(bad)).toEqual({
        error: message
          ? `Not saved: ${message}`
          : expect.stringMatching(/^Not saved: /),
      });
    expect((await saved())?.handoff).toEqual(off);
    expect(await saved()).not.toHaveProperty("call_limit");
  });

  test("call settings go into a new draft after an approval, leaving the approved version as it was", async () => {
    const { scope, id } = await designed();
    const approved = await withOrg(scope.organizationId, async (tx) => {
      const [agent] = await tx.select().from(agents).where(eq(agents.id, id));
      const [version] = await tx
        .update(agentVersions)
        .set({
          state: "approved",
          specHash: "hash",
          approvedBy: scope.userId,
          approvedAt: new Date(),
        })
        .where(eq(agentVersions.id, agent!.draftVersionId!))
        .returning();
      return version!;
    });
    const { languages, voice } = gasSpec();
    const call_limit = { max_seconds: 600, warn_seconds: 0 };
    expect(
      await saveVoice(scope, id, { languages, voice, call_limit }),
    ).toEqual({ problems: 0 });

    const found = await getAgent(scope, id);
    expect(found?.agent.draftVersionId).not.toBe(approved.id);
    expect(found?.spec?.call_limit).toEqual(call_limit);
    const [kept] = await withOrg(scope.organizationId, (tx) =>
      tx.select().from(agentVersions).where(eq(agentVersions.id, approved.id)),
    );
    expect(kept?.spec).toEqual(approved.spec);
    expect(kept?.spec).not.toHaveProperty("call_limit");

    const other = await newScope("Other");
    expect(
      await saveVoice(other, id, { languages, voice, call_limit: null }),
    ).toEqual({
      error: "This agent doesn't exist.",
    });
    expect((await getAgent(scope, id))?.spec?.call_limit).toEqual(call_limit);
  });

  test("your own Cartesia voice, from .env, can be saved; other Cartesia voices can't", async () => {
    const { scope, id } = await designed();
    const { languages } = gasSpec();
    const mine = "0b6f6e2a-7c1d-4e1a-9f3b-2d5c8a9e1f00";
    vi.stubEnv("CARTESIA_VOICE_ID", mine);
    vi.stubEnv("CARTESIA_API_KEY", "test-key");
    try {
      const voice = { provider: "cartesia", voice_id: mine, speed: 0.9 };
      expect(await saveVoice(scope, id, { languages, voice })).toEqual({
        problems: 0,
      });
      expect((await getAgent(scope, id))?.spec?.voice).toEqual(voice);
      expect(
        await saveVoice(scope, id, {
          languages,
          voice: { ...voice, voice_id: "someone-elses-voice" },
        }),
      ).toEqual({
        error: "Not saved: That voice isn't one of your Cartesia voices.",
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("tools are connected to the workspace's own integrations", async () => {
    const { scope, id } = await designed();
    const orders = {
      name: "Orders",
      method: "GET",
      url: "https://orders.example.in/status",
      auth: "none",
    };
    const saved = await saveIntegration(scope, undefined, orders);
    if (!("id" in saved)) throw new Error(saved.error);
    const elsewhere = await saveIntegration(
      await newScope("Other"),
      undefined,
      orders,
    );
    if (!("id" in elsewhere)) throw new Error(elsewhere.error);

    expect(
      await connectTools(scope, id, { check_delivery_status: saved.id }),
    ).toEqual({ problems: 0 });
    expect(
      await connectTools(scope, id, { create_order: elsewhere.id }),
    ).toEqual({
      error: "Not saved: that integration doesn't exist.",
    });

    const tools = (await getAgent(scope, id))?.spec?.tools;
    expect(
      tools?.find((t) => t.id === "check_delivery_status")?.integration_id,
    ).toBe(saved.id);
    expect(tools?.filter((t) => t.integration_id).length).toBe(1);
    const log = await withOrg(scope.organizationId, (tx) =>
      tx
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "agent.tools_connected")),
    );
    expect(log).toMatchObject([{ targetId: id }]);
  });

  test("settings the voice can't take, or contradictory languages, are refused", async () => {
    const { scope, id } = await designed();
    const { languages, voice } = gasSpec();
    const v3 = { provider: "sarvam", voice_id: "shubh", speed: 1 };

    expect(
      await saveVoice(scope, id, { languages, voice: { ...v3, pitch: 0.2 } }),
    ).toEqual({
      error: "Not saved: This voice's pitch can't be changed.",
    });
    expect(
      await saveVoice(scope, id, {
        languages: { ...languages, secondary: [languages.primary] },
        voice,
      }),
    ).toEqual({
      error:
        "Not saved: The primary language can't also be a secondary language.",
    });
    expect(await saveVoice(scope, id, "not settings")).toMatchObject({
      error: expect.any(String),
    });
    expect((await getAgent(scope, id))?.spec?.voice).toEqual(voice);
  });
});
