import { readFileSync } from "node:fs";

import { AgentSpec } from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import { capabilities } from "@/lib/capabilities";
import { removeEdge } from "@/lib/flow/ops";

const fixture = (name: string) =>
  AgentSpec.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../packages/agent-config/fixtures/spec/valid/${name}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
const none = { integrations: [], documents: [] };

describe("what the agent can and cannot do", () => {
  test("the gas agent, before anything is connected", () => {
    const { can, cannot } = capabilities(fixture("gas-support-telugu"), none);
    expect(can).toContain("Speaks Telugu and English.");
    expect(cannot).toContain(
      "Hand a call to a person: human handoff is off, so callers are told no one is available.",
    );
    expect(
      can.some((c) =>
        c.startsWith("Handles calls where: Caller asks about a delivery;"),
      ),
    ).toBe(true);
    expect(cannot).toContain("Doesn't speak Hindi.");
    expect(cannot).toContain(
      "Answer from your documents: it has none, so it knows only what its design says.",
    );
    expect(cannot.filter((c) => c.includes("not connected"))).toHaveLength(4);
  });

  test("a connected tool and a ready document move to what it can do", () => {
    const spec = fixture("gas-support-telugu");
    const integration = crypto.randomUUID();
    const document = crypto.randomUUID();
    spec.tools[0]!.integration_id = integration;
    spec.knowledge_sources = [{ document_id: document }];
    const { can, cannot } = capabilities(spec, {
      integrations: [{ id: integration, auth: "bearer", hasSecret: true }],
      documents: [{ id: document, fileName: "prices.pdf", status: "ready" }],
    });
    expect(can).toContain(
      `${spec.tools[0]!.name}: ${spec.tools[0]!.description}`,
    );
    expect(can).toContain("Answers from your documents: prices.pdf.");
    expect(cannot.filter((c) => c.includes("not connected"))).toHaveLength(3);
  });

  test("with handoff on, it offers the team, and says no transfer works without a phone line", () => {
    const { can, cannot } = capabilities(
      fixture("receptionist-call-limit-and-handoff"),
      none,
    );
    expect(can).toContain("Offers to hand the call to the front desk.");
    expect(cannot.some((c) => c.startsWith("Transfer a call yet:"))).toBe(true);
  });

  test("a flow without hand-off, and steps no call can reach, are named", () => {
    const spec = fixture("minimal-receptionist-hindi");
    expect(capabilities(spec, none).cannot).toEqual([
      "Doesn't speak Telugu or English.",
      "Answer from your documents: it has none, so it knows only what its design says.",
      "Hand a call to a person: human handoff is off.",
    ]);
    spec.workflow = removeEdge(spec.workflow, "e2");
    expect(capabilities(spec, none).cannot).toContain(
      'No path from the call start reaches "Answer".',
    );
  });
});
