"""Builds the voice pipeline for one call: STT -> context builder -> LLM -> TTS, run by the call's flow.

Turn-taking with Scribe: all of the caller's audio streams to it, silence included. Silero VAD hears the
caller start and stop; at each stop, Smart Turn v3 judges whether they're done, and only then is Scribe asked
to commit the transcript, so a pause the model calls unfinished doesn't split it. The turn ends when that
transcript arrives. The settings and their simulated trade-offs: README.md, "Turn-taking".

Barge-in and stale-reply dropping are Pipecat's own: a user turn start broadcasts an InterruptionFrame,
which cancels the in-flight LLM stream and TTS context; tests/test_pipeline.py and tests/test_barge_in.py
prove it.

Language: the call's state (voice/flow.py) says which language the call is in; a LanguageSync in front of the
STT and the TTS switches each to it before the next frame reaches them (tests/test_language.py).

Speech delivery: SpokenText keeps stage directions and markup out of what's said; the TTS says the spec's
pronunciations. Listening sounds (backchannels), caller pace matching and the barge-in note were removed
from the pipeline: the spec's `backchannel` and `match_caller_pace` settings are accepted and ignored.

Clarification (new_features.md Part 4): the "heard" CallReporter keeps each caller turn's words with the
STT's confidence; the ContextBuilder judges each turn for clarity and notes unclear words for that reply;
after UNDERSTANDING_LIMIT unclear turns in a row the agent stops asking (tests/test_clarify.py).
"""

import asyncio
import json
import os
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal

