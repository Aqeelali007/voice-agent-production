"""Sarvam voices: which model each speaker belongs to (each speaker works only with its own model, but with
any language code). The ids live in packages/voice-catalog/sarvam.json, shared with the dashboard, which
lists and labels them on its voice page (its README says how to refresh them).
"""

import json
from pathlib import Path

SARVAM_CATALOGUE = Path(__file__).parents[3] / "packages" / "voice-catalog" / "sarvam.json"

SARVAM_MODEL_OF: dict[str, str] = {
    speaker: model
    for model, speakers in json.loads(SARVAM_CATALOGUE.read_text("utf-8")).items()
    for speaker in speakers
}
