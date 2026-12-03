import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { Tool } from "@voice/agent-config";

import { env } from "@/env";
import { canonical } from "@/server/integrations/execute";
import type { Session } from "@/server/runtime/session";

// Caller consent for caller_confirmation tools, enforced here and not in the prompt. The first call (no
// confirmation) never runs: it returns a proposal (what would be done, in plain words) and a proposal id.
// The id is an HMAC (RUNTIME_SECRET) over (call, tool, hash of the input, expiry), so it needs no storage and
// can't be forged or moved to another call, tool or input. Only the voice runtime's trusted code (not the
// model) receives it, and sends it back with caller_confirmed once a NEW caller turn was heard. The retry
// then executes. The runtime derives the idempotency key from (call, tool, input), so a replay returns the
// stored result and never runs again: the proposal is effectively single-use.
// shortcut: single-use rests on that idempotency record, not a consumed-proposal row; add one if proposals
// must also be refused after a failed attempt.

export const PROPOSAL_MINUTES = 5;

export type Confirmation = { proposalId: string; at: string };

function sign(payload: string) {
  const key = env("RUNTIME_SECRET") ?? "";
  return createHmac("sha256", key).update(payload).digest("base64url");
}

function bind(session: Session, tool: Tool, input: Record<string, unknown>) {
  const hash = createHash("sha256")
    .update(canonical({ tool: tool.id, input }))
    .digest("hex");
  return `${session.sid}|${tool.id}|${hash}`;
}

const SHOWN_CHARS = 120;

/** The action and its inputs in plain words, for the agent to read back to the caller. */
export function summarize(tool: Tool, input: Record<string, unknown>) {
  const details = Object.entries(input)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return `${key.replace(/_/g, " ")}: ${text.slice(0, SHOWN_CHARS)}`;
    });
  return `${tool.name}: ${tool.description}${details.length ? ` Details: ${details.join("; ")}.` : ""}`;
}

export function propose(
  session: Session,
  tool: Tool,
  input: Record<string, unknown>,
  now = Date.now(),
): {
  ok: false;
  needs_confirmation: true;
  retryable: false;
  proposal_id: string;
  summary: string;
  error: string;
  // so the runtime route answers with one shape
  execution_id?: undefined;
  result?: undefined;
  status?: undefined;
} {
  const exp = now + PROPOSAL_MINUTES * 60_000;
  return {
    ok: false as const,
    needs_confirmation: true as const,
    retryable: false as const,
    proposal_id: `${exp}.${sign(`${bind(session, tool, input)}|${exp}`)}`,
    summary: summarize(tool, input),
    error: "The caller must confirm this before it can be done.",
  };
}

/** The confirmation to record when `proposalId` is a live proposal for exactly this call, tool and input. */
export function confirmed(
  session: Session,
  tool: Tool,
  input: Record<string, unknown>,
  proposalId: string | undefined,
  now = Date.now(),
): Confirmation | undefined {
  const [exp, signature] = (proposalId ?? "").split(".");
  if (!exp || !signature || !/^\d+$/.test(exp) || Number(exp) < now)
    return undefined;
  const expected = Buffer.from(sign(`${bind(session, tool, input)}|${exp}`));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return undefined;
  return { proposalId: proposalId!, at: new Date(now).toISOString() };
}
