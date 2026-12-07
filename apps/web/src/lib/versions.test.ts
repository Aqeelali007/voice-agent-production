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

  test("a voice filter change is named apart from the voice", () => {
    const before = gasSpec();
    const after = gasSpec();
    after.voice.polish = true;
    expect(changesBetween(before, after)).toEqual(["Voice filter: off → on"]);
    expect(changesBetween(after, before)).toEqual(["Voice filter: on → off"]);
  });

  test("a background sound change is named apart from the voice", () => {
    const before = gasSpec();
    const after = gasSpec();
    after.voice.ambience = { sound: "call_center", volume: 0.1 };
    expect(changesBetween(before, after)).toEqual([
      "Background sound: none → call center at 10%",
    ]);
    after.voice.speed = 1.3;
    expect(changesBetween(after, before)).toEqual([
      "Background sound: call center at 10% → none",
      "Voice changed",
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
    // Settings calls no longer use aren't named.
    after.speech!.match_caller_pace = false;
    after.speech!.backchannel.cooldown_secs = 20;
    expect(changesBetween(before, after)).toEqual([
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

  describe("the prompt", () => {
    const before =
      "## Role\nYou answer calls.\n\n## Business rules\n- Be kind.\n- Never guess.\n\n## Tone\nWarm.";
    const changed = (
      after: string | undefined,
      from: string | undefined = before,
    ) =>
      changesBetween(
        { ...gasSpec(), prompt: from },
        { ...gasSpec(), prompt: after },
      );

    test("each line removed or added is named, in order, with its section", () => {
      expect(
        changed(
          before
            .replace("You answer", "మీరు answer")
            .replace("- Be kind.\n", "")
            .replace("Warm.", "Warm.\nQuick."),
        ),
      ).toEqual([
        "Prompt (Role) removed: “You answer calls.”",
        "Prompt (Role) added: “మీరు answer calls.”",
        "Prompt (Business rules) removed: “- Be kind.”",
        "Prompt (Tone) added: “Quick.”",
      ]);
    });

    test("a moved or repeated line shows, though its text was there before", () => {
      const moved = changed(
        before.replace(
          "- Be kind.\n- Never guess.",
          "- Never guess.\n- Be kind.",
        ),
      );
      expect(moved).toHaveLength(2);
      expect(moved[0]!.replace("removed", "added")).toBe(
        moved[1]!.replace("removed", "added"),
      );
      expect(changed(`${before}\nWarm.`)).toEqual([
        "Prompt (Tone) added: “Warm.”",
      ]);
      expect(changed(before, `${before}\nWarm.`)).toEqual([
        "Prompt (Tone) removed: “Warm.”",
      ]);
    });

    test("headings, spacing, and a prompt that's new", () => {
      expect(changed(before.replace("## Tone", "## Manner"))).toEqual([
        "Prompt removed: “## Tone”",
        "Prompt added: “## Manner”",
      ]);
      expect(changed(before.replaceAll("\n\n", "\n"))).toEqual([
        "Prompt: only its spacing changed",
      ]);
      expect(changed(before)).toEqual([]);
      expect(
        changesBetween(gasSpec(), { ...gasSpec(), prompt: "One.\nTwo." }),
      ).toEqual(["Prompt added: “One.”", "Prompt added: “Two.”"]);
    });

    test("the longest prompt, with nothing in common, is still compared quickly", () => {
      const lines = (letter: string) =>
        Array.from({ length: 6000 }, () => letter).join("\n");
      const start = performance.now();
      expect(changed(lines("b"), lines("a"))).toHaveLength(12_000);
      expect(performance.now() - start).toBeLessThan(5000);
    });

    test("parts the prompt replaces are called a summary, but only for agents with one", () => {
      const without = gasSpec();
      const edited = {
        ...without,
        agent: { ...without.agent, purpose: "Sell gas" },
        personality: { ...without.personality, tone: "brisk" },
        objectives: [...without.objectives, "Upsell"],
      };
      const parts = [
        "Purpose changed",
        "Personality changed",
        "Objective added: “Upsell”",
      ];
      expect(changesBetween(without, edited)).toEqual(parts);
      expect(
        changesBetween(
          { ...without, prompt: before },
          { ...edited, prompt: before },
        ),
      ).toEqual(
        parts.map((p) => `${p} (only a summary: calls follow the prompt)`),
      );
    });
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

  test("the conversation settings are named when they change; absent means off", () => {
    const before = gasSpec();
    const conversation = { mode: "open", end_uninterested: false } as const;
    expect(changesBetween(before, { ...before, conversation })).toEqual([
      "Flexible conversation turned on",
    ]);
    expect(
      changesBetween(before, {
        ...before,
        conversation: { mode: "guided", end_uninterested: false },
      }),
    ).toEqual([]);
    expect(
      changesBetween(
        { ...before, conversation },
        {
          ...before,
          conversation: { ...conversation, end_uninterested: true },
        },
      ),
    ).toEqual(["Ending calls with no interest turned on"]);
  });
});
