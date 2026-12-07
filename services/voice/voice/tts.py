"""TTS vendors behind one call: make_tts(voice, language), with the agent spec's voice settings.

Vendors differ in what their API lets us control, so each gets an adapter here that maps the spec's voice
onto its API: Sarvam takes pace 0.5-2.0, pitch (bulbul:v4-flash) and temperature, our "expressiveness"
(bulbul:v3); Cartesia takes speed 0.6-1.5 only. The dashboard offers the same settings per voice
(apps/web/src/lib/voice-settings.ts). To add a vendor: write its builder and add a Provider entry.
"""

import os
from collections.abc import Callable
from dataclasses import dataclass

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
CARTESIA_MODEL = "sonic-3.6"  # Pipecat 1.15's default for CartesiaTTSService


@dataclass(frozen=True)
class Provider:
    speed_range: tuple[float, float]
    build: Callable[[Voice, Language], TTSService]
    # Our emotion name (voice/prompts.py, EMOTIONS) -> the vendor's markup. None: the voice has no emotion
    # control, the model isn't asked for markers, and any it writes are removed before the voice.
    emotion: Callable[[str], str] | None = None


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
            generation_config=GenerationConfig(speed=voice.speed, emotion="neutral"),
        ),
    )


def cartesia_emotion(name: str) -> str:
    """Cartesia Sonic 3: an inline tag before the text, English only; all our names are values it documents
    (docs.cartesia.ai/build-with-cartesia/sonic-3/volume-speed-emotion)."""
    return f'<emotion value="{name}"/>'


# Emotion tags are off for every voice (founder, 2026-12-07): with no translator the model isn't asked for
# markers and any it writes are removed. To turn them back on for Cartesia: emotion=cartesia_emotion.
PROVIDERS: dict[str, Provider] = {
    "sarvam": Provider(speed_range=(0.5, 2.0), build=_sarvam),
    "cartesia": Provider(speed_range=(0.6, 1.5), build=_cartesia),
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
