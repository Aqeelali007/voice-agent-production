import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { AgentSpec } from "@voice/agent-config";
import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";

import { db } from "@/db";
import {
  agents,
  agentVersions,
  callAnalyses,
  callCommitments,
  calls,
  users,
} from "@/db/schema";
import type { CallEvent } from "@/lib/call-events";
import { createAgent, listAgents } from "@/server/agents/agents";
import {
  type CallRow,
  callAnalytics,
  summarize,
} from "@/server/calls/analytics";
import {
  CALL_LIST_LIMIT,
  CallEnd,
  endCall,
  listCalls,
  startCall,
} from "@/server/calls/calls";
import {
  CallFilters,
  callsHref,
  isFiltered,
  localTime,
  periodStart,
} from "@/server/calls/filters";
import { startingOrganization } from "@/server/organizations";
import type { Session } from "@/server/runtime/session";
import { type OrgScope, withOrg } from "@/server/tenancy";

// Analytics over simulated call records: no runtime, no model.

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

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 10, 13, 10, 0, seconds));
const step = (id: string, name: string, kind: string) => ({ id, name, kind });
const INTENT = step(
  "intent",
  "What does the caller need?",
  "intent_classification",
);

/** A call row as the analytics query returns it. */
const row = (fields: Partial<CallRow>): CallRow => ({
  agentId: "a1",
  agent: "Lakshmi Gas helpline",
  versionId: "v1",
  status: "ended",
  outcome: "ended",
  startedAt: at(0),
  endedAt: at(60),
  language: "te-IN",
  heard: false,
  latency: [],
  tools: [],
  steps: [],
  signals: [],
  evaluation: null,
  followUps: null,
  ...fields,
});

