import { readFileSync } from "node:fs";

import { type AgentSpec, DEFAULT_SPEECH } from "@voice/agent-config";
import { describe, expect, test } from "vitest";

import { canonical, changesBetween } from "@/lib/versions";

const gasSpec = (): AgentSpec =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../../packages/agent-config/fixtures/spec/valid/gas-support-telugu.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );

describe("changes between versions", () => {
  test("the same spec, whatever its key order, has no changes", () => {
    const spec = gasSpec();
    const reordered = canonical(spec) as AgentSpec;
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(spec));
    expect(changesBetween(spec, reordered)).toEqual([]);
  });

  test("each change is named in words, in the review page's order", () => {
    const before = gasSpec();
    const after = gasSpec();
    after.agent.name = "Lakshmi Gas";
    after.voice.speed = 1.1;
    const greet = after.workflow.nodes.find((n) => n.id === "greet")!;
    greet.say = "Namaskaram!";
    after.workflow.nodes.find((n) => n.id === "intent")!.position = {
      x: 5,
      y: 5,
    };
    after.workflow.edges = after.workflow.edges.filter(
      (e) => e.id !== "e_start",
    );
    after.tools[0]!.integration_id = "6f1c4b8e-0d8a-4c47-9d0e-6d6a2a7f0c11";
    after.guardrails.push("Never promise a delivery time.");

    expect(changesBetween(before, after)).toEqual([
      "Name: “Lakshmi Gas helpline” → “Lakshmi Gas”",
      "Voice changed",
      `Step changed: “${greet.name}”`,
      "Connection removed: “Call received” → “Greeting”",
      "Steps moved on the canvas", // a moved step alone isn't a changed step
      "Tool changed: “Check delivery status”",
      "Guardrail added: “Never promise a delivery time.”",
    ]);
  });

  test("added and removed steps and tools are named from the version that has them", () => {
    const before = gasSpec();
    const after = gasSpec();
    after.workflow.nodes.push({
      id: "survey",
      type: "llm_response",
      name: "Ask for feedback",
    });
    after.tools = after.tools.filter((t) => t.id !== "get_price");

    expect(changesBetween(before, after)).toEqual([
      "Step added: “Ask for feedback”",
      "Tool removed: “Get price”",
    ]);
    expect(changesBetween(after, before)).toEqual([
      "Step removed: “Ask for feedback”",
      "Tool added: “Get price”",
    ]);
  });

  test("speech delivery changes are named; no speech is the same as the defaults", () => {
    const before = gasSpec();
    delete before.speech;
    expect(
      changesBetween(before, { ...before, speech: DEFAULT_SPEECH }),
    ).toEqual([]);

    const after = gasSpec(); // listening sounds on, అండి, LPG
    after.speech!.match_caller_pace = false;
    after.speech!.backchannel.cooldown_secs = 20;
    expect(changesBetween(before, after)).toEqual([
      "Speech delivery: listening sounds turned on",
      "Speech delivery: when listening sounds play changed",
      "Speech delivery: matching the caller's pace turned off",
      "Speech delivery: how to address callers changed",
      "Pronunciation added: “LPG”",
    ]);
    after.speech!.pronunciations[0]!.say_as = "L P G";
    expect(changesBetween(gasSpec(), after)).toContain(
      "Pronunciation changed: “LPG”",
    );
    expect(changesBetween(after, before)).toContain(
      "Pronunciation removed: “LPG”",
    );
  });

  test("the call time limit and human handoff are named when they change", () => {
    const before = gasSpec();
    const after = {
      ...before,
      call_limit: { max_seconds: 300, warn_seconds: 60 },
    };
    expect(changesBetween(before, after)).toEqual(["Call time limit changed"]);
    const handoff = {
      enabled: false,
      hours: [],
      timezone: "Asia/Kolkata",
      max_wait_secs: 60,
      fallback: "end" as const,
      callback_allowed: false,
    };
    expect(changesBetween(after, { ...after, handoff })).toEqual([
      "Human handoff changed",
    ]);
  });
});
