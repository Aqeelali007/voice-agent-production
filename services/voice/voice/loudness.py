"""Keeps the agent's voice at one loudness on every call, whatever TTS provider or voice makes it."""

import numpy as np
from pipecat.frames.frames import Frame, TTSAudioRawFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

TARGET_DBFS = -20.0  # a clear speaking level with headroom before clipping
SPEECH_FLOOR_DBFS = -50.0  # chunks quieter than this are silence or padding and say nothing about the voice
MIN_GAIN = 0.25  # never mute a voice that is already loud
MAX_GAIN = 4.0  # never turn up noise or a very faint voice without limit
LEVEL_SMOOTHING = 0.3  # per speech chunk (~20-40 ms): the level estimate settles within about a second
GAIN_SMOOTHING = 0.2  # per speech chunk: the gain follows the level slowly enough not to pump
_FLOOR_RMS = 32768 * 10 ** (SPEECH_FLOOR_DBFS / 20)
_TARGET_RMS = 32768 * 10 ** (TARGET_DBFS / 20)


class VoiceLevel(FrameProcessor):
    """After the TTS: scales every chunk of speech audio toward a fixed level. Other frames pass untouched."""

    def __init__(self):
        super().__init__()
        self._level: float | None = None  # smoothed speech RMS, seeded by the first speech chunk
        self._gain = 1.0

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TTSAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            frame.audio = self._adjust(frame.audio)
        await self.push_frame(frame, direction)

    def _adjust(self, audio: bytes) -> bytes:
        if len(audio) < 2 or len(audio) % 2:
            return audio  # not whole 16-bit samples: passing it on beats breaking the call
        samples = np.frombuffer(audio, dtype=np.int16)
        rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
        if rms >= _FLOOR_RMS:
            if self._level is None:
                self._level = rms  # seeded by the first speech, so the first words are right
                self._gain = float(np.clip(_TARGET_RMS / rms, MIN_GAIN, MAX_GAIN))
            else:
                self._level += LEVEL_SMOOTHING * (rms - self._level)
                goal = float(np.clip(_TARGET_RMS / self._level, MIN_GAIN, MAX_GAIN))
                self._gain += GAIN_SMOOTHING * (goal - self._gain)
        return np.clip(samples * self._gain, -32768, 32767).astype(np.int16).tobytes()
