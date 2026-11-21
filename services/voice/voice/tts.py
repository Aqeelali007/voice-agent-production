"""TTS vendors behind one call: make_tts(voice, language), with the agent spec's voice settings.

Vendors differ in what their API lets us control, so each gets an adapter here that maps the spec's voice
onto its API: Sarvam takes pace 0.5-2.0, pitch (bulbul:v4-flash) and temperature, our "expressiveness"
(bulbul:v3); Cartesia takes speed 0.6-1.5 only. The dashboard offers the same settings per voice
(apps/web/src/lib/voice-settings.ts). To add a vendor: write its builder and add a Provider entry.

Each vendor also has a synthesize(text, voice, language) -> 16-bit mono PCM at SAMPLE_RATE over its REST API,
for the short backchannel clips (voice/speech.py), and a live speed update (caller pace matching).
"""

import base64
import io
import os
import wave
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import aiohttp
from pipecat.frames.frames import TTSAudioRawFrame
from pipecat.services.cartesia.tts import CartesiaTTSService, GenerationConfig
from pipecat.services.sarvam.tts import SarvamTTSService
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService
from pipecat.transcriptions.language import Language

from voice.spec import Voice
from voice.voices import SARVAM_MODEL_OF

# The agent's voice, at the rate a phone line carries it: generated at 8 kHz and sent on as is (bot.py sets
# the pipeline's output to the same rate), so a browser test sounds like a phone call.
SAMPLE_RATE = 8000
CARTESIA_MODEL = "sonic-3.6"  # Pipecat 1.15's default for CartesiaTTSService, named so clips use the same
TIMEOUT = aiohttp.ClientTimeout(total=30)


@dataclass(frozen=True)
class Provider:
    speed_range: tuple[float, float]
    build: Callable[[Voice, Language], TTSService]
    synthesize: Callable[[str, Voice, str], Awaitable[bytes]]  # (text, voice, language code) -> PCM
    speed: Callable[[float], TTSSettings]  # the settings delta that changes the speed of a live TTS


def model_of(voice: Voice) -> str | None:
    return SARVAM_MODEL_OF.get(voice.voice_id) if voice.provider == "sarvam" else CARTESIA_MODEL


def _sarvam(voice: Voice, language: Language) -> TTSService:
    model = SARVAM_MODEL_OF.get(voice.voice_id)
    if model is None:
        raise ValueError(f"unknown Sarvam voice {voice.voice_id!r}")
    return SarvamTTSService(
        api_key=os.environ["SARVAM_API_KEY"],
        sample_rate=SAMPLE_RATE,  # Bulbul ignores the pipeline's rate: without it, 22.05 or 24 kHz
        settings=SarvamTTSService.Settings(
            model=model,  # each Sarvam voice works only with its own model
            voice=voice.voice_id,
            language=language,
            pace=voice.speed,
            pitch=voice.pitch if model == "bulbul:v4-flash" else None,
            temperature=voice.expressiveness if model == "bulbul:v3" else None,
        ),
    )


def _cartesia(voice: Voice, language: Language) -> TTSService:
    return CartesiaTTSService(
        api_key=os.environ["CARTESIA_API_KEY"],
        sample_rate=SAMPLE_RATE,
        settings=CartesiaTTSService.Settings(
            model=CARTESIA_MODEL,
            voice=voice.voice_id,
            language=language,
            generation_config=GenerationConfig(speed=voice.speed),
        ),
    )


async def _sarvam_synthesize(text: str, voice: Voice, language: str) -> bytes:
    """Sarvam's REST text-to-speech, with the fields Pipecat 1.15's SarvamHttpTTSService sends (and the
    dashboard's voice preview): the voice's settings as _sarvam gives them to the live voice. The audio comes
    back as base64 WAV; one not in the format asked for is a failure."""
    model = SARVAM_MODEL_OF[voice.voice_id]
    body = {
        "text": text,
        "target_language_code": language,
        "speaker": voice.voice_id,
        "model": model,
        "pace": voice.speed,
        "speech_sample_rate": SAMPLE_RATE,
        **({"pitch": voice.pitch} if model == "bulbul:v4-flash" and voice.pitch is not None else {}),
        **({"temperature": voice.expressiveness} if model == "bulbul:v3" and voice.expressiveness else {}),
    }
    headers = {"api-subscription-key": os.environ["SARVAM_API_KEY"]}
    async with (
        aiohttp.ClientSession(timeout=TIMEOUT) as http,
        http.post("https://api.sarvam.ai/text-to-speech", json=body, headers=headers) as response,
    ):
        response.raise_for_status()
        audio = base64.b64decode((await response.json())["audios"][0])
    with wave.open(io.BytesIO(audio)) as wav:
        if (wav.getframerate(), wav.getsampwidth(), wav.getnchannels()) != (SAMPLE_RATE, 2, 1):
            raise ValueError(f"Sarvam sent {wav.getframerate()} Hz, {wav.getsampwidth() * 8}-bit audio")
        return wav.readframes(wav.getnframes())


async def _cartesia_synthesize(text: str, voice: Voice, language: str) -> bytes:
    """docs.cartesia.ai/api-reference/tts/bytes (read 2026-11-15): raw 16-bit PCM back."""
    body = {
        "model_id": CARTESIA_MODEL,
        "transcript": text,
        "voice": {"mode": "id", "id": voice.voice_id},
        "language": language.split("-")[0],
        "output_format": {"container": "raw", "encoding": "pcm_s16le", "sample_rate": SAMPLE_RATE},
        "generation_config": {"speed": voice.speed},
    }
    headers = {"Authorization": f"Bearer {os.environ['CARTESIA_API_KEY']}", "Cartesia-Version": "2026-08-14"}
    async with (
        aiohttp.ClientSession(timeout=TIMEOUT) as http,
        http.post("https://api.cartesia.ai/tts/bytes", json=body, headers=headers) as response,
    ):
        response.raise_for_status()
        return await response.read()


# Speed is live on both: Pipecat 1.15's Sarvam service resends its config with the new pace, and its
# Cartesia service sends generation_config with every message.
PROVIDERS: dict[str, Provider] = {
    "sarvam": Provider(
        speed_range=(0.5, 2.0),
        build=_sarvam,
        synthesize=_sarvam_synthesize,
        speed=lambda speed: SarvamTTSService.Settings(pace=speed),
    ),
    "cartesia": Provider(
        speed_range=(0.6, 1.5),
        build=_cartesia,
        synthesize=_cartesia_synthesize,
        speed=lambda speed: CartesiaTTSService.Settings(generation_config=GenerationConfig(speed=speed)),
    ),
}


def make_tts(voice: Voice, language: Language) -> TTSService:
    provider = PROVIDERS[voice.provider]
    if not provider.speed_range[0] <= voice.speed <= provider.speed_range[1]:
        raise ValueError(f"{voice.provider} speed must be in {provider.speed_range}, got {voice.speed}")
    return provider.build(voice, language)


class TextOnlyTTS(TTSService):
    """Text mode: says nothing out loud (10 ms of silence per sentence), so the agent's lines still reach the
    context and the browser exactly as in a voice call, without a TTS vendor."""

    def __init__(self):
        super().__init__(sample_rate=SAMPLE_RATE, settings=TTSSettings(model=None, voice=None, language=None))

    async def run_tts(self, text: str, context_id: str):
        silence = bytes(SAMPLE_RATE // 100 * 2)  # 10 ms of 16-bit audio
        yield TTSAudioRawFrame(audio=silence, sample_rate=SAMPLE_RATE, num_channels=1, context_id=context_id)