describe("call analytics", () => {
  test("a call cut off by its time limit isn't counted as completed", () => {
    const stats = summarize(
      [row({}), row({ outcome: "time_limit" })],
      new Map([["v1", gasSpec()]]),
      { start: periodStart(7, at(0)), days: 7 },
    );
    expect(stats.completionRate).toBe(0.5);
    expect(stats.successful).toBe(1);
  });

  test("the brief's metrics, from how each call went", () => {
    const stats = summarize(
      [
        row({
          heard: true,
          latency: [
            {
              stt_final: 300,
              llm_first_token: 500,
              tts_first_byte: 700,
              audio_out: 800,
            },
            {
              stt_final: 400,
              llm_first_token: 700,
              tts_first_byte: 1100,
              audio_out: 1200,
            },
          ],
          tools: [true, false],
          steps: [
            INTENT,
            step(
              "identify",
              "Identify the customer",
              "customer_identification",
            ),
          ],
        }),
        row({
          agentId: "a2",
          agent: "Ravi's agent",
          heard: true,
          outcome: "handoff",
          endedAt: at(30),
          tools: [true],
          steps: [INTENT, step("staff", "Transfer to staff", "human_handoff")],
        }),
        row({ status: "failed", outcome: null, endedAt: at(10) }),
        row({
          status: "in_progress",
          outcome: null,
          endedAt: null,
          language: null,
        }),
        row({ outcome: null, endedAt: at(5), steps: [INTENT] }), // left at the intent step
      ],
      new Map([["v1", gasSpec()]]),
      { start: periodStart(7, at(0)), days: 7 },
    );

    const { perDay, byHour, signals, quality, ...figures } = stats;
    expect(figures).toEqual({
      calls: 5,
      connected: 2, // the caller said something
      successful: 1,
      failed: 1,
      failedRate: 0.25,
      totalSeconds: 105,
      averageSeconds: 26.25,
      completionRate: 0.5, // 2 of the 4 finished calls reached an end
      toolRuns: 3,
      toolSuccessRate: 2 / 3,
      turns: 2,
      toolTurns: 0,
      firstAudioOnTarget: 0.5,
      latency: {
        sttFinal: { p50: 300, p95: 400 },
        providerTtftPlain: null,
        providerTtftTool: null,
        toolDuration: null,
        ttsFirstByte: { p50: 700, p95: 1100 },
        firstAudio: { p50: 800, p95: 1200 },
      },
      outcomes: [
        { outcome: "ended", calls: 1 },
        { outcome: "handoff", calls: 1 },
        { outcome: "failed", calls: 1 },
        { outcome: "in_progress", calls: 1 },
        { outcome: "left", calls: 1 },
      ],
      durations: [
        { key: "0-30", label: "Under 30 s", min: 0, calls: 2 },
        { key: "30-60", label: "30 s–1 min", min: 30, calls: 1 },
        { key: "60-120", label: "1–2 min", min: 60, calls: 1 },
        { key: "120-300", label: "2–5 min", min: 120, calls: 0 },
        { key: "300-600", label: "5–10 min", min: 300, calls: 0 },
        { key: "600+", label: "10 min or more", min: 600, calls: 0 },
      ],
      languages: [
        { language: "te-IN", calls: 4 },
        { language: null, calls: 1 },
      ],
      agents: [
        {
          agentId: "a1",
          agent: "Lakshmi Gas helpline",
          calls: 4,
          successful: 1,
        },
        { agentId: "a2", agent: "Ravi's agent", calls: 1, successful: 0 },
      ],
      intents: [
        // the branch's condition from the design; a step no branch leads to by its own name
        {
          agent: "Lakshmi Gas helpline",
          intent: "Caller asks about a delivery",
          calls: 1,
        },
        { agent: "Ravi's agent", intent: "Transfer to staff", calls: 1 },
      ],
    });
    expect(signals.timeLimit).toBe(0); // the new figures have their own tests below
    expect(quality.judged).toEqual([]);
    // 13 Nov 2026, 15:30 India time: a Friday
    expect(perDay.map((d) => d.date)).toEqual([
      "2026-11-07",
      "2026-11-08",
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
      "2026-11-13",
    ]);
    expect(perDay.at(-1)).toEqual({ date: "2026-11-13", calls: 5 });
    expect(byHour[4]![15]).toBe(5);
    expect(byHour.flat().reduce((a, b) => a + b)).toBe(5);
  });

  test("days and hours are India time, and the period starts at its first midnight", () => {
    const now = new Date("2026-11-13T10:00:00Z");
    expect(periodStart(1, now)).toEqual(new Date("2026-11-12T18:30:00Z"));
    expect(periodStart(7, now)).toEqual(new Date("2026-11-06T18:30:00Z"));
    const late = new Date("2026-11-13T18:29:59Z"); // Friday 23:59 India time
    const midnight = new Date("2026-11-13T18:30:00Z"); // Saturday 00:00
    const stats = summarize(
      [
        row({ startedAt: late, endedAt: null }),
        row({ startedAt: midnight, endedAt: null }),
        row({ startedAt: new Date("2026-11-01T00:00:00Z"), endedAt: null }), // before the period: no day of it
      ],
      new Map(),
      { start: periodStart(2, midnight), days: 2 },
    );
    expect(stats.perDay).toEqual([
      { date: "2026-11-13", calls: 1 },
      { date: "2026-11-14", calls: 1 },
    ]);
    expect(stats.byHour[4]![23]).toBe(1);
    expect(stats.durations.every((d) => d.calls === 0)).toBe(true);
    expect(stats.byHour[5]![0]).toBe(1);
    expect(localTime(midnight).getUTCHours()).toBe(0);
  });

  test("P50 and P95 by nearest rank", () => {
    const ms = Array.from({ length: 20 }, (_, i) => (20 - i) * 100);
    const stats = summarize(
      [
        row({
          latency: ms.map((v) => ({
            stt_final: v,
            llm_first_token: null,
            tts_first_byte: v,
            audio_out: null,
          })),
        }),
      ],
      new Map(),
      { start: at(0), days: 1 },
    );
    expect(stats.latency).toEqual({
      sttFinal: { p50: 1000, p95: 1900 },
      providerTtftPlain: null,
      providerTtftTool: null,
      toolDuration: null,
      ttsFirstByte: { p50: 1000, p95: 1900 },
      firstAudio: null,
    });
  });

  test("tool turns are counted separately from plain turns", () => {
    const stats = summarize(
      [
        row({
          latency: [
            {
              stt_final: 100,
              llm_first_token: 200,
              tts_first_byte: 300,
              audio_out: 400,
              turn_type: "plain",
            },
            {
              stt_final: 100,
              llm_first_token: 500,
              tts_first_byte: 600,
              audio_out: 700,
              turn_type: "tool",
            },
          ],
        }),
      ],
      new Map(),
      { start: at(0), days: 1 },
    );

    expect(stats.turns).toBe(2);
    expect(stats.toolTurns).toBe(1);
  });

  test("provider TTFT is trace-based and tool waits are separate from plain turns", () => {
    const stats = summarize(
      [
        row({
          latency: [
            {
              stt_final: 100,
              llm_first_token: 900,
              tts_first_byte: 950,
              audio_out: 1000,
              turn_type: "plain",
              trace: {
                vad_stop: 0,
                stt_partial: null,
                stt_final: 100,
                turn_complete: null,
                user_turn_end: 100,
                llm_requests: [
                  {
                    start: 200,
                    first_output: 280,
                    provider_ttft: 80,
                    first_token: 900,
                    ttft: 700,
                  },
                ],
                functions: [],
                tts_first_byte: 950,
                audio_out: 1000,
              },
            },
            {
              stt_final: 100,
              llm_first_token: 1400,
              tts_first_byte: 1450,
              audio_out: 1500,
              turn_type: "tool",
              trace: {
                vad_stop: 0,
                stt_partial: null,
                stt_final: 100,
                turn_complete: null,
                user_turn_end: 100,
                llm_requests: [
                  {
                    start: 200,
                    first_output: 320,
                    provider_ttft: 120,
                    first_token: null,
                    ttft: null,
                  },
                  {
                    start: 1100,
                    first_output: 1250,
                    provider_ttft: 150,
                    first_token: 1400,
                    ttft: 300,
                  },
                ],
                functions: [
                  {
                    name: "lookup",
                    start: 400,
                    end: 1000,
                    duration: 600,
                  },
                ],
                tts_first_byte: 1450,
                audio_out: 1500,
              },
            },
          ],
        }),
      ],
      new Map(),
      { start: at(0), days: 1 },
    );

    expect(stats.latency.providerTtftPlain).toEqual({ p50: 80, p95: 80 });
    expect(stats.latency.providerTtftTool).toEqual({ p50: 120, p95: 150 });
    expect(stats.latency.toolDuration).toEqual({ p50: 600, p95: 600 });
  });

  test("with no calls there's nothing to measure", () => {
    expect(summarize([], new Map(), { start: at(0), days: 7 })).toMatchObject({
      calls: 0,
      connected: 0,
      failedRate: null,
      languages: [],
      agents: [],
      outcomes: [],
      averageSeconds: null,
      completionRate: null,
      toolSuccessRate: null,
      latency: {
        sttFinal: null,
        providerTtftPlain: null,
        providerTtftTool: null,
        toolDuration: null,
        ttsFirstByte: null,
        firstAudio: null,
      },
      intents: [],
    });
  });

  test("the period, the agent and the workspace scope what's counted", async () => {
    const { scope, agentId, session } = await callSession("Asha");
    const other = await callSession("Ravi", scope);
    const stranger = await callSession("Meena");
    const events = [
      { type: "step", ...INTENT },
      { type: "said", text: "Namaskaram." },
      {
        type: "step",
        ...step("collect_order", "Collect the order", "information_collection"),
      },
      {
        type: "tool",
        tool: "create_order",
        name: "Create order",
        input: {},
        ok: true,
        result: "{}",
        ms: 9,
      },
      // held for the caller's yes: nothing ran, so it's neither a run nor a failure
      {
        type: "tool",
        tool: "create_order",
        name: "Create order",
        input: {},
        ok: false,
        error: "Held until the caller says yes.",
        needs_confirmation: true,
        ms: 0,
      },
    ];
    const end = {
      status: "ended" as const,
      language: "te-IN",
      outcome: "ended" as const,
      collected: {},
      events,
      latency: [],
      failure_reason: null,
    };
    for (const s of [
      session,
      { ...session, sid: randomUUID() },
      other.session,
      stranger.session,
    ]) {
      await startCall(s, { mode: "text" });
      await endCall(s, end);
    }
    const old = { ...session, sid: randomUUID() };
    await startCall(old, { mode: "text" });
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({ startedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) })
        .where(eq(calls.id, old.sid)),
    );

    const month = await callAnalytics(scope, { days: 30 });
    expect(month).toMatchObject({
      calls: 3,
      successful: 3,
      toolRuns: 3,
      toolSuccessRate: 1,
    });
    expect(month.intents).toEqual([
      {
        agent: "Lakshmi Gas helpline",
        intent: "Caller wants to place an order",
        calls: 2,
      },
      {
        agent: "Ravi's agent",
        intent: "Caller wants to place an order",
        calls: 1,
      },
    ]);
    expect((await callAnalytics(scope, { days: 90 })).calls).toBe(4);
    expect(
      (await callAnalytics(scope, { days: 30, agent: agentId })).calls,
    ).toBe(2);
    expect((await callAnalytics(stranger.scope, { days: 90 })).calls).toBe(1);

    const cards = await listAgents(scope);
    expect(cards.find((a) => a.id === agentId)).toMatchObject({ calls: 3 });
    expect(cards.find((a) => a.id === agentId)?.lastCallAt).toBeInstanceOf(
      Date,
    );
    expect(cards.find((a) => a.id === other.agentId)).toMatchObject({
      calls: 1,
    });
  });

  test("filters come from the URL: each is checked, an invalid one is dropped, and links carry them", () => {
    const agent = randomUUID();
    expect(
      CallFilters.parse({
        days: "7",
        agent,
        language: "te-IN",
        outcome: "left",
        date: "2026-11-13",
        weekday: "4",
        hour: "15",
        duration: "30-60",
        other: "x",
      }),
    ).toEqual({
      days: 7,
      agent,
      language: "te-IN",
      outcome: "left",
      date: "2026-11-13",
      weekday: 4,
      hour: 15,
      duration: "30-60",
    });
    expect(
      CallFilters.parse({
        days: "14",
        agent: "not-a-uuid",
        language: "te IN; drop",
        outcome: "won",
        date: "13/11/2026",
        weekday: "7",
        hour: "",
        duration: ["0-30", "30-60"],
      }),
    ).toEqual({});
    expect(CallFilters.parse({ language: "none" })).toEqual({
      language: "none",
    });
    expect(CallFilters.parse({ date: "0000-01-01" })).toEqual({}); // Postgres has no year 0
    expect(CallFilters.parse({ date: "2026-02-30" })).toEqual({});

    // An invalid filter leaves its key, holding undefined: that's not a filter.
    const invalid = CallFilters.parse({ hour: "", agent: "not-a-uuid" });
    expect(Object.keys(invalid).length).toBeGreaterThan(0);
    expect(isFiltered(invalid)).toBe(false);
    expect(isFiltered(CallFilters.parse({}))).toBe(false);
    expect(isFiltered(CallFilters.parse({ hour: "0" }))).toBe(true);

    // A day's link needs no period.
    expect(callsHref({ days: 30, date: "2026-11-13", agent })).toBe(
      `/calls?date=2026-11-13&agent=${agent}`,
    );

    // The runtime's report: a language code or none, as the filter reads it.
    const end = (language: string | null) =>
      CallEnd.safeParse({
        status: "ended",
        language,
        outcome: null,
        collected: {},
        events: [],
        latency: [],
        failure_reason: null,
      }).success;
    expect([end("te-IN"), end(null), end("en")]).toEqual([true, true, true]);
    expect([end("none"), end(""), end("te IN")]).toEqual([false, false, false]);
    const filters = { days: 30, agent, outcome: "ended" as const, hour: 9 };
    const href = callsHref(filters);
    expect(href.startsWith("/calls?")).toBe(true);
    expect(
      CallFilters.parse(
        Object.fromEntries(new URLSearchParams(href.slice("/calls?".length))),
      ),
    ).toEqual(filters);
  });

  test("the call list and the analytics count the same calls for each filter, in the workspace only", async () => {
    const asha = await callSession("Asha");
    const { scope } = asha;
    const ravi = await callSession("Ravi", scope);
    const stranger = await callSession("Meena");
    const base = new Date(periodStart(3).getTime() + (10 * 60 + 15) * 60_000); // 10:15 India time, two days ago
    const HOUR = 60 * 60 * 1000;
    const c1 = await recordCall(asha.session, {
      startedAt: base,
      seconds: 45,
      outcome: "ended",
      language: "te-IN",
    });
    const c2 = await recordCall(asha.session, {
      startedAt: new Date(base.getTime() + HOUR),
      seconds: 200,
      outcome: "handoff",
      language: "hi-IN",
    });
    const c3 = await recordCall(ravi.session, {
      startedAt: base,
      seconds: 5,
      status: "failed",
      language: "te-IN",
    });
    const c4 = await recordCall(asha.session, { startedAt: base });
    const c5 = await recordCall(asha.session, {
      startedAt: new Date(base.getTime() - 40 * 24 * HOUR),
      seconds: 90,
      language: "te-IN",
    });
    await recordCall(stranger.session, {
      startedAt: base,
      seconds: 45,
      outcome: "ended",
      language: "te-IN",
    });

    const listed = async (filters: CallFilters) =>
      (await listCalls(scope, filters)).map((c) => c.id).sort();
    const ids = (...sids: string[]) => sids.sort();
    const local = localTime(base);
    const cases: [CallFilters, string[]][] = [
      [{}, ids(c1, c2, c3, c4, c5)],
      [{ days: 7 }, ids(c1, c2, c3, c4)],
      [{ days: 90 }, ids(c1, c2, c3, c4, c5)],
      [{ agent: ravi.agentId }, ids(c3)],
      [{ language: "te-IN" }, ids(c1, c3, c5)],
      [{ language: "none" }, ids(c4)],
      [{ outcome: "ended" }, ids(c1)],
      [{ outcome: "handoff" }, ids(c2)],
      [{ outcome: "left" }, ids(c5)],
      [{ outcome: "failed" }, ids(c3)],
      [{ outcome: "in_progress" }, ids(c4)],
      [{ date: local.toISOString().slice(0, 10) }, ids(c1, c2, c3, c4)],
      [{ weekday: (local.getUTCDay() + 6) % 7 }, ids(c1, c2, c3, c4)],
      [{ hour: 10 }, ids(c1, c3, c4, c5)],
      [{ hour: 11 }, ids(c2)],
      [{ duration: "0-30" }, ids(c3)],
      [{ duration: "30-60" }, ids(c1)],
      [{ duration: "60-120" }, ids(c5)],
      [{ duration: "120-300" }, ids(c2)],
      [{ duration: "600+" }, []],
      [{ days: 7, agent: asha.agentId, language: "te-IN" }, ids(c1)],
    ];
    for (const [filters, expected] of cases)
      expect(await listed(filters), JSON.stringify(filters)).toEqual(expected);
    expect(await listCalls(stranger.scope)).toHaveLength(1);

    // The analytics page's filters scope every figure; its marks link to the same calls.
    const month = await callAnalytics(scope, { days: 30 });
    expect(month).toMatchObject({ calls: 4, connected: 4, successful: 1 });
    for (const { outcome, calls: count } of month.outcomes)
      expect(await listed({ days: 30, outcome })).toHaveLength(count);
    for (const { language, calls: count } of month.languages)
      expect(
        await listed({ days: 30, language: language ?? "none" }),
      ).toHaveLength(count);
    for (const { key, calls: count } of month.durations)
      expect(await listed({ days: 30, duration: key })).toHaveLength(count);
    expect(
      await callAnalytics(scope, { days: 30, language: "te-IN" }),
    ).toMatchObject({ calls: 2, languages: [{ language: "te-IN", calls: 2 }] });
    expect(
      await callAnalytics(scope, { days: 30, outcome: "failed" }),
    ).toMatchObject({ calls: 1, failed: 1, failedRate: 1 });
    expect(
      (await callAnalytics(scope, { days: 30, agent: ravi.agentId })).agents,
    ).toEqual([
      { agentId: ravi.agentId, agent: "Ravi's agent", calls: 1, successful: 0 },
    ]);
    expect((await callAnalytics(stranger.scope, { days: 30 })).calls).toBe(1);
  });

  test("boundaries: exact lengths start the next bucket; India-time days and hours; Sunday is the week's last day", async () => {
    const { scope, session } = await callSession("Asha");
    // 00:15 India time on Monday 2 Nov 2026 (18:45 UTC on Sunday 1 Nov), exactly 30 s
    const early = await recordCall(session, {
      startedAt: new Date("2026-11-01T18:45:00Z"),
      seconds: 30,
    });
    // 12:00 India time on Sunday 8 Nov 2026, exactly 60 s
    const sunday = await recordCall(session, {
      startedAt: new Date("2026-11-08T06:30:00Z"),
      seconds: 60,
    });
    // 29.9996 s in Postgres' microseconds: 30.000 s to the millisecond, as JavaScript reads it
    const micro = await recordCall(session, {
      startedAt: new Date("2026-11-08T07:30:00Z"),
      seconds: 30,
    });
    await withOrg(scope.organizationId, (tx) =>
      tx
        .update(calls)
        .set({
          startedAt: sql`${calls.startedAt} + interval '400 microseconds'`,
        })
        .where(eq(calls.id, micro)),
    );

    const listed = async (filters: CallFilters) =>
      (await listCalls(scope, filters)).map((c) => c.id).sort();
    const cases: [CallFilters, string[]][] = [
      [{ date: "2026-11-02" }, [early]],
      [{ date: "2026-11-01" }, []],
      [{ date: "2026-11-08" }, [sunday, micro].sort()],
      [{ hour: 0 }, [early]],
      [{ hour: 18 }, []],
      [{ weekday: 0 }, [early]],
      [{ weekday: 6 }, [sunday, micro].sort()],
      [{ weekday: 6, hour: 12 }, [sunday]],
      [{ duration: "0-30" }, []],
      [{ duration: "30-60" }, [early, micro].sort()],
      [{ duration: "60-120" }, [sunday]],
    ];
    for (const [filters, expected] of cases)
      expect(await listed(filters), JSON.stringify(filters)).toEqual(expected);

    const stats = await callAnalytics(
      scope,
      { days: 30 },
      new Date("2026-11-10T00:00:00Z"),
    );
    const perDay = new Map(stats.perDay.map((d) => [d.date, d.calls]));
    expect(perDay.get("2026-11-01")).toBe(0);
    expect(perDay.get("2026-11-02")).toBe(1);
    expect(perDay.get("2026-11-08")).toBe(2);
    expect(stats.byHour[0]![0]).toBe(1); // Monday 00:00
    expect(stats.byHour[6]![12]).toBe(1); // Sunday 12:00
    expect(stats.byHour[6]![13]).toBe(1);
    expect(stats.byHour.flat().reduce((a, b) => a + b)).toBe(3);
    expect(
      Object.fromEntries(stats.durations.map((d) => [d.key, d.calls])),
    ).toMatchObject({ "0-30": 0, "30-60": 2, "60-120": 1 });

    // The period starts at India-time midnight: 2 Nov 00:15 is in a period that starts on 2 Nov, 1 Nov's calls aren't.
    const since2Nov = await callAnalytics(
      scope,
      { days: 7 },
      new Date("2026-11-08T12:00:00Z"),
    );
    expect(since2Nov.calls).toBe(3);
    expect(since2Nov.perDay[0]).toEqual({ date: "2026-11-02", calls: 1 });
    const since3Nov = await callAnalytics(
      scope,
      { days: 7 },
      new Date("2026-11-09T12:00:00Z"),
    );
    expect(since3Nov.calls).toBe(2);
  });

  test("quality pass rates and the technical counts equal what the workspace's stored calls hold", async () => {
    const { scope, agentId, session } = await callSession("Asha");
    const stranger = await callSession("Meena");
    const heard: CallEvent = { type: "heard", text: "Hello?" };
    const tool = (ok: boolean): CallEvent => ({
      type: "tool",
      tool: "create_order",
      name: "Create order",
      input: {},
      ok,
      ms: 9,
    });
    const asked: CallEvent = {
      type: "handoff_requested",
      reason: "wants a person",
      summary: {
        reason: "wants a person",
        language: "Telugu",
        collected: {},
        steps: [],
        tools: [],
        caller_said: [],
      },
    };
    const repeat: CallEvent = { type: "clarification", kind: "repeat" };
    const c1 = await callWith(session, "ended", [
      heard,
      repeat,
      repeat,
      tool(true),
      tool(false),
    ]);
    const c2 = await callWith(session, "time_limit", [
      heard,
      { type: "not_understood", turns: 3 },
      asked,
      { type: "handoff_failed", reason: "no phone line" },
      { type: "language_error", language: "Hindi", error: "timeout" },
    ]);
    await callWith(session, "handoff", [
      heard,
      repeat,
      asked,
      { type: "handoff_succeeded" },
      { type: "language", language: "Hindi" },
    ]);
    await callWith(stranger.session, "time_limit", [heard, repeat, asked]); // another workspace
    const old = await callWith(session, "ended", [heard, repeat]);
    await withOrg(scope.organizationId, async (tx) => {
      await tx
        .update(calls)
        .set({ startedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000) })
        .where(eq(calls.id, old)); // before the period
      await tx.insert(callAnalyses).values([
        {
          callId: c1,
          organizationId: scope.organizationId,
          agentId,
          status: "done",
          evaluation: [
            { item: "objective", verdict: "pass", evidence: "" },
            { item: "policy", verdict: "fail", evidence: "" },
            { item: "requirements", verdict: "not_applicable", evidence: "" },
          ],
        },
        {
          callId: c2,
          organizationId: scope.organizationId,
          agentId,
          status: "done",
          evaluation: [{ item: "objective", verdict: "fail", evidence: "" }],
        },
      ]);
      const promise = (callId: string, status: "open" | "done" | "failed") => ({
        organizationId: scope.organizationId,
        callId,
        type: "callback" as const,
        description: "Call back.",
        status,
      });
      await tx
        .insert(callCommitments)
        .values([
          promise(c1, "done"),
          promise(c2, "open"),
          promise(c2, "failed"),
        ]);
    });

    const stats = await callAnalytics(scope, { days: 30 });
    expect(stats.signals).toEqual({
      clarifications: 3,
      clarificationCalls: 2,
      notUnderstoodCalls: 1,
      handoffRequested: 2,
      handoffSucceeded: 1,
      handoffFailed: 1,
      timeLimit: 1,
    });
    // The same counts straight from the database: the period's calls of this workspace holding each event.
    const holding = (type: string) =>
      withOrg(scope.organizationId, async (tx) => {
        const [found] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(calls)
          .where(
            sql`${calls.startedAt} >= ${periodStart(30)} and ${calls.events} @> ${JSON.stringify([{ type }])}::jsonb`,
          );
        return found!.n;
      });
    expect(stats.signals.clarificationCalls).toBe(
      await holding("clarification"),
    );
    expect(stats.signals.notUnderstoodCalls).toBe(
      await holding("not_understood"),
    );
    expect(stats.signals.handoffRequested).toBe(
      await holding("handoff_requested"),
    );
    expect(stats.signals.handoffSucceeded).toBe(
      await holding("handoff_succeeded"),
    );
    expect(stats.signals.handoffFailed).toBe(await holding("handoff_failed"));

    expect(stats.quality).toEqual({
      measured: [
        { key: "finished", passed: 2, of: 3 },
        { key: "repeats", passed: 1, of: 3 },
        { key: "understood", passed: 2, of: 3 },
        { key: "handoff", passed: 1, of: 2 },
        { key: "tools", passed: 0, of: 1 },
        { key: "language", passed: 1, of: 2 },
      ],
      // Only the items the AI judged; "doesn't apply" counts toward neither side. Follow-ups are promises the AI
      // found, as the team marked them: with the AI's, not the measured checks.
      judged: [
        { key: "objective", passed: 1, of: 2 },
        { key: "policy", passed: 0, of: 1 },
        { key: "follow_ups", passed: 1, of: 2 },
      ],
      judgedCalls: 2,
    });
    // The agent filter narrows them too: all of them for this agent, none for another.
    const mine = await callAnalytics(scope, { days: 30, agent: agentId });
    expect(mine.signals).toEqual(stats.signals);
    expect(mine.quality).toEqual(stats.quality);
    const other = await callSession("Ravi", scope);
    await callWith(other.session, "time_limit", [heard, repeat, asked]);
    const theirs = await callAnalytics(scope, {
      days: 30,
      agent: other.agentId,
    });
    expect(theirs.signals).toEqual({
      clarifications: 1,
      clarificationCalls: 1,
      notUnderstoodCalls: 0,
      handoffRequested: 1,
      handoffSucceeded: 0,
      handoffFailed: 0,
      timeLimit: 1,
    });
    expect(theirs.quality.judged).toEqual([]);
    expect(theirs.quality.judgedCalls).toBe(0);
  });

  test("measured pass rates count finished calls only, not ones still in progress", () => {
    const failedTool = {
      type: "tool" as const,
      tool: "t",
      name: "T",
      input: {},
      ok: false,
      ms: 1,
    };
    const stats = summarize(
      [
        row({
          status: "in_progress",
          outcome: null,
          endedAt: null,
          heard: true,
          signals: [failedTool],
        }),
      ],
      new Map(),
      { start: at(0), days: 1 },
    );
    expect(stats.quality.measured).toEqual([]);
    const finished = summarize(
      [row({ heard: true, signals: [failedTool] })],
      new Map(),
      { start: at(0), days: 1 },
    );
    expect(finished.quality.measured).toContainEqual({
      key: "tools",
      passed: 0,
      of: 1,
    });
  });

  test("with no calls the quality rates and technical counts are empty, not zero rates", async () => {
    const { scope } = await callSession("Asha");
    const stats = await callAnalytics(scope, { days: 7 });
    expect(stats.quality).toEqual({ measured: [], judged: [], judgedCalls: 0 });
    expect(stats.signals).toEqual({
      clarifications: 0,
      clarificationCalls: 0,
      notUnderstoodCalls: 0,
      handoffRequested: 0,
      handoffSucceeded: 0,
      handoffFailed: 0,
      timeLimit: 0,
    });
  });

  test("the call list shows the newest 100 and says how many match in all", async () => {
    const { scope, agentId, session } = await callSession("Asha");
    await withOrg(scope.organizationId, (tx) =>
      tx.insert(calls).values(
        Array.from({ length: CALL_LIST_LIMIT + 1 }, (_, i) => ({
          id: randomUUID(),
          organizationId: scope.organizationId,
          agentId,
          versionId: session.version,
          channel: "browser" as const,
          mode: "text" as const,
          events: [{ type: "heard" as const, text: "Hello?" }], // heard: not "didn't connect"
          startedAt: new Date(Date.now() - i * 10_000), // all within the default limit: still live
        })),
      ),
    );
    const list = await listCalls(scope);
    expect(list).toHaveLength(CALL_LIST_LIMIT);
    expect(list.every((c) => c.matching === CALL_LIST_LIMIT + 1)).toBe(true);
    const some = await listCalls(scope, { outcome: "in_progress", days: 7 });
    expect(some[0]?.matching).toBe(CALL_LIST_LIMIT + 1);
    await recordCall(session, { startedAt: new Date(), seconds: 5 });
    const ended = await listCalls(scope, { outcome: "left" });
    expect(ended).toHaveLength(1);
    expect(ended[0]!.matching).toBe(1);
  });
});

