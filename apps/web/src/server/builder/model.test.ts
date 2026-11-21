import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { BuilderError, discover } from "@/server/builder/model";
import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";

// The Sarvam path with fetch stubbed: no real request leaves the test.

const turn = {
  requirements: { ...EMPTY_REQUIREMENTS, business_name: "Lakshmi Gas" },
  missing: ["opening hours"],
  ready: false,
  reply: "What are your opening hours?",
};
const answer = (content: string, finish_reason = "stop") =>
  new Response(
    JSON.stringify({ choices: [{ finish_reason, message: { content } }] }),
  );
const ask = () =>
  discover(
    [{ role: "user", text: "We sell gas cylinders" }],
    EMPTY_REQUIREMENTS,
  );

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", ""); // no Claude key: Sarvam answers
  vi.stubEnv("SARVAM_API_KEY", "test-key");
  vi.stubEnv("BUILDER_MODEL", "");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the builder on Sarvam", () => {
  test("asks for an answer held to the schema and returns it parsed", async () => {
    fetchMock.mockResolvedValue(answer(JSON.stringify(turn)));

    expect(await ask()).toEqual(turn);

    const [url, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(init.body);
    expect(url).toBe("https://api.sarvam.ai/v2/chat/completions");
    expect(init.headers["api-subscription-key"]).toBe("test-key");
    expect(body.model).toBe("glm5.3");
    expect(body.reasoning_effort).toBe("low");
    expect(body.messages[0].role).toBe("system");
    expect(body.messages.at(-1).content).toContain("We sell gas cylinders");
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.required).toContain("reply");
    expect(body.response_format.json_schema.schema).not.toHaveProperty(
      "$schema",
    );
  });

  test.each([
    [() => new Response("{}", { status: 402 }), "credits have run out"],
    [() => new Response("{}", { status: 401 }), "Check SARVAM_API_KEY"],
    [() => answer('{"reply": "only part'), "wasn't usable"],
    [() => answer(JSON.stringify({ ...turn, ready: "yes" })), "wasn't usable"],
    [() => answer(JSON.stringify(turn), "length"), "cut off"],
  ])(
    "a failed answer becomes a message for the user (%#)",
    async (reply, words) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      fetchMock.mockResolvedValue(reply());

      const error = await ask().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BuilderError);
      expect((error as Error).message).toContain(words);
    },
  );
});
