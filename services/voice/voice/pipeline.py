"""Builds the voice pipeline for one agent config: STT -> context builder -> LLM -> TTS.

Barge-in and stale-reply dropping are Pipecat's own: a user turn start broadcasts an InterruptionFrame,
which cancels the in-flight LLM stream and TTS context; tests/test_pipeline.py proves it.
"""

import os
from typing import Any

from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.frames.frames import (
    Frame,
    LLMContextFrame,
    ProposedUserStartedSpeakingFrame,
    ProposedUserStoppedSpeakingFrame,
    STTUpdateSettingsFrame,
    TTSUpdateSettingsFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.elevenlabs.stt import CommitStrategy, ElevenLabsRealtimeSTTService
from pipecat.services.llm_service import FunctionCallParams, LLMService
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.services.settings import STTSettings, TTSSettings
from pipecat.services.soniox.stt import SonioxSTTService
from pipecat.services.stt_service import STTService
from pipecat.transcriptions.language import Language
from pipecat.turns.user_start import ExternalUserTurnStartStrategy
from pipecat.turns.user_stop import ExternalUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies

from voice.config import AgentConfig
from voice.context import build_context
from voice.recorder import STTInputRecorder
from voice.tts import make_tts

LANGUAGES = {"te-IN": Language.TE_IN, "hi-IN": Language.HI_IN, "en-IN": Language.EN_IN}
SWITCHABLE = {"telugu": Language.TE_IN, "hindi": Language.HI_IN}
# shortcut: characters, sized for Gemma 4's long context with a whole PDF; revisit with P5 latency.
CONTEXT_BUDGET_CHARS = 120_000
# Seconds of silence before Scribe ends an utterance (ElevenLabs' vad_silence_threshold_secs). 1.0 measured
# best over real WebRTC: 0.8% CER, one commit per passage; 0.6 chopped sentences (12.7%), default 19.8%.
TURN_SILENCE_SECS = float(os.getenv("TURN_SILENCE_SECS") or 1.0)
if not 0.3 <= TURN_SILENCE_SECS <= 3.0:  # ElevenLabs' range; outside it the session transcribes nothing
    raise ValueError(f"TURN_SILENCE_SECS must be 0.3-3.0, got {TURN_SILENCE_SECS}")


class VendorTurnElevenLabsSTT(ElevenLabsRealtimeSTTService):
    """Scribe decides the turn, like Soniox: its server VAD commits each utterance.

    Its first partial transcript starts the user turn (and barges in on the bot); its commit ends it.
    No local VAD or smart-turn runs.
    """

    def __init__(self, **kwargs):
        super().__init__(commit_strategy=CommitStrategy.VAD, **kwargs)
        self._in_turn = False

    async def _on_partial_transcript(self, data: dict):
        if data.get("text", "").strip() and not self._in_turn:
            self._in_turn = True
            await self.broadcast_frame(ProposedUserStartedSpeakingFrame)
        await super()._on_partial_transcript(data)

    async def _on_committed_transcript(self, data: dict):
        await super()._on_committed_transcript(data)  # pushes the TranscriptionFrame
        if self._in_turn:
            self._in_turn = False
            await self.broadcast_frame(ProposedUserStoppedSpeakingFrame)


def make_stt(language: Language) -> STTService:
    # Whichever STT key is set wins, ElevenLabs first.
    if os.getenv("ELEVENLABS_API_KEY"):
        # Pinned to one language (auto-detect mislabelled Telugu as Russian/English); set_language
        # switches it.
        return VendorTurnElevenLabsSTT(
            api_key=os.environ["ELEVENLABS_API_KEY"],
            settings=ElevenLabsRealtimeSTTService.Settings(
                model="scribe_v2_realtime", language=language, vad_silence_threshold_secs=TURN_SILENCE_SECS
            ),
        )
    # Soniox's own endpoint detection ends turns, and it supplies the matching turn strategies itself.
    hints = list(dict.fromkeys([language, *SWITCHABLE.values(), Language.EN]))
    return SonioxSTTService(
        api_key=os.environ["SONIOX_API_KEY"],
        vad_force_turn_endpoint=False,
        settings=SonioxSTTService.Settings(language_hints=hints),
    )


SET_LANGUAGE = FunctionSchema(
    name="set_language",
    description="Switch the language the caller is heard and answered in.",
    properties={"language": {"type": "string", "enum": list(SWITCHABLE)}},
    required=["language"],
)


async def set_language(params: FunctionCallParams):
    language = SWITCHABLE.get(params.arguments.get("language"))
    if language is None:
        await params.result_callback({"error": f"language must be one of {list(SWITCHABLE)}"})
        return
    # TTS sits after the LLM (push down), STT before it (push up); both reconnect in the new language.
    await params.llm.push_frame(TTSUpdateSettingsFrame(delta=TTSSettings(language=language)))
    await params.llm.push_frame(
        STTUpdateSettingsFrame(delta=STTSettings(language=language)), FrameDirection.UPSTREAM
    )
    await params.result_callback({"language": params.arguments["language"]})


def make_llm() -> LLMService:
    llm = SarvamLLMService(
        api_key=os.environ["SARVAM_API_KEY"],
        settings=SarvamLLMService.Settings(model=os.getenv("SARVAM_LLM_MODEL", "gemma4")),
    )
    llm.register_function("set_language", set_language)
    return llm


class ContextBuilder(FrameProcessor):
    """Rebuilds the context with build_context before every LLM call (system prompt, trimming)."""

    def __init__(self, config: AgentConfig, budget: int = CONTEXT_BUDGET_CHARS):
        super().__init__()
        self._config = config
        self._budget = budget

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame):
            history = [m for m in frame.context.messages if not _is_system(m)]
            frame.context.set_messages(build_context(self._config, history, self._budget))
        await self.push_frame(frame, direction)


def _is_system(message: Any) -> bool:
    return isinstance(message, dict) and message.get("role") == "system"


def build_pipeline(
    config: AgentConfig,
    transport,
    *,
    stt: FrameProcessor | None = None,
    llm: LLMService | None = None,
    tts: FrameProcessor | None = None,
    user_params: LLMUserAggregatorParams | None = None,
) -> tuple[Pipeline, LLMContext]:
    """Services and user params can be swapped: the bot passes the TTS for the voice picked for this call,
    tests pass fakes. By default the TTS uses the agent config's voice."""
    stt = stt or make_stt(LANGUAGES[config.language])
    llm = llm or make_llm()
    tts = tts or make_tts(config.voice, LANGUAGES[config.language])
    if user_params is None and isinstance(stt, VendorTurnElevenLabsSTT):
        # Follow the STT's turn signals; 0.1 s settle since each turn has one committed transcript.
        user_params = LLMUserAggregatorParams(
            user_turn_strategies=UserTurnStrategies(
                start=[ExternalUserTurnStartStrategy()], stop=[ExternalUserTurnStopStrategy(timeout=0.1)]
            )
        )

    context = LLMContext(build_context(config, [], CONTEXT_BUDGET_CHARS), tools=[SET_LANGUAGE])
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(context, user_params=user_params)
    pipeline = Pipeline(
        [
            transport.input(),
            *([STTInputRecorder()] if os.getenv("RECORD_STT_AUDIO") == "1" else []),
            stt,
            user_aggregator,
            ContextBuilder(config),
            llm,
            tts,
            transport.output(),
            assistant_aggregator,
        ]
    )
    return pipeline, context