/** A designed agent (in `scope`'s workspace, or a new one) and a call session for its version. */
async function callSession(name: string, scope?: OrgScope) {
  if (!scope) {
    const [user] = await db
      .insert(users)
      .values({ name, email: `${randomUUID()}@example.com` })
      .returning({ id: users.id });
    scope = { userId: user!.id, ...(await startingOrganization(user!.id)) };
  }
  const agentId = await createAgent(scope);
  const spec = gasSpec();
  if (name === "Ravi") spec.agent.name = "Ravi's agent";
  const version = await withOrg(scope.organizationId, async (tx) => {
    const [agent] = await tx
      .update(agents)
      .set({ name: spec.agent.name })
      .where(eq(agents.id, agentId))
      .returning();
    await tx
      .update(agentVersions)
      .set({ spec })
      .where(eq(agentVersions.id, agent!.draftVersionId!));
    return agent!.draftVersionId!;
  });
  const session: Session = {
    sid: randomUUID(),
    org: scope.organizationId,
    user: scope.userId,
    agent: agentId,
    version,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return { scope, agentId, session };
}

/** An ended call in `session`'s workspace, now, with this outcome and these events. */
async function callWith(
  session: Session,
  outcome: "ended" | "handoff" | "time_limit",
  events: CallEvent[],
) {
  const s = { ...session, sid: randomUUID() };
  await startCall(s, { mode: "text" });
  await endCall(s, {
    status: "ended",
    language: null,
    outcome,
    collected: {},
    events,
    latency: [],
    failure_reason: null,
  });
  return s.sid;
}

/** A call in `session`'s workspace that started then and lasted `seconds` (none: still in progress). */
async function recordCall(
  session: Session,
  fields: {
    startedAt: Date;
    seconds?: number; // none: still in progress
    status?: "ended" | "failed";
    outcome?: "ended" | "handoff" | null;
    language?: string | null;
  },
) {
  const s = { ...session, sid: randomUUID() };
  await startCall(s, { mode: "text" });
  if (fields.seconds !== undefined)
    await endCall(s, {
      status: fields.status ?? "ended",
      language: fields.language ?? null,
      outcome: fields.outcome ?? null,
      collected: {},
      events: [{ type: "heard", text: "Hello?" }],
      latency: [],
      failure_reason: null,
    });
  await withOrg(s.org, async (tx) => {
    if (fields.seconds === undefined) {
      // an old call "still in progress" stays so: it has a transcript and its version's limit is long
      await tx
        .update(calls)
        .set({ events: [{ type: "heard", text: "Hello?" }] })
        .where(eq(calls.id, s.sid));
      await tx
        .update(agentVersions)
        .set({
          spec: sql`jsonb_set(spec, '{call_limit}', '{"max_seconds": 8640000}')`,
        })
        .where(eq(agentVersions.id, s.version));
    }
    await tx
      .update(calls)
      .set({
        startedAt: fields.startedAt,
        endedAt:
          fields.seconds === undefined
            ? null
            : new Date(fields.startedAt.getTime() + fields.seconds * 1000),
      })
      .where(eq(calls.id, s.sid));
  });
  return s.sid;
}
