import { randomUUID } from "node:crypto";

import type { Tool } from "@voice/agent-config";
import { beforeEach, describe, expect, test } from "vitest";

import {
  confirmed,
  PROPOSAL_MINUTES,
  propose,
  summarize,
} from "@/server/integrations/confirmation";
import type { Session } from "@/server/runtime/session";

const tool = {
  id: "native_whatsapp_send_template",
  name: "Send WhatsApp template",
  description: "Send one approved message.",
  input_schema: { type: "object", properties: {} },
  integration_id: randomUUID(),
  confirmation_mode: "caller_confirmation",
} as unknown as Tool;
const session = { sid: randomUUID() } as Session;
const input = { to: "+919848012345", slot: "9am" };

beforeEach(() => {
  process.env.RUNTIME_SECRET = "s".repeat(40);
});

describe("caller confirmation proposals", () => {
  test("the proposal says what would be done and carries a signed id", () => {
    const p = propose(session, tool, input);
    expect(p).toMatchObject({ ok: false, needs_confirmation: true });
    expect(p.summary).toBe(summarize(tool, input));
    expect(p.summary).toContain("Send WhatsApp template");
    expect(p.summary).toContain("slot: 9am");
  });

  test("the same call, tool and input confirm it, in any key order", () => {
    const { proposal_id } = propose(session, tool, input);
    const reordered = { slot: "9am", to: "+919848012345" };
    expect(confirmed(session, tool, reordered, proposal_id)?.proposalId).toBe(
      proposal_id,
    );
  });

  test("changed input, another call, another tool, a forgery or an expired id never confirm", () => {
    const { proposal_id } = propose(session, tool, input);
    expect(
      confirmed(session, tool, { ...input, slot: "10am" }, proposal_id),
    ).toBe(undefined);
    expect(
      confirmed({ sid: randomUUID() } as Session, tool, input, proposal_id),
    ).toBe(undefined);
    expect(
      confirmed(session, { ...tool, id: "other" }, input, proposal_id),
    ).toBe(undefined);
    expect(confirmed(session, tool, input, "99999999999999.forged")).toBe(
      undefined,
    );
    expect(confirmed(session, tool, input, undefined)).toBe(undefined);
    const later = Date.now() + (PROPOSAL_MINUTES + 1) * 60_000;
    expect(confirmed(session, tool, input, proposal_id, later)).toBe(undefined);
  });
});
