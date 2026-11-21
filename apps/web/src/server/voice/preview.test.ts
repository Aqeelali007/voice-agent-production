import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { previewVoice } from "@/server/voice/preview";

// Sarvam is simulated: fetch is stubbed, so no request leaves the test.

const WAV = Buffer.from("RIFF....WAVEfmt ");
const v4 = {
  provider: "sarvam" as const,
  voice_id: "aarti_hi_customer",
  speed: 1,
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubEnv("SARVAM_API_KEY", "test-key");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("voice preview", () => {
  test("asks Sarvam for the sample with the voice's settings, and replays it from memory", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ audios: [WAV.toString("base64")] }),
    );
    const voice = { ...v4, speed: 1.2, pitch: -0.2 };

    expect(await previewVoice(voice, "hi-IN")).toEqual({ audio: WAV });
    expect(await previewVoice(voice, "hi-IN")).toEqual({ audio: WAV });

    expect(fetchMock).toHaveBeenCalledTimes(1); // the replay cost nothing
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.sarvam.ai/text-to-speech");
    expect(init.headers["api-subscription-key"]).toBe("test-key");
    expect(JSON.parse(init.body)).toMatchObject({
      target_language_code: "hi-IN",
      speaker: "aarti_hi_customer",
      model: "bulbul:v4-flash",
      pace: 1.2,
      pitch: -0.2,
      speech_sample_rate: 8000, // as calls speak
    });
    expect(JSON.parse(init.body)).not.toHaveProperty("temperature");
  });

  test("an expressive v3 voice sends Sarvam's temperature", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ audios: [WAV.toString("base64")] }),
    );

    await previewVoice(
      {
        provider: "sarvam",
        voice_id: "shubh",
        speed: 0.9,
        expressiveness: 0.8,
      },
      "te-IN",
    );

    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toMatchObject({
      model: "bulbul:v3",
      temperature: 0.8,
    });
  });

  test("a voice setting the voice can't take never reaches Sarvam", async () => {
    expect(await previewVoice({ ...v4, expressiveness: 0.5 }, "en-IN")).toEqual(
      {
        error: "This voice's expressiveness can't be changed.",
        status: 400,
      },
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("Sarvam's failures are said plainly", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 402 }));

    expect(await previewVoice({ ...v4, speed: 1.7 }, "en-IN")).toEqual({
      error: "The Sarvam credits have run out.",
      status: 502,
    });
  });
});