from loguru import logger
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import (
    AggregatedTextFrame,
    Frame,
    InputAudioRawFrame,
    LLMContextFrame,
    LLMFullResponseStartFrame,
    StartFrame,
    STTUpdateSettingsFrame,
    SystemFrame,
    TranscriptionFrame,
    TTSSpeakFrame,
    TTSUpdateSettingsFrame,
    UserStoppedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.processors.frameworks.rtvi import RTVISendTextFrame
from pipecat.services.elevenlabs.stt import CommitStrategy, ElevenLabsRealtimeSTTService
from pipecat.services.llm_service import LLMService
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.services.settings import STTSettings, TTSSettings
from pipecat.services.soniox.stt import SonioxSTTService
from pipecat.services.stt_service import STTService, WebsocketSTTService
from pipecat.services.tts_service import TTSService
from pipecat.transcriptions.language import Language
from pipecat.turns.user_stop import TurnAnalyzerUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.utils.types import NOT_GIVEN
from websockets.protocol import State

from voice.context import build_context, build_system_prompt, latest_turn_size
from voice.flow import LANGUAGES, CallFlow
from voice.llm import GemmaLLMService
from voice.loudness import VoiceLevel
from voice.metrics import LatencyObserver, SmartTurnCompleteFrame, TurnCompleteTraceFrame
from voice.polish import VoicePolish
from voice.recorder import STTInputRecorder
from voice.sonex import SonexSTTService
from voice.speech import (
    SpokenText,
    clarity,
    emotion_transform,
    heard_words,
    pronunciation_transform,
    strip_emotions,
    unclear,
)
from voice.tts import PROVIDERS, make_tts

OPENING_WORDS, OPENINGS_KEPT = 3, 3  # the agent's last 3 replies' first 3 words, for the prompt
# Caller turns hardly heard in a row (voice/speech.py, clarity) before the agent stops asking and takes the
# step's way out (its fallback, else its escalation), or says plainly it can't hear the caller.
UNDERSTANDING_LIMIT = 3

# For speed: a small fraction of the model's available context. Older history goes first (what matters from
# it is already in state.collected), then business facts, then the latest turn is shortened. The rest of the
# system prompt is never trimmed, even if it's over the budget by itself (voice/context.py).
CONTEXT_BUDGET_CHARS = 32_000

# The founder's turn settings. VAD stop_secs trades speed for cutting callers off: Smart Turn doesn't know
# Telugu and called most pauses "done" in the simulations (README.md, "Turn-taking").
VAD_PARAMS = VADParams(confidence=0.75, start_secs=0.2, stop_secs=0.3, min_volume=0.7)
MAX_TURN_SILENCE_SECS = 1.0  # Smart Turn says the caller isn't done: the turn ends after this much silence
CONTINUATION_GRACE_SECS = VAD_PARAMS.start_secs + 0.05  # cover Silero's start threshold, plus queueing
SMART_TURN_PARAMS = SmartTurnParams(
    stop_secs=MAX_TURN_SILENCE_SECS - VAD_PARAMS.stop_secs,  # Smart Turn counts from the VAD's stop
    pre_speech_ms=300,
)


@dataclass
class CommitTranscriptFrame(TurnCompleteTraceFrame):
    """From the turn detector, upstream to the STT: the caller is done, finish their transcript now."""


class SmartTurnCommit(TurnAnalyzerUserTurnStopStrategy):
    """Pipecat's Smart Turn stop strategy, committing the transcript only once it decides the caller is done.

    When the VAD has heard the caller stop and Smart Turn (or the silence limit) says they're done, it sends
    a CommitTranscriptFrame and ends the turn on that commit's transcript. Text from an earlier commit in the
    same turn (the caller paused, then went on) doesn't end it. Built on the strategy's internals in Pipecat
    1.15 (uv.lock); tests/test_turns.py runs them.
    """

    _committed = False

    async def _maybe_report_user_turn_stopped(self):
        if self._turn_complete and self._vad_stopped and not self._committed:
            self._committed = True
            self._text, self._transcript_finalized = "", False  # wait for this commit's transcript
            await self.broadcast_frame(CommitTranscriptFrame)
            return
        await super()._maybe_report_user_turn_stopped()

    async def _discard_pending_end_of_turn(self):
        self._committed = False  # the caller went on (or a turn boundary): the next decision commits again
        await super()._discard_pending_end_of_turn()


@dataclass
class TurnDoneFrame(SystemFrame):
    """From the turn detector: it judged the caller done; the turn ends once their transcript is in."""


class SmartTurnDone(TurnAnalyzerUserTurnStopStrategy):
    """Sonex finals get a short continuation check; local Smart Turn is the bounded fallback.

    Sonex already endpointed a finalized utterance. Waiting for the local analyzer as a second endpoint adds a
    serial pause without improving that normal path. A resumed caller starts another turn and Pipecat's usual
    interruption path cancels any stale reply. Smart Turn still handles a missing final and emits completion
    instrumentation before it waits for a transcript.
    """

    def __init__(
        self,
        *,
        continuation_grace_secs: float = CONTINUATION_GRACE_SECS,
        continuation_hard_cap_secs: float = MAX_TURN_SILENCE_SECS,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        **kwargs,
    ):
        super().__init__(**kwargs)
        self._continuation_grace_secs = continuation_grace_secs
        self._continuation_hard_cap_secs = continuation_hard_cap_secs
        self._clock = clock
        self._sleep = sleep
        self._continuation_task: asyncio.Task | None = None
        self._continuation_started_at: float | None = None
        self._latest_continuation_audio_at: float | None = None
        self._pending_final = False
        self._provider_final_fragments: list[str] = []
        self._complete_announced = False
        self._announced = False
        self._released_by_final = False
        self._reported = False

    async def _maybe_report_user_turn_stopped(self):
        if self._pending_final:
            return
        if self._turn_complete and not self._released_by_final and not self._complete_announced:
            self._complete_announced = True
            await self.broadcast_frame(SmartTurnCompleteFrame)
        if self._turn_complete and not self._announced:
            self._announced = True
            await self.broadcast_frame(TurnDoneFrame)
        if self._released_by_final and not self._reported:
            self._reported = True
            if self._timeout_task:
                await self.task_manager.cancel_task(self._timeout_task)
                self._timeout_task = None
            await self.report_user_turn_stopped()
            return
        await super()._maybe_report_user_turn_stopped()

    async def _handle_transcription(self, frame: TranscriptionFrame):
        if not frame.finalized:
            await super()._handle_transcription(frame)
            return
        # A provider final is authoritative, but its network output can race ahead of the local VAD start
        # transition. Give incoming audio one bounded VAD-start window to prove the caller resumed. This
        # avoids splitting at provider final fragments without adding Smart Turn's 1.5 s fallback to the
        # normal path.
        if frame.text and (
            not self._provider_final_fragments or frame.text != self._provider_final_fragments[-1]
        ):
            self._provider_final_fragments.append(frame.text)
        self._text = " ".join(self._provider_final_fragments)
        self._transcript_finalized = True
        if self._vad_user_speaking:
            return
        if self._vad_stopped and self._turn_complete:
            self._released_by_final = True
            await self._maybe_report_user_turn_stopped()
            return
        await self._cancel_continuation_task()
        self._pending_final = True
        now = self._clock()
        if self._continuation_started_at is None:
            self._continuation_started_at = now
        self._latest_continuation_audio_at = now
        self._continuation_task = asyncio.create_task(
            self._release_final_after_grace(),
            name=f"{self}::release_final_after_grace",
        )

    async def _reset(self):
        await super()._reset()
        self._provider_final_fragments = []

    async def _arm_continuation_release(self):
        await self._cancel_continuation_task()
        self._continuation_task = asyncio.create_task(
            self._release_final_after_grace(),
            name=f"{self}::release_final_after_grace",
        )

    async def _handle_input_audio(self, frame: InputAudioRawFrame):
        await super()._handle_input_audio(frame)
        if self._pending_final and frame.audio and any(frame.audio):
            # Raw non-silent frames are evidence while the VAD is still within its start threshold. Rearm
            # from the newest evidence so audio near the original deadline gets its own start threshold.
            self._latest_continuation_audio_at = self._clock()
            await self._arm_continuation_release()

    async def _release_final_after_grace(self):
        try:
            started = (
                self._continuation_started_at if self._continuation_started_at is not None else self._clock()
            )
            latest = (
                self._latest_continuation_audio_at
                if self._latest_continuation_audio_at is not None
                else started
            )
            deadline = min(
                latest + self._continuation_grace_secs,
                started + self._continuation_hard_cap_secs,
            )
            await self._sleep(max(0.0, deadline - self._clock()))
        except asyncio.CancelledError:
            return
        self._continuation_task = None
        if not self._pending_final:
            return
        self._pending_final = False
        # If the VAD started, _discard_pending_end_of_turn already cancelled this task. If raw audio
        # looked active but never crossed the VAD threshold, release here: that fallback is bounded.
        self._turn_complete = True
        self._released_by_final = True
        await self._maybe_report_user_turn_stopped()

    async def _cancel_continuation_task(self):
        task, self._continuation_task = self._continuation_task, None
        if task and task is not asyncio.current_task() and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def cleanup(self):
        await self._cancel_continuation_task()
        await super().cleanup()

    async def _discard_pending_end_of_turn(self):
        await self._cancel_continuation_task()
        self._pending_final = False
        self._continuation_started_at = self._latest_continuation_audio_at = None
        # VAD start can discard a pending endpoint while this logical turn continues. Its finalized
        # provider fragments must survive until the actual report/reset boundary.
        self._complete_announced = self._announced = False
        self._released_by_final = self._reported = False
        await super()._discard_pending_end_of_turn()


@dataclass
class LanguageNotSwitchedFrame(SystemFrame):
    """From the STT, downstream: it couldn't switch to the call's new language."""

    error: str


class TurnCommitElevenLabsSTT(ElevenLabsRealtimeSTTService):
    """Scribe v2 Realtime with manual commits: it hears all the caller's audio and commits only on a
    CommitTranscriptFrame, not at every pause the VAD hears (Pipecat's manual mode).

    A new language needs a new connection. That's Pipecat's STT reconnect, not ElevenLabs' own (which drops
    the caller's audio meanwhile): it waits until the caller's turn is over, and holds the audio that comes
    during it, then replays it in order. A commit asked for meanwhile goes after that audio. A reconnect that
    fails is reported (LanguageNotSwitchedFrame)."""

    def __init__(self, **kwargs):
        super().__init__(commit_strategy=CommitStrategy.MANUAL, **kwargs)
        self._commit_after_reconnect = False

    def _open(self) -> bool:
        return bool(self._websocket and self._websocket.state is State.OPEN)

    async def _update_settings(self, delta):
        changed = await STTService._update_settings(self, delta)
        if changed or not self._open():  # not open: the same language again after a failed switch retries
            await self._request_reconnect()
        return changed

    async def _do_reconnect(self):
        await super()._do_reconnect()
        if self._open():
            await self.set_usable(True)  # Pipecat gives up on a service after failed reconnects
        else:
            await self.push_frame(LanguageNotSwitchedFrame("Speech recognition couldn't reconnect."))

    async def _reconnect(self):
        await super()._reconnect()  # replays the audio held during it
        if self._commit_after_reconnect:
            self._commit_after_reconnect = False
            await self._commit()

    async def _commit(self):
        if not self._open():
            return
        commit = {"message_type": "input_audio_chunk", "audio_base_64": "", "commit": True}
        try:
            await self._websocket.send(json.dumps({**commit, "sample_rate": self.sample_rate}))
        except Exception as e:  # the turn then ends on the aggregator's stop timeout
            logger.warning(f"{self}: the commit wasn't sent: {e}")

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        if isinstance(frame, VADUserStoppedSpeakingFrame):
            await WebsocketSTTService.process_frame(self, frame, direction)  # passed on, without the commit
            return
        await super().process_frame(frame, direction)
        if isinstance(frame, CommitTranscriptFrame):
            if self._reconnecting:  # after the audio held during the reconnect
                self._commit_after_reconnect = True
            else:
                await self._commit()


def soniox_hints(language: Language, others: list[Language]) -> list[Language]:
    return list(dict.fromkeys([language, *others, Language.EN]))


def make_stt(language: Language, others: list[Language] = ()) -> STTService:
    """For the call's language; `others` are the agent's other languages (Soniox listens for them too)."""
    # Whichever STT key is set wins: Sonex Labs (the founder's choice, 2026-11-15), ElevenLabs, Soniox.
    if os.getenv("SONEX_API_KEY"):
        return SonexSTTService(api_key=os.environ["SONEX_API_KEY"])  # it detects the language itself
    if os.getenv("ELEVENLABS_API_KEY"):
        # Pinned to one language (auto-detect mislabelled Telugu as Russian/English); set_language
        # (voice/flow.py) switches it.
        return TurnCommitElevenLabsSTT(
            api_key=os.environ["ELEVENLABS_API_KEY"],
            settings=ElevenLabsRealtimeSTTService.Settings(model="scribe_v2_realtime", language=language),
        )
    # Soniox's own endpoint detection ends turns, and it supplies the matching turn strategies itself.
    hints = soniox_hints(language, others)
    return SonioxSTTService(
        api_key=os.environ["SONIOX_API_KEY"],
        vad_force_turn_endpoint=False,
        settings=SonioxSTTService.Settings(language_hints=hints),
    )


def make_llm() -> LLMService:
    # Functions come from the call's flow, per step (voice/flow.py).
    # GemmaLLMService: Sarvam, plus function calls Gemma sometimes writes as text (voice/llm.py).
    return GemmaLLMService(
        api_key=os.environ["SARVAM_API_KEY"],
        settings=SarvamLLMService.Settings(model=os.getenv("SARVAM_LLM_MODEL", "gemma4")),
    )


def make_latency_observer() -> LatencyObserver:
    """Use the production VAD parameters for measurement, never Pipecat defaults."""
    return LatencyObserver(vad=SileroVADAnalyzer(params=VAD_PARAMS))


class LanguageSync(FrameProcessor):
    """In front of the STT or the TTS: after the call switches language (the console's choice or
    set_language), sends the service the update for it, `update(code)`, right before the next of the frames
    `at` that reaches it: any frame for the STT; for the TTS, the start of a reply or a line to say, so a
    reply already under way finishes in its language. A switch to the same language is sent again, which
    retries one that failed."""

    def __init__(
        self, call: CallFlow, update: Callable[[str], Frame], at: tuple[type[Frame], ...] = (Frame,)
    ):
        super().__init__()
        self._call = call
        self._update = update
        self._at = at
        self._applied = call.state.switches

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        switches = self._call.state.switches
        if self._applied != switches and isinstance(frame, self._at) and not isinstance(frame, StartFrame):
            self._applied = switches
            await self.push_frame(self._update(self._call.state.language))
        await self.push_frame(frame, direction)


class ContextBuilder(FrameProcessor):
    """Rebuilds the context before every LLM call: the system prompt for the call's current step, then
    history, trimmed to the budget (voice/context.py)."""

    def __init__(self, call: CallFlow, budget: int = CONTEXT_BUDGET_CHARS):
        super().__init__()
        self._call = call
        self._budget = budget
        self._judged = call.state.heard_turns  # the last caller turn judged for clarity
        self._judged_at = self._visit()  # the step visit the run of unclear turns is in

    def _visit(self) -> tuple[str | None, int]:
        state = self._call.state
        return state.node, state.visits[state.node]

    def _judge_turn(self):
        """Once per caller turn, at its first LLM run: how clearly it was heard (voice/speech.py), the run
        of turns hardly heard, and the note for the reply. A turn hardly heard ("repeat") adds to the run; a
        partly unclear one gets its note and leaves the run as it was, as does a turn with no confidence; a
        clear one ends it. Entering a step (another, or the same one again: a function moved the call on or
        took the way out) ends the note and the run: the step starts afresh."""
        state = self._call.state
        if self._visit() != self._judged_at:
            self._judged_at, state.clarity, state.unclear_turns = self._visit(), None, 0
        if self._judged == state.heard_turns:
            return
        self._judged = state.heard_turns
        state.clarity = clarity(state.heard)
        if state.clarity == "clear":
            state.unclear_turns, state.clarity = 0, None
        elif state.clarity == "repeat":
            state.unclear_turns += 1
        if state.clarity == "repeat" and state.unclear_turns >= UNDERSTANDING_LIMIT:
            state.clarity = "stuck"
            if state.unclear_turns == UNDERSTANDING_LIMIT:  # reported once, when the limit is reached
                self._call.emit("not_understood", turns=state.unclear_turns)
        elif state.clarity:
            self._call.emit("clarification", kind=state.clarity)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame) and self._call.state.ended:
            return  # the call's end is decided: no new reply (a caller's "bye" while the goodbye plays)
        if isinstance(frame, LLMContextFrame) and self._call.state.node:
            call, state = self._call, self._call.state
            self._judge_turn()
            history = [m for m in frame.context.messages if isinstance(m, dict)]
            system = build_system_prompt(
                call.spec,
                call.facts,
                call.node(),
                state.collected,
                state.language,
                chosen=bool(state.selected_language),
                openings=state.openings,
                # Cartesia emotion tags work in English only (docs.cartesia.ai, sonic-3 emotion page).
                emotions=PROVIDERS[call.spec.voice.provider].emotion is not None
                and state.language == "en-IN",
                heard=[(word, unclear(confidence)) for word, confidence in state.heard],
                clarity=state.clarity,
                unclear_turns=state.unclear_turns,
                handoff=call.handoff_status(),
                time_left=state.time_warning,
                transfer_failed=state.transfer_failed_note,
                tool_outcome=state.tool_outcome,
                tool_read=state.tool_read,
                tool_pending=state.tool_pending,
                limit=self._budget - latest_turn_size(history),
                actions=call.actions(),
                waiting=state.waiting,
                offers=call.offers(),
            )
            state.time_warning = None  # said in this reply (voice/ending.py)
            state.tool_outcome = False  # likewise (voice/flow.py, a tool step)
            state.transfer_failed_note = False  # likewise (voice/flow.py, resumed_node)
            frame.context.set_messages(build_context(system, history, self._budget))
            # The model can't answer in words before the step's tool has run (voice/flow.py, tool_pending).
            tool_pending = state.tool_pending and call.spec.usable_tool(state.tool_pending)
            frame.context.set_tool_choice("required" if tool_pending else NOT_GIVEN)
        await self.push_frame(frame, direction)


