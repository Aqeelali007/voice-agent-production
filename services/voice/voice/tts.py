"""TTS vendors behind one call: make_tts(voice, language, speed).

Vendors differ in what their API lets us control, so each gets an adapter here that maps our settings onto
its API: Sarvam takes pace 0.5-2.0 and (bulbul:v4-flash only) pitch; Cartesia takes speed 0.6-1.5 and has
no pitch. To add a vendor: write its builder, add a Provider entry, and list its voices in voice/voices.py.
The talk page reads speed_range from here, so its slider always matches the selected voice's vendor.
"""

import os
from collections.abc import Callable
from dataclasses import dataclass

from pipecat.services.cartesia.tts import CartesiaTTSService, GenerationConfig
from pipecat.services.sarvam.tts import SarvamTTSService
from pipecat.services.tts_service import TTSService
from pipecat.transcriptions.language import Language

from voice.config import VoiceRef
from voice.voices import SARVAM_MODEL_OF

DEFAULT_SPEED = 1.0


@dataclass(frozen=True)
class Provider:
    speed_range: tuple[float, float] | None  # None: the vendor's speed can't be changed
    build: Callable[[str, Language, float], TTSService]  # (voice_id, language, speed)


def _sarvam(voice_id: str, language: Language, speed: float) -> TTSService:
    model = SARVAM_MODEL_OF.get(voice_id)
    if model is None:
        raise ValueError(f"unknown Sarvam voice {voice_id!r}")
    return SarvamTTSService(
        api_key=os.environ["SARVAM_API_KEY"],
        sample_rate=22050,  # Bulbul ignores the pipeline rate; the output transport resamples to 16 kHz
        settings=SarvamTTSService.Settings(
            model=model,  # each Sarvam voice works only with its own model
            voice=voice_id,
            language=language,
            pace=speed,
            pitch=-0.1 if model == "bulbul:v4-flash" else None,  # founder's setting; v3 has no pitch
        ),
    )


def _cartesia(voice_id: str, language: Language, speed: float) -> TTSService:
    return CartesiaTTSService(
        api_key=os.environ["CARTESIA_API_KEY"],
        sample_rate=8000,  # generated at 8 kHz (phone-like); the output transport resamples it to 16 kHz
        settings=CartesiaTTSService.Settings(
            voice=voice_id, language=language, generation_config=GenerationConfig(speed=speed)
        ),
    )


PROVIDERS: dict[str, Provider] = {
    "sarvam": Provider(speed_range=(0.5, 2.0), build=_sarvam),
    "cartesia": Provider(speed_range=(0.6, 1.5), build=_cartesia),
}


def make_tts(voice: VoiceRef, language: Language, speed: float = DEFAULT_SPEED) -> TTSService:
    provider = PROVIDERS[voice.provider]
    if provider.speed_range is None:
        speed = DEFAULT_SPEED
    elif not provider.speed_range[0] <= speed <= provider.speed_range[1]:
        raise ValueError(f"{voice.provider} speed must be in {provider.speed_range}, got {speed}")
    return provider.build(voice.voice_id, language, speed)
