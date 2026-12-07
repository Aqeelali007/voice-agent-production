import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { discover } from "@/server/builder/model";
import { EMPTY_REQUIREMENTS } from "@/server/builder/schemas";

// The OpenAI-compatible gateway with fetch stubbed and a streamed body: no network.

vi.mock("@/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/env")>()),
  env: (name: string) => process.env[name] || undefined,
}));

const turn = {
  requirements: { ...EMPTY_REQUIREMENTS, business_name: "Lakshmi Gas" },
  missing: ["opening hours"],
  ready: false,
  reply: "What are your opening hours?",
};
const ask = () =>
  discover(
    [{ role: "user", text: "We sell gas cylinders" }],
    EMPTY_REQUIREMENTS,
  );

/** An SSE response whose events are cut at `pieces` byte-ish boundaries. */
const stream = (
  deltas: object[],
  finish = "stop",
  split = (text: string) => [text],
) => {
  const events = [
    ...deltas.map((delta) => ({ choices: [{ delta }] })),
    { choices: [{ delta: {}, finish_reason: finish }] },
  ];
  const text =
    events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") +
    "data: [DONE]\n\n";
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        split(text).forEach((part) => controller.enqueue(encoder.encode(part)));
        controller.close();
      },
    }),
  );
};
const answerText = JSON.stringify(turn);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("SARVAM_API_KEY", "sarvam-key");
  vi.stubEnv("BUILDER_BASE_URL", "https://gw.example/v1/");
  vi.stubEnv("BUILDER_API_KEY", "gw-key");
  vi.stubEnv("BUILDER_MODEL", "moonshotai/kimi-k3.1-pro");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the builder on an OpenAI-compatible gateway", () => {
  test("is used only when both the URL and the key are set", async () => {
    fetchMock.mockImplementation(async () => stream([{ content: answerText }]));
    await ask();
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://gw.example/v1/chat/completions",
    );

    vi.stubEnv("BUILDER_API_KEY", "");
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({ choices: [{ message: { content: answerText } }] }),
      ),
    );
    await ask();
    expect(fetchMock.mock.calls[1]![0]).toBe(
      "https://api.sarvam.ai/v2/chat/completions",
    );
  });

  test("sends the key, the model, a JSON-object format and the schema in the prompt", async () => {
    fetchMock.mockImplementation(async () => stream([{ content: answerText }]));
    await ask();
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(init.body);
    expect(init.headers.authorization).toBe("Bearer gw-key");
    expect(body.model).toBe("moonshotai/kimi-k3.1-pro");
    expect(body.stream).toBe(true);
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.messages[0].content).toContain("matches this JSON Schema");
    expect(body.messages[0].content).toContain('"reply"');
  });

  test("joins an answer streamed in pieces, ignoring reasoning", async () => {
    const half = Math.floor(answerText.length / 2);
    fetchMock.mockImplementation(async () =>
      stream(
        [
          { reasoning_content: "thinking {not json}" },
          { reasoning: "more" },
          { content: answerText.slice(0, half) },
          { content: answerText.slice(half) },
        ],
        "stop",
        (text) => text.match(/[\s\S]{1,17}/g)!, // cuts inside events
      ),
    );
    expect(await ask()).toEqual(turn);
  });

  test("reads an answer in a code fence or with words around it", async () => {
    fetchMock.mockImplementationOnce(async () =>
      stream([{ content: "```json\n" + answerText + "\n```" }]),
    );
    expect(await ask()).toEqual(turn);
    fetchMock.mockImplementationOnce(async () =>
      stream([{ content: `Here you go: ${answerText} Done.` }]),
    );
    expect(await ask()).toEqual(turn);
  });

  test("an unusable answer, a cut-off and a refusal are builder errors", async () => {
    fetchMock.mockImplementationOnce(async () => stream([{ content: "no" }]));
    await expect(ask()).rejects.toThrow("answer wasn't usable");
    fetchMock.mockImplementationOnce(async () =>
      stream([{ content: "{" }], "length"),
    );
    await expect(ask()).rejects.toThrow("cut off");
    fetchMock.mockImplementationOnce(async () => stream([], "content_filter"));
    await expect(ask()).rejects.toThrow("can't help");
  });

  test.each([
    [401, "API key was rejected. Check BUILDER_API_KEY."],
    [403, "API key was rejected. Check BUILDER_API_KEY."],
    [402, "credits have run out"],
    [429, "busy right now"],
    [500, "ran into a problem"],
  ])("HTTP %i says what to do", async (status, message) => {
    fetchMock.mockResolvedValue(new Response("oops", { status }));
    await expect(ask()).rejects.toThrow(message);
  });

  test("a missing BUILDER_MODEL is explained", async () => {
    vi.stubEnv("BUILDER_MODEL", "");
    await expect(ask()).rejects.toThrow(
      "Set BUILDER_MODEL to one of your provider's model names.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("a network failure says the builder couldn't be reached", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(ask()).rejects.toThrow("Couldn't reach the builder");
  });
});
