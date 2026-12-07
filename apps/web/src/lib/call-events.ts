import type { NODE_TYPE_LABELS } from "@/lib/flow/ops";

// What happens on a call, as the voice runtime reports it (services/voice/voice/flow.py): live to the test
// console.

export type CallEvent =
  | { type: "heard" | "said"; text: string }
  | {
      type: "step";
      id: string;
      name: string;
      kind: keyof typeof NODE_TYPE_LABELS;
    }
  | { type: "collected"; fields: Record<string, unknown> }
  | {
      type: "tool";
      tool: string;
      name: string;
      input: Record<string, unknown>;
      ok: boolean;
      result?: string;
      error?: string;
      execution?: string; // integration_executions id
      after_call?: true; // a record action run after the call ended (saved the lead...), not by the agent
      needs_confirmation?: boolean; // held for the caller's yes: nothing ran, not a failure
      ms: number;
    }
  | {
      type: "knowledge";
      query: string;
      passages?: { text: string; document: string; page: number | null }[];
      error?: string;
    }
  | {
      type: "language";
      language: string;
      code?: string; // older calls reported only the name
      source?: "selected" | "detected";
    }
  | { type: "language_error"; language: string; error: string }
  | { type: "llm_error"; error: string } // the model failed or said nothing; the agent said so
  | { type: "backchannel"; text: string; language: string } // a listening sound; only older calls have them
  | { type: "clarification"; kind: "partial" | "repeat" } // the agent asked the caller to repeat (part of) it
  | { type: "not_understood"; turns: number } // the agent couldn't make out the caller after this many tries
  | {
      type: "handoff_requested"; // the caller agreed to a person; what the person is handed
      reason: string;
      summary: HandoffSummary;
    }
  | { type: "handoff_succeeded"; team?: string | null }
  | { type: "handoff_failed"; reason: string } // the agent said so and offered the fallback
  | { type: "time_warning"; seconds_left: number } // the caller was told the call's time limit is near
  | { type: "ended"; outcome: CallOutcome };

/** How a call ended, as the runtime reports it; null: the caller left. */
export type CallOutcome = "ended" | "handoff" | "time_limit";

/** What a person taking over a call is handed (services/voice/voice/handoff.py, summary). */
export type HandoffSummary = {
  team?: string | null;
  reason: string;
  language: string;
  collected: Record<string, unknown>;
  steps: string[];
  tools: string[];
  caller_said: string[];
};

export type Line = { who: "caller" | "agent"; text: string };

/** What each side said; consecutive sentences from the same side read as one turn. */
export const conversation = (events: CallEvent[]) =>
  events.reduce<Line[]>((turns, e) => {
    if (e.type !== "heard" && e.type !== "said") return turns;
    const who = e.type === "heard" ? "caller" : "agent";
    const last = turns.at(-1);
    return last?.who === who
      ? [...turns.slice(0, -1), { who, text: `${last.text} ${e.text}` }]
      : [...turns, { who, text: e.text }];
  }, []);

export const short = (text: string, max = 300) =>
  text.length > max ? `${text.slice(0, max)}…` : text;
