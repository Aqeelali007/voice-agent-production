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

  describe("the voice filter", () => {
    // a real PCM WAV (8 kHz mono 16-bit) with an extra chunk before `data`, as not every header is 44 bytes
    const pcm = Int16Array.from({ length: 800 }, (_, i) =>
      Math.round(8000 * Math.sin(i / 5)),
    );
    const head = Buffer.alloc(12 + 24 + 12 + 8);
    head.write("RIFF", 0);
    head.writeUInt32LE(head.length - 8 + pcm.length * 2, 4);
    head.write("WAVE", 8);
    head.write("fmt ", 12);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(8000, 24);
    head.writeUInt32LE(16000, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write("LIST", 36);
    head.writeUInt32LE(4, 40);
    head.write("INFO", 44);
    head.write("data", 48);
    head.writeUInt32LE(pcm.length * 2, 52);
    const sarvam = Buffer.concat([head, Buffer.from(pcm.buffer)]);

    test("on, the samples change and the header stays; off, Sarvam's audio comes back untouched; the two never mix", async () => {
      fetchMock.mockImplementation(async () =>
        Response.json({ audios: [sarvam.toString("base64")] }),
      );
      const off = await previewVoice(v4, "en-IN");
      const on = await previewVoice({ ...v4, polish: true }, "en-IN");
      const off2 = await previewVoice(v4, "en-IN");

      if (!("audio" in off) || !("audio" in on) || !("audio" in off2))
        throw new Error("no audio");
      expect(Buffer.from(off.audio).equals(sarvam)).toBe(true);
      expect(Buffer.from(off2.audio).equals(sarvam)).toBe(true);
      expect(Buffer.from(on.audio).subarray(0, head.length)).toEqual(head);
      expect(on.audio.length).toBe(sarvam.length);
      expect(Buffer.from(on.audio).equals(sarvam)).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2); // one per setting: the cache keeps them apart
    });

    test("a WAV that isn't 8 kHz mono PCM is left as it is", async () => {
      const other = Buffer.from(sarvam);
      other.writeUInt32LE(16000, 24);
      fetchMock.mockResolvedValue(
        Response.json({ audios: [other.toString("base64")] }),
      );
      const r = await previewVoice(
        { ...v4, polish: true, speed: 1.3 },
        "en-IN",
      );
      expect(r).toEqual({ audio: other });
    });
  });
});
