"""Per-turn latency, for the talk page and (P12) the call record.

For each caller turn: when each stage first produced output, in ms after the caller stopped speaking.
  stt_final        the final transcript (includes the turn detection: the VAD's stop time and Smart Turn)
  llm_first_token  the LLM's first text
  tts_first_byte   the TTS's first audio
  audio_out        the reply starts playing
`trace` adds safe stage-only timings without text, tool arguments/results, or provider credentials. "Stopped
speaking" is the last audio a local Silero VAD heard as speech; callers must give this observer the exact VAD
instance parameters used by the production pipeline so measurement cannot change turn-taking.
"""

from dataclasses import dataclass, field

from loguru import logger
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADAnalyzer, VADState
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    FunctionCallCancelFrame,
    FunctionCallResultFrame,
    FunctionCallsStartedFrame,
    InputAudioRawFrame,
    InterimTranscriptionFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    SystemFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    UserStoppedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed

STAGES = ("stt_final", "llm_first_token", "tts_first_byte", "audio_out")


@dataclass
class TurnCompleteTraceFrame(SystemFrame):
    """Marker for frames that record local turn completion."""


@dataclass
class SmartTurnCompleteFrame(TurnCompleteTraceFrame):
    """The local turn analyzer judged this speech endpoint complete."""


@dataclass
class LLMProviderOutputFrame(SystemFrame):
    """The provider streamed its first content or tool-call delta for the current request."""


@dataclass
class LLMRequestTimes:
    start: int
    first_output: int | None = None
    first_token: int | None = None


@dataclass
class FunctionTimes:
    name: str
    tool_call_id: str
    start: int
    end: int | None = None


@dataclass
class TurnTimes:
    """Pipeline-clock times (ns) of one caller turn; a stage is None until it happens."""

    speech_end: int
    stt_final: int
    llm_first_token: int | None = None
    tts_first_byte: int | None = None
    audio_out: int | None = None
    vad_stop: int | None = None
    stt_partial: int | None = None
    turn_complete: int | None = None
    user_turn_end: int | None = None
    llm_requests: list[LLMRequestTimes] = field(default_factory=list)
    functions: list[FunctionTimes] = field(default_factory=list)

    def _ms(self, at: int | None) -> int | None:
        return None if at is None else round((at - self.speech_end) / 1_000_000)

    def figures(self) -> dict:
        """Old latency fields plus an additive, content-free detailed trace."""
        figures = {stage: self._ms(getattr(self, stage)) for stage in STAGES}
        return {
            **figures,
            "turn_type": "tool" if self.functions else "plain",
            "trace": {
                "vad_stop": self._ms(self.vad_stop),
                "stt_partial": self._ms(self.stt_partial),
                "stt_final": figures["stt_final"],
                "turn_complete": self._ms(self.turn_complete),
                "user_turn_end": self._ms(self.user_turn_end),
                "llm_requests": [
                    {
                        "start": self._ms(request.start),
                        "first_output": self._ms(request.first_output),
                        "provider_ttft": (
                            None
                            if request.first_output is None
                            else round((request.first_output - request.start) / 1_000_000)
                        ),
                        # Legacy request text timing; provider output timing above is also populated for
                        # tool-only requests and is the one consumers must call provider TTFT.
                        "first_token": self._ms(request.first_token),
                        "ttft": (
                            None
                            if request.first_token is None
                            else round((request.first_token - request.start) / 1_000_000)
                        ),
                    }
                    for request in self.llm_requests
                ],
                "functions": [
                    {
                        "name": function.name,
                        "start": self._ms(function.start),
                        "end": self._ms(function.end),
                        "duration": (
                            None
                            if function.end is None
                            else round((function.end - function.start) / 1_000_000)
                        ),
                    }
                    for function in self.functions
                ],
                "tts_first_byte": figures["tts_first_byte"],
                "audio_out": figures["audio_out"],
            },
        }


