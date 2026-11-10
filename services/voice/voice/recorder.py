"""Debug tap: writes exactly the audio that reaches the STT to a WAV file, to diagnose transcription quality.

On when RECORD_STT_AUDIO=1. Files go to services/voice/recordings/ (*.wav is gitignored).
"""

import wave
from datetime import datetime
from pathlib import Path

from loguru import logger
from pipecat.frames.frames import EndFrame, Frame, InputAudioRawFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

RECORDINGS = Path(__file__).parents[1] / "recordings"


class STTInputRecorder(FrameProcessor):
    def __init__(self):
        super().__init__()
        self._wav: wave.Wave_write | None = None

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, InputAudioRawFrame):
            if self._wav is None:
                RECORDINGS.mkdir(exist_ok=True)
                path = RECORDINGS / f"stt-input-{datetime.now():%Y%m%d-%H%M%S}.wav"
                self._wav = wave.open(str(path), "wb")
                self._wav.setnchannels(frame.num_channels)
                self._wav.setsampwidth(2)
                self._wav.setframerate(frame.sample_rate)
                logger.info(
                    f"recording STT input to {path} ({frame.sample_rate} Hz, {frame.num_channels} ch)"
                )
            self._wav.writeframes(frame.audio)
        elif isinstance(frame, EndFrame):
            self.close()
        await self.push_frame(frame, direction)

    def close(self):
        if self._wav is not None:
            self._wav.close()
            self._wav = None

    async def cleanup(self):
        await super().cleanup()
        self.close()
