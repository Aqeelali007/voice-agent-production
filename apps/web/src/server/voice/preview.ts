import type { Language } from "@voice/agent-config";

import { env } from "@/env";
import { sarvamModel, type Voice, voiceProblem } from "@/lib/voice-settings";
import { polishPcm } from "@/server/voice/polish";

// A short sample in the agent's language, spoken by the chosen voice with its settings, so the user hears
// it before saving. Made on the server: the Sarvam key never reaches the browser.

const TTS_URL = "https://api.sarvam.ai/text-to-speech"; // as in Pipecat's SarvamHttpTTSService
const SAMPLE_RATE = 8000; // as calls speak (services/voice/voice/tts.py), so the preview sounds like one

const SAMPLES: Record<Language, string> = {
  "te-IN":
    "నమస్కారం! మా సంస్థకు కాల్ చేసినందుకు ధన్యవాదాలు. చెప్పండి, మీకు ఏ సహాయం కావాలి?",
  "hi-IN":
    "नमस्ते! हमें कॉल करने के लिए धन्यवाद। बताइए, मैं आपकी क्या मदद करूँ?",
  "en-IN": "Hello! Thank you for calling. How can I help you today?",
};

// Each preview costs Sarvam credits and people replay the same one, so recent ones are kept in memory.
const cache = new Map<string, Uint8Array>();
const CACHED = 50;

// The voice filter on the samples of a PCM 16-bit mono 8 kHz WAV; anything else is returned as it came.
function polishWav(wav: Buffer): Buffer {
  if (wav.length < 12 || wav.toString("latin1", 0, 4) !== "RIFF") return wav;
  let pcm = false;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt " && body + 16 <= wav.length)
      pcm =
        wav.readUInt16LE(body) === 1 && // PCM
        wav.readUInt16LE(body + 2) === 1 && // mono
        wav.readUInt32LE(body + 4) === SAMPLE_RATE &&
        wav.readUInt16LE(body + 14) === 16;
    if (id === "data") {
      if (!pcm) return wav;
      // streamed WAVs may claim a size past the end
      const bytes = Math.min(size, wav.length - body) & ~1;
      const samples = new Int16Array(bytes / 2);
      for (let i = 0; i < samples.length; i++)
        samples[i] = wav.readInt16LE(body + 2 * i);
      const out = Buffer.from(wav);
      polishPcm(samples).forEach((v, i) => out.writeInt16LE(v, body + 2 * i));
      return out;
    }
    at = body + size + (size % 2);
  }
  return wav;
}

export type Preview = { audio: Uint8Array } | { error: string; status: number };

export async function previewVoice(
  voice: Voice,
  language: Language,
): Promise<Preview> {
  const problem = voiceProblem(voice);
  if (problem) return { error: problem, status: 400 };
  const key = env("SARVAM_API_KEY");
  if (!key)
    return {
      error: "Voice previews need SARVAM_API_KEY in the repo's .env.",
      status: 503,
    };

  const id = JSON.stringify([
    voice.voice_id,
    voice.speed,
    voice.pitch,
    voice.expressiveness,
    language,
    voice.polish === true,
  ]);
  const cached = cache.get(id);
  if (cached) return { audio: cached };

  let response: Response;
  try {
    response = await fetch(TTS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-subscription-key": key,
      },
      body: JSON.stringify({
        text: SAMPLES[language],
        target_language_code: language,
        speaker: voice.voice_id,
        model: sarvamModel(voice.voice_id),
        pace: voice.speed,
        speech_sample_rate: SAMPLE_RATE,
        ...(voice.pitch !== undefined && { pitch: voice.pitch }),
        ...(voice.expressiveness !== undefined && {
          temperature: voice.expressiveness,
        }),
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return {
      error:
        "Couldn't reach Sarvam. Check the internet connection and try again.",
      status: 502,
    };
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      return {
        error: "The Sarvam API key was rejected. Check SARVAM_API_KEY.",
        status: 502,
      };
    if (response.status === 402)
      return { error: "The Sarvam credits have run out.", status: 502 };
    if (response.status === 429)
      return {
        error: "Sarvam is busy right now. Try again in a minute.",
        status: 503,
      };
    console.error(
      "voice preview failed",
      response.status,
      (await response.text()).slice(0, 300),
    );
    return {
      error: "The preview couldn't be made. Please try again.",
      status: 502,
    };
  }
  const { audios } = (await response.json()) as { audios?: string[] };
  if (!audios?.[0])
    return { error: "Sarvam sent no audio. Please try again.", status: 502 };

  let audio: Buffer = Buffer.from(audios[0], "base64"); // a WAV file
  if (voice.polish === true) audio = polishWav(audio);
  cache.set(id, audio);
  if (cache.size > CACHED) cache.delete(cache.keys().next().value!);
  return { audio };
}