class CallReporter(FrameProcessor):
    """Reports the conversation as call events. After speech-to-text it reports what the caller said
    (final transcripts, or text typed in the test console); after the TTS, each sentence the agent says,
    as it goes to the voice. One event stream for both modes, independent of when the browser listens.
    After speech-to-text it also reports a language switch the STT couldn't make, and keeps each caller
    turn's words as heard, with the STT's confidence where it gives one (`heard`, counted by `heard_turns`),
    for the ContextBuilder's clarity check. A turn's words are kept from its first final transcript after
    the last turn ended (the user aggregator's UserStoppedSpeakingFrame, coming back up), so a transcript
    that ends the turn before that frame arrives is kept whole. After the TTS it keeps the first words of
    each reply in the call's state (`openings`), so the next one can start differently."""

    def __init__(self, call: CallFlow, reports: Literal["heard", "said"]):
        super().__init__()
        self._call = call
        self._reports = reports
        self._reply_started = False
        self._new_turn = True  # the next final transcript starts the caller's next turn

    def _keep_heard(self, frame: TranscriptionFrame):
        state = self._call.state
        if self._new_turn:
            self._new_turn = False
            state.heard, state.heard_turns = [], state.heard_turns + 1
        state.heard = [*state.heard, *(heard_words(frame) or [(w, None) for w in frame.text.split()])]

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LanguageNotSwitchedFrame):
            self._call.language_failed(frame.error)
            return  # reported once
        if self._reports == "heard" and isinstance(frame, TranscriptionFrame | RTVISendTextFrame):
            if frame.text.strip():
                self._call.emit("heard", text=frame.text.strip())
                if isinstance(frame, TranscriptionFrame):
                    self._keep_heard(frame)
        elif self._reports == "said" and type(frame) is AggregatedTextFrame and strip_emotions(frame.text):
            text = strip_emotions(frame.text)  # an emotion marker is for the voice only
            self._call.emit("said", text=text)  # once per sentence; TTSTextFrames follow it
            if self._reply_started:
                self._reply_started = False
                opening = " ".join(text.split()[:OPENING_WORDS])
                self._call.state.openings = [*self._call.state.openings, opening][-OPENINGS_KEPT:]
        elif isinstance(frame, LLMFullResponseStartFrame):
            self._reply_started = True
        elif isinstance(frame, UserStoppedSpeakingFrame):
            self._new_turn = True
        await self.push_frame(frame, direction)