class LatencyObserver(BaseObserver):
    """Times each caller turn; emits on_turn_latency(observer, figures) when the reply starts playing.

    Every timed turn's figures stay in `turns`, for the call record. Observers run off the audio path
    (Pipecat queues frames to them), so the VAD here never delays the call.
    """

    def __init__(self, vad: VADAnalyzer | None = None):
        super().__init__(observe_every_push=False)  # a frame's first push is when its producer made it
        self.turns: list[dict] = []
        if vad is None:
            # Lazy import avoids a module cycle and preserves direct construction with production settings.
            from voice.pipeline import VAD_PARAMS

            vad = SileroVADAnalyzer(params=VAD_PARAMS)
        self._vad = vad
        self._vad_sample_rate = 0
        self._last_speech: int | None = None
        self._turn: TurnTimes | None = None
        self._pending: dict[str, int] = {}
        self._calls: dict[str, FunctionTimes] = {}
        self._register_event_handler("on_turn_latency")

    async def on_push_frame(self, data: FramePushed):
        frame, at = data.frame, data.timestamp
        if isinstance(frame, InputAudioRawFrame):
            await self._listen(frame, at)
        elif isinstance(frame, VADUserStoppedSpeakingFrame):
            self._stage("vad_stop", at)
        elif isinstance(frame, TurnCompleteTraceFrame):
            self._stage("turn_complete", at)
        elif isinstance(frame, InterimTranscriptionFrame):
            self._stage("stt_partial", at)
        elif isinstance(frame, TranscriptionFrame):
            # Each transcript (re)starts the turn: the reply that counts follows the caller's latest words.
            self._turn = (
                None
                if self._last_speech is None
                else TurnTimes(
                    speech_end=self._last_speech,
                    stt_final=at,
                    vad_stop=self._pending.get("vad_stop"),
                    stt_partial=self._pending.get("stt_partial"),
                    turn_complete=self._pending.get("turn_complete"),
                )
            )
            if self._turn is None:
                logger.debug("latency: the VAD heard no speech before this transcript; turn not timed")
            self._last_speech = None
            self._pending = {}
            self._calls = {}
        elif self._turn is None:
            return
        elif isinstance(frame, UserStoppedSpeakingFrame) and self._turn.user_turn_end is None:
            self._turn.user_turn_end = at
        elif isinstance(frame, LLMFullResponseStartFrame):
            self._turn.llm_requests.append(LLMRequestTimes(start=at))
        elif isinstance(frame, LLMProviderOutputFrame):
            if self._turn.llm_requests and self._turn.llm_requests[-1].first_output is None:
                self._turn.llm_requests[-1].first_output = at
        elif isinstance(frame, FunctionCallsStartedFrame):
            for call in frame.function_calls:
                function = FunctionTimes(
                    name=call.function_name,
                    tool_call_id=call.tool_call_id,
                    start=at,
                )
                self._turn.functions.append(function)
                self._calls[call.tool_call_id] = function
        elif isinstance(frame, FunctionCallResultFrame | FunctionCallCancelFrame):
            function = self._calls.get(frame.tool_call_id)
            if function is not None and function.end is None:
                function.end = at
        elif isinstance(frame, LLMTextFrame):
            if self._turn.llm_first_token is None:
                self._turn.llm_first_token = at
            if self._turn.llm_requests and self._turn.llm_requests[-1].first_token is None:
                self._turn.llm_requests[-1].first_token = at
        elif (
            isinstance(frame, TTSAudioRawFrame)
            and self._turn.llm_first_token
            and not self._turn.tts_first_byte
        ):
            self._turn.tts_first_byte = at
        elif isinstance(frame, BotStartedSpeakingFrame) and self._turn.tts_first_byte:
            turn = self._turn
            turn.audio_out, self._turn = at, None
            figures = turn.figures()
            self.turns.append(figures)
            logger.info(f"turn latency, ms after the caller stopped speaking: {figures}")
            await self._call_event_handler("on_turn_latency", figures)

    def _stage(self, name: str, at: int):
        if self._turn is None or self._last_speech is not None:
            self._pending[name] = at
        elif getattr(self._turn, name) is None:
            setattr(self._turn, name, at)

    async def _listen(self, frame: InputAudioRawFrame, at: int):
        if frame.sample_rate != self._vad_sample_rate:
            self._vad.set_sample_rate(frame.sample_rate)
            self._vad_sample_rate = frame.sample_rate
        if await self._vad.analyze_audio(frame.audio) == VADState.SPEAKING:
            self._last_speech = at
            self._pending.pop("vad_stop", None)
            self._pending.pop("turn_complete", None)

    async def cleanup(self):
        await super().cleanup()
        await self._vad.cleanup()
