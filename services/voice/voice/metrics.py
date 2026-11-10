"""Per-turn latency, for the talk page and (P12) the call record.

For each caller turn: when each stage first produced output, in ms after the caller stopped speaking.
  stt_final        the final transcript (includes the TURN_SILENCE_SECS Scribe waits before ending a turn)
  llm_first_token  the LLM's first text
  tts_first_byte   the TTS's first audio
  audio_out        the reply starts playing
"Stopped speaking" is the last audio a local Silero VAD heard as speech. That VAD only times turns: deciding
them stays with the STT vendor (voice/pipeline.py), so measuring can't change turn-taking.
"""

from dataclasses import dataclass

from loguru import logger
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADState
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    InputAudioRawFrame,
    LLMTextFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed

STAGES = ("stt_final", "llm_first_token", "tts_first_byte", "audio_out")


@dataclass
class TurnTimes:
    """Pipeline-clock times (ns) of one caller turn; a stage is None until it happens."""

    speech_end: int
    stt_final: int
    llm_first_token: int | None = None
    tts_first_byte: int | None = None
    audio_out: int | None = None

    def figures(self) -> dict[str, int]:
        """Each stage in ms after the caller stopped speaking."""
        return {stage: round((getattr(self, stage) - self.speech_end) / 1_000_000) for stage in STAGES}


class LatencyObserver(BaseObserver):
    """Times each caller turn; emits on_turn_latency(observer, figures) when the reply starts playing.

    Every timed turn's figures stay in `turns`, for the call record. Observers run off the audio path
    (Pipecat queues frames to them), so the VAD here never delays the call.
    """

    def __init__(self, vad: VADAnalyzer | None = None):
        super().__init__(observe_every_push=False)  # a frame's first push is when its producer made it
        self.turns: list[dict[str, int]] = []
        self._vad = vad or SileroVADAnalyzer()
        self._vad_sample_rate = 0
        self._last_speech: int | None = None
        self._turn: TurnTimes | None = None
        self._register_event_handler("on_turn_latency")

    async def on_push_frame(self, data: FramePushed):
        frame, at, turn = data.frame, data.timestamp, self._turn
        if isinstance(frame, InputAudioRawFrame):
            await self._listen(frame, at)
        elif isinstance(frame, TranscriptionFrame):
            # Each transcript (re)starts the turn: the reply that counts follows the caller's latest words.
            self._turn = None if self._last_speech is None else TurnTimes(self._last_speech, at)
            if self._turn is None:
                logger.debug("latency: the VAD heard no speech before this transcript; turn not timed")
            self._last_speech = None
        elif turn is None:
            return
        elif isinstance(frame, LLMTextFrame) and turn.llm_first_token is None:
            turn.llm_first_token = at
        elif isinstance(frame, TTSAudioRawFrame) and turn.llm_first_token and not turn.tts_first_byte:
            turn.tts_first_byte = at
        elif isinstance(frame, BotStartedSpeakingFrame) and turn.tts_first_byte:
            turn.audio_out, self._turn = at, None
            figures = turn.figures()
            self.turns.append(figures)
            logger.info(f"turn latency, ms after the caller stopped speaking: {figures}")
            await self._call_event_handler("on_turn_latency", figures)

    async def _listen(self, frame: InputAudioRawFrame, at: int):
        if frame.sample_rate != self._vad_sample_rate:
            self._vad.set_sample_rate(frame.sample_rate)
            self._vad_sample_rate = frame.sample_rate
        if await self._vad.analyze_audio(frame.audio) == VADState.SPEAKING:
            self._last_speech = at

    async def cleanup(self):
        await super().cleanup()
        await self._vad.cleanup()