@dataclass
class CallPipeline:
    pipeline: Pipeline
    llm: LLMService
    aggregators: LLMContextAggregatorPair  # Pipecat Flows needs these to manage the context
    context: LLMContext


def build_pipeline(
    call: CallFlow,
    transport,
    *,
    stt: FrameProcessor | None = None,
    llm: LLMService | None = None,
    tts: FrameProcessor | None = None,
    user_params: LLMUserAggregatorParams | None = None,
) -> CallPipeline:
    """Services and user params can be swapped: tests pass fakes. By default the STT and TTS start in the
    call's language (the agent's primary, or the one chosen for the call) with the spec's voice."""

    def others(code: str) -> list[Language]:
        return [LANGUAGES[lang] for lang in call.languages() if lang != code]

    language = LANGUAGES[call.state.language]
    stt = stt or make_stt(language, others(call.state.language))
    llm = llm or make_llm()
    if isinstance(llm, GemmaLLMService):
        llm.on_failure = call.llm_failed  # a failed or empty reply is said and recorded, never silence
        call.reply_spoke = lambda: llm.spoke  # end_call says a goodbye only if the reply didn't
    if tts is None:
        tts = make_tts(call.spec.voice, language)
    speech = call.spec.effective_speech
    if speech.pronunciations and isinstance(tts, TTSService):
        tts.add_text_transformer(pronunciation_transform(speech.pronunciations))
    if isinstance(tts, TTSService):  # the markers become the voice's tags, or go (last: pronunciations first)
        tts.add_text_transformer(emotion_transform(PROVIDERS[call.spec.voice.provider].emotion))
    output = transport.output()

    def stt_language(code: str) -> STTUpdateSettingsFrame:
        if isinstance(stt, SonioxSTTService):  # a new first hint, keeping the others
            hints = soniox_hints(LANGUAGES[code], others(code))
            return STTUpdateSettingsFrame(delta=SonioxSTTService.Settings(language_hints=hints))
        return STTUpdateSettingsFrame(delta=STTSettings(language=LANGUAGES[code]))

    if user_params is None and isinstance(stt, TurnCommitElevenLabsSTT):
        # Silero hears the caller; Smart Turn ends the turn and has Scribe commit. Turns start as Pipecat's
        # default: on the VAD or a transcript.
        user_params = LLMUserAggregatorParams(
            vad_analyzer=SileroVADAnalyzer(params=VAD_PARAMS),
            user_turn_strategies=UserTurnStrategies(
                stop=[SmartTurnCommit(turn_analyzer=LocalSmartTurnAnalyzerV3(params=SMART_TURN_PARAMS))]
            ),
        )

    elif user_params is None and isinstance(stt, SonexSTTService):
        # Sonex documents no endpointing settings, so the founder's Silero and Smart Turn settings decide
        # when the caller is done; Sonex's transcripts (one final per utterance) fill the turn.
        user_params = LLMUserAggregatorParams(
            vad_analyzer=SileroVADAnalyzer(params=VAD_PARAMS),
            user_turn_strategies=UserTurnStrategies(
                stop=[SmartTurnDone(turn_analyzer=LocalSmartTurnAnalyzerV3(params=SMART_TURN_PARAMS))]
            ),
        )

    context = LLMContext([])  # the context builder writes the system prompt; Flows sets the functions
    aggregators = LLMContextAggregatorPair(context, user_params=user_params)
    user_aggregator, assistant_aggregator = aggregators
    pipeline = Pipeline(
        [
            transport.input(),
            *([STTInputRecorder()] if os.getenv("RECORD_STT_AUDIO") == "1" else []),
            # Sonex has no language setting: it detects the language itself.
            *(
                [LanguageSync(call, stt_language)]
                if isinstance(stt, STTService) and not isinstance(stt, SonexSTTService)
                else []
            ),
            stt,
            CallReporter(call, "heard"),
            user_aggregator,
            ContextBuilder(call),
            llm,
            SpokenText(),
            LanguageSync(
                call,
                lambda code: TTSUpdateSettingsFrame(delta=TTSSettings(language=LANGUAGES[code])),
                at=(LLMFullResponseStartFrame, TTSSpeakFrame),
            ),
            tts,
            VoiceLevel(),
            *([VoicePolish()] if call.spec.voice.polish else []),
            CallReporter(call, "said"),
            output,
            assistant_aggregator,
        ]
    )
    return CallPipeline(pipeline, llm, aggregators, context)
