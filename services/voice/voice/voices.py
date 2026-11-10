"""Voice catalogue: every voice the talk page's dropdown offers.

The Sarvam speaker ids, by model, live in packages/voice-catalog/sarvam.json, shared with the dashboard (its
README says how to refresh them). Each speaker works only with its own model, but with any language code. The
dashboard labels voices the same way (apps/web/src/server/voice-library/sarvam.ts).

A new vendor adds its voices here and its API adapter in voice/tts.py.
"""

import json
from dataclasses import dataclass
from pathlib import Path

SARVAM_CATALOGUE = Path(__file__).parents[3] / "packages" / "voice-catalog" / "sarvam.json"

SARVAM_MODEL_OF: dict[str, str] = {
    speaker: model
    for model, speakers in json.loads(SARVAM_CATALOGUE.read_text("utf-8")).items()
    for speaker in speakers
}

# Language tag inside bulbul:v4-flash ids (<name>_<tag>_<style>).
SARVAM_LANGUAGE_TAGS = {
    "te": "Telugu",
    "hi": "Hindi",
    "en": "English",
    "enhi": "Hinglish",
    "ta": "Tamil",
    "kn": "Kannada",
    "mr": "Marathi",
    "bn": "Bengali",
    "gu": "Gujarati",
    "pa": "Punjabi",
    "as": "Assamese",
}


@dataclass(frozen=True)
class Voice:
    provider: str  # vendor key in voice/tts.py PROVIDERS
    voice_id: str  # the vendor's own voice id, sent in its API call
    label: str  # shown in the dropdown
    group: str  # dropdown section
    language_tag: str | None  # the language the voice was made for; None = all languages


def _sarvam_voice(speaker: str, model: str) -> Voice:
    if model == "bulbul:v3":
        return Voice("sarvam", speaker, speaker.title(), "Sarvam Bulbul v3 · all languages", None)
    name, tag, style = speaker.split("_", 2)
    language = SARVAM_LANGUAGE_TAGS.get(tag, tag)
    return Voice(
        "sarvam",
        speaker,
        f"{name.title()} · {style.replace('_', ' ')}",
        f"Sarvam Bulbul v4-flash · {language}",
        tag,
    )


VOICES: list[Voice] = [_sarvam_voice(speaker, model) for speaker, model in SARVAM_MODEL_OF.items()]


def voices_for(language: str) -> list[Voice]:
    """All voices, those made for the agent's language first (e.g. "te-IN" -> Telugu personas), then v3."""
    tag = language.split("-")[0]
    return sorted(VOICES, key=lambda v: (v.language_tag != tag, v.language_tag is not None, v.group, v.label))
