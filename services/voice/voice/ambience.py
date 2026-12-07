"""Optional background ambience under the agent's voice (spec.voice.ambience), looped for the whole call.

Pipecat's SoundfileMixer mixes a file into the transport's outgoing audio; it needs the file at the
transport's output rate, so ours decodes (libsndfile reads MP3), makes it mono and resamples it once per
file and rate, shared by every call. Any trouble means the call runs without ambience, never fails.
"""

import os
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr
from loguru import logger
from pipecat.audio.mixers.soundfile_mixer import SoundfileMixer

FILES = {
    "call_center": "call center.mp3",
    "general_store": "general stores.mp3",
    "hotel": "hotel ambience.mp3",
    "office": "office ambience.mp3",
    "quiet": "quiet ambience.mp3",
}
MAX_VOLUME = 1.0
_cache: dict[tuple[str, int], np.ndarray] = {}


def ambience_dir() -> Path:
    env = os.environ.get("AMBIENCE_DIR")
    return Path(env) if env else Path(__file__).resolve().parents[3] / "resources" / "background ambience"


def _decode(path: Path, rate: int) -> np.ndarray:
    key = (str(path), rate)
    if key not in _cache:
        data, source = sf.read(path, dtype="float32", always_2d=True)
        mono = data.mean(axis=1)
        if source != rate:
            mono = soxr.resample(mono, source, rate)
        _cache[key] = (np.clip(mono, -1, 1) * 32767).astype(np.int16)
    return _cache[key]


class AmbienceMixer(SoundfileMixer):
    def _load_sound_file(self, sound_name: str, file_name: str):
        try:
            self._sounds[sound_name] = _decode(Path(file_name), self._sample_rate)
        except Exception as error:
            logger.warning(f"ambience unavailable, call continues without it: {type(error).__name__}")


def make_ambience_mixer(ambience) -> AmbienceMixer | None:
    """The mixer for a spec's voice.ambience, or None when there is none or its sound can't be used."""
    if ambience is None:
        return None
    name = FILES.get(ambience.sound)
    path = ambience_dir() / name if name else None
    if path is None or not path.is_file():
        logger.warning(f"ambience skipped: sound {ambience.sound!r} not found")
        return None
    volume = min(max(float(ambience.volume), 0.0), MAX_VOLUME)
    return AmbienceMixer(sound_files={ambience.sound: str(path)}, default_sound=ambience.sound, volume=volume)
