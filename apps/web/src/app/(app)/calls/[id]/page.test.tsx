import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { TurnLatency } from "@/db/schema";
import type { CallEvent } from "@/lib/call-events";
import { getAnalysis } from "@/server/improvements/analysis";
import {
  listCommitments,
  workspaceMembers,
} from "@/server/improvements/commitments";
import { getCall } from "@/server/calls/calls";
import { requireOrg } from "@/server/tenancy";

import { Call, Happened } from "./page";
import Loading from "./loading";

const id = "11111111-1111-4111-8111-111111111111";
const scope = {
  organizationId: "org-test",
  userId: "user-test",
  role: "owner",
};

type CallFixture = NonNullable<Awaited<ReturnType<typeof getCall>>>;

const baseCall: CallFixture = {
  id,
  agentId: "22222222-2222-4222-8222-222222222222",
  agent: "Front desk",
  version: 3,
  user: "Asha",
  channel: "phone",
  mode: "voice",
  status: "ended",
  outcome: "handoff",
  language: "en-IN",
  startedAt: new Date("2026-11-21T10:00:00Z"),
  endedAt: new Date("2026-11-21T10:03:30Z"),
  collected: { phone: "98480 12345", requirement: "Check delivery" },
  events: [
    { type: "heard", text: "Can I check my delivery?" },
    { type: "said", text: "Yes, let me check." },
  ] as CallEvent[],
  latency: [] as TurnLatency[],
  summary: "The caller asked to check a delivery.",
  failureReason: null,
};

vi.mock("@/server/tenancy", () => ({ requireOrg: vi.fn() }));
vi.mock("@/server/calls/calls", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/calls/calls")>()),
  getCall: vi.fn(),
}));
vi.mock("@/server/improvements/analysis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/improvements/analysis")>()),
  getAnalysis: vi.fn(),
}));
vi.mock("@/server/improvements/commitments", () => ({
  listCommitments: vi.fn(),
  workspaceMembers: vi.fn(),
}));
vi.mock("@/server/integrations/history", () => ({
  listExecutions: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/app/(app)/improvements/analyse-button", () => ({
  AnalyseButton: ({ callId, label }: { callId: string; label: string }) => (
    <button data-call-id={callId}>{label}</button>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not found");
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireOrg).mockResolvedValue(scope);
  vi.mocked(getCall).mockResolvedValue(
    baseCall as unknown as Awaited<ReturnType<typeof getCall>>,
  );
  vi.mocked(getAnalysis).mockResolvedValue(
    undefined as unknown as Awaited<ReturnType<typeof getAnalysis>>,
  );
  vi.mocked(listCommitments).mockResolvedValue([]);
  vi.mocked(workspaceMembers).mockResolvedValue([]);
});

async function renderCall(call: CallFixture = baseCall) {
  vi.mocked(getCall).mockResolvedValue(
    call as unknown as Awaited<ReturnType<typeof getCall>>,
  );
  return renderToStaticMarkup(await Call({ params: Promise.resolve({ id }) }));
}

describe("call detail page presentation", () => {
  test("renders a compact header, outcome, and 320-safe evidence metadata", async () => {
    const html = await renderCall();

    expect(html).toContain("Front desk · call");
    expect(html).toContain("Handed to a person");
    expect(html).toContain("All calls");
    expect(html).toContain("Call evidence");
    expect(html).toContain("Agent");
    expect(html).toContain("Front desk");
    expect(html).toContain("Kind");
    expect(html).toContain("Phone call");
    expect(html).toContain("Result");
    expect(html).toContain("Length");
    expect(html).toContain("3 min 30 s");
    expect(html).toContain("Language");
    expect(html).toContain("English");
    expect(html).toContain("Saved");
    expect(html).toContain("98480 12345");
    expect(html).toContain("mx-auto");
    expect(html).toContain("min-w-0");
    expect(html).toContain("w-full");
    expect(html).toContain("max-w-5xl");
    expect(html).toContain("pb-16");
    expect(html).toContain("grid-cols-1");
    expect(html).toContain("sm:grid-cols-2");
    expect(html).not.toContain("overflow-x-hidden");
  });

  test("shows summary and handoff only when the call record has them", async () => {
    const withHandoff = await renderCall({
      ...baseCall,
      events: [
        {
          type: "handoff_requested",
          reason: "The caller asked for a person.",
          summary: {
            reason: "Delivery question",
            language: "Indian English",
            collected: { phone: "98480 12345" },
            steps: ["check_delivery"],
            tools: ["lookup_order"],
            caller_said: ["Please help me with my delivery."],
          },
        },
        { type: "handoff_succeeded", team: "Delivery desk" },
      ] as CallEvent[],
    });
    expect(withHandoff).toContain("Summary");
    expect(withHandoff).toContain("The caller asked to check a delivery.");
    expect(withHandoff).toContain("Handoff");
    expect(withHandoff).toContain("The call was transferred.");
    expect(withHandoff).toContain("Delivery desk");

    const failedHandoff = await renderCall({
      ...baseCall,
      events: [
        {
          type: "handoff_requested",
          reason: "A human is needed.",
          summary: {
            reason: "Human help",
            language: "English",
            collected: {},
            steps: [],
            tools: [],
            caller_said: [],
          },
        },
        { type: "handoff_failed", reason: "No operator available" },
      ] as CallEvent[],
    });
    expect(failedHandoff).toContain("The transfer didn&#x27;t go through");
    expect(failedHandoff).toContain("No operator available");

    const noTransferResult = await renderCall({
      ...baseCall,
      events: [
        {
          type: "handoff_requested",
          reason: "A human is needed.",
          summary: {
            reason: "Human help",
            language: "English",
            collected: {},
            steps: [],
            tools: [],
            caller_said: [],
          },
        },
      ] as CallEvent[],
    });
    expect(noTransferResult).toContain(
      "No result was recorded for the transfer.",
    );

    const absent = await renderCall({
      ...baseCall,
      status: "in_progress",
      outcome: null,
      startedAt: new Date(),
      endedAt: null,
      summary: null,
      events: [] as CallEvent[],
    });
    expect(absent).toContain("In progress");
    expect(absent).not.toContain("The call was transferred.");
    expect(absent).not.toContain("Handoff");
  });

  test("preserves review outcomes across done, pending, failed, and analysable states", async () => {
    vi.mocked(getAnalysis).mockResolvedValueOnce({
      status: "done",
      updatedAt: new Date(),
      error: null,
      result: {
        outcome_note: "The agent resolved the delivery question.",
        issues: [
          {
            kind: "tool_failure",
            step_id: "check_delivery",
            detail: "The lookup returned no result.",
            quote: "I could not find it.",
          },
        ],
      },
      evaluation: null,
    } as unknown as Awaited<ReturnType<typeof getAnalysis>>);
    const done = await renderCall();
    expect(done).toContain("Review");
    expect(done).toContain("The agent resolved the delivery question.");
    expect(done).toContain("Failed or missing tool run");
    expect(done).toContain("(step check_delivery)");
    expect(done).toContain("I could not find it.");

    vi.mocked(getAnalysis).mockResolvedValueOnce({
      status: "pending",
      updatedAt: new Date(),
      error: null,
    } as unknown as Awaited<ReturnType<typeof getAnalysis>>);
    const pending = await renderCall();
    expect(pending).toContain("Being analysed…");

    vi.mocked(getAnalysis).mockResolvedValueOnce({
      status: "failed",
      updatedAt: new Date(),
      error: "Model unavailable.",
    } as unknown as Awaited<ReturnType<typeof getAnalysis>>);
    const failed = await renderCall();
    expect(failed).toContain("The analysis failed: Model unavailable.");
    expect(failed).toContain("Try again");

    vi.mocked(getAnalysis).mockResolvedValueOnce(
      undefined as unknown as Awaited<ReturnType<typeof getAnalysis>>,
    );
    const ready = await renderCall();
    expect(ready).toContain("Analyse");

    vi.mocked(getAnalysis).mockResolvedValueOnce(
      undefined as unknown as Awaited<ReturnType<typeof getAnalysis>>,
    );
    const notAnalysable = await renderCall({
      ...baseCall,
      status: "in_progress",
      startedAt: new Date(),
      endedAt: null,
      events: [] as CallEvent[],
    });
    expect(notAnalysable).not.toContain("Review");
  });

  test("keeps chronological caller, agent, and system event labels", async () => {
    const heard = renderToStaticMarkup(
      <Happened event={{ type: "heard", text: "Can you help?" }} />,
    );
    const said = renderToStaticMarkup(
      <Happened event={{ type: "said", text: "I can help." }} />,
    );
    const step = renderToStaticMarkup(
      <Happened
        event={{
          type: "step",
          id: "step-1",
          name: "Check delivery",
          kind: "information_collection",
        }}
      />,
    );

    expect(heard).toContain("Caller");
    expect(heard).toContain("Can you help?");
    expect(said).toContain("Agent");
    expect(said).toContain("I can help.");
    expect(step).toContain("Step");
    expect(step).toContain("Check delivery");

    const html = await renderCall({
      ...baseCall,
      events: [
        { type: "heard", text: "First caller line" },
        {
          type: "step",
          id: "step-1",
          name: "Answer question",
          kind: "greeting",
        },
        { type: "said", text: "First agent line" },
        { type: "collected", fields: { phone: "98480 12345" } },
        { type: "heard", text: "Second caller line" },
      ] as CallEvent[],
    });

    expect(html).toContain('aria-label="Call transcript"');
    expect(html.indexOf("First caller line")).toBeLessThan(
      html.indexOf("Answer question"),
    );
    expect(html.indexOf("Answer question")).toBeLessThan(
      html.indexOf("First agent line"),
    );
    expect(html.indexOf("First agent line")).toBeLessThan(
      html.indexOf("Saved phone"),
    );
    expect(html.indexOf("Saved phone")).toBeLessThan(
      html.indexOf("Second caller line"),
    );
  });

  test("renders every latency metric and trace value in stable turn order", async () => {
    const html = await renderCall({
      ...baseCall,
      latency: [
        {
          stt_final: 120,
          llm_first_token: 250,
          tts_first_byte: 340,
          audio_out: 410,
          turn_type: "tool",
          trace: {
            vad_stop: 60,
            stt_partial: 90,
            stt_final: 120,
            turn_complete: 430,
            user_turn_end: 440,
            llm_requests: [
              {
                start: 180,
                first_output: 220,
                provider_ttft: 200,
                first_token: 250,
                ttft: 210,
              },
            ],
            functions: [
              {
                name: "lookup",
                start: 300,
                end: 360,
                duration: 60,
              },
            ],
            tts_first_byte: 340,
            audio_out: 410,
          },
        },
      ] as TurnLatency[],
    });

    for (const text of [
      "Turn 1",
      "(tool)",
      "transcript 120",
      "reply begins 250",
      "voice begins 340",
      "caller hears it 410",
      "VAD stop 60",
      "STT partial 90",
      "STT final 120",
      "turn complete 430",
      "turn released 440",
      "LLM 1 start 180",
      "LLM 1 first output 220",
      "LLM 1 provider TTFT 200",
      "LLM 1 first token 250",
      "LLM 1 TTFT 210",
      "lookup start 300",
      "lookup end 360",
      "lookup tool wait 60",
      "trace voice begins 340",
      "trace caller hears it 410",
    ]) {
      expect(html).toContain(text);
    }

    expect(html.indexOf("transcript 120")).toBeLessThan(
      html.indexOf("reply begins 250"),
    );
    expect(html.indexOf("reply begins 250")).toBeLessThan(
      html.indexOf("voice begins 340"),
    );
    expect(html.indexOf("voice begins 340")).toBeLessThan(
      html.indexOf("caller hears it 410"),
    );
  });

  test("keeps a visible loading status with compact 320-safe geometry", () => {
    const html = renderToStaticMarkup(<Loading />);

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading the call"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("max-w-5xl");
    expect(html).toContain("min-w-0");
  });
});
