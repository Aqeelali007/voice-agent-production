"""Fake vendors for pipeline tests: they subclass the real Pipecat service bases, so interruption
handling under test is Pipecat's own, only the network calls are replaced."""

import asyncio
import json
from pathlib import Path

from pipecat.audio.turn.smart_turn.base_smart_turn import BaseSmartTurn
from pipecat.audio.vad.vad_analyzer import VADAnalyzer
from pipecat.frames.frames import LLMTextFrame, TTSAudioRawFrame
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.services.tts_service import TTSService
from websockets.protocol import State

from voice.flow import CallFlow
from voice.handoff import TransferResult
from voice.spec import Handoff, parse_spec

FIXTURE = Path(__file__).parents[3] / "packages/agent-config/fixtures/spec/valid/gas-support-telugu.json"
_FIXTURE = parse_spec(json.loads(FIXTURE.read_text("utf-8")))
# The runtime only offers tools that are connected: one integration each (tests may reconnect them).
SPEC = _FIXTURE.model_copy(
    update={
        "tools": [
            t.model_copy(update={"integration_id": f"22222222-2222-4222-8222-{i:012d}"})
            for i, t in enumerate(_FIXTURE.tools)
        ]
    }
)


def unconnected(spec=SPEC):
    """The spec with no tool connected to an integration: none can run, so none is offered (no jump steps)."""
    tools = [t.model_copy(update={"integration_id": None}) for t in spec.tools]
    return spec.model_copy(update={"tools": tools})


HANDOFF = {
    "enabled": True,
    "team": "the duty manager",
    "destination": "+91 40 1234 5678",
    "hours": [],  # any time
    "timezone": "Asia/Kolkata",
    "max_wait_secs": 30,
    "fallback": "callback",
    "callback_allowed": True,
}


def with_handoff(spec=SPEC, **changes):
    """The spec with human handoff set up as HANDOFF, with `changes`."""
    return spec.model_copy(update={"handoff": Handoff.model_validate({**HANDOFF, **changes})})


class FakeTransfer:
    """The transfer seam, simulated: answers every transfer with `result` (or raises it), after `delay`."""

    def __init__(self, result=None, delay=0.0):
        self.result = result or TransferResult(True)
        self.delay = delay
        self.calls = []

    async def transfer(self, destination, summary, transcript):
        self.calls.append((destination, summary, transcript))
        await asyncio.sleep(self.delay)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


class FakeApi:
    """The dashboard's runtime API, simulated: tool outcomes are queued per tool, calls are recorded."""

    def __init__(self, outcomes=None, passages=None):
        self.outcomes = {k: list(v) for k, v in (outcomes or {}).items()}
        self.passages = passages or []
        self.calls = []
        self.confirmations = []

    async def run_tool(self, tool_id, tool_input, attempt_key=None, confirmation=None):
        self.calls.append((tool_id, tool_input, attempt_key))
        self.confirmations.append(confirmation)
        queued = self.outcomes.get(tool_id)
        return queued.pop(0) if queued else {"ok": True, "status": 200, "result": '{"done": true}'}

    async def search(self, query):
        self.calls.append(("search", query))
        return {"passages": self.passages}


class FakeLLM(SarvamLLMService):
    """Streams a fixed reply one word at a time, slowly enough to be interrupted."""

    def __init__(self, reply: str, delay: float = 0.05):
        super().__init__(api_key="test")
        self.words = reply.split()
        self.delay = delay
        self.sent = 0
        self.contexts = []

    async def _process_context(self, context):
        self.contexts.append([dict(m) for m in context.messages])
        for word in self.words:
            await asyncio.sleep(self.delay)
            await self.push_frame(LLMTextFrame(word + " "))
            self.sent += 1


class FakeTTS(TTSService):
    """One short audio chunk per sentence, tagged with its TTS context id."""

    def __init__(self):
        super().__init__(sample_rate=16000)

    async def run_tts(self, text, context_id):
        yield TTSAudioRawFrame(audio=b"\0" * 320, sample_rate=16000, num_channels=1, context_id=context_id)


class FakeTransport:
    def input(self):
        return IdentityFilter()

    def output(self):
        return IdentityFilter()


def FakeSTT():  # noqa: N802 - reads like the other fakes
    return IdentityFilter()


class FakeVAD(VADAnalyzer):
    """Silero's place, without the model: any audio that isn't digital silence is speech. When the VAD says
    the caller started or stopped (start_secs, stop_secs) is still Pipecat's own counting."""

    def num_frames_required(self):
        return 512  # as Silero at 16 kHz

    def voice_confidence(self, buffer):
        return 1.0 if any(buffer) else 0.0

    def _get_smoothed_volume(self, audio):
        return 1.0


class FakeSmartTurn(BaseSmartTurn):
    """Smart Turn's place: a scripted verdict (True: the caller is done) each time the VAD hears them stop."""

    def __init__(self, *verdicts, **kwargs):
        super().__init__(**kwargs)
        self.verdicts = list(verdicts)

    def _predict_endpoint(self, audio_array):
        done = self.verdicts.pop(0) if self.verdicts else True
        return {"prediction": int(done), "probability": float(done)}


class FakeScribe:
    """Scribe v2 Realtime's socket, in memory: records what the STT sends, and answers each commit with the
    next transcript after `delay` seconds, as Scribe does."""

    state = State.OPEN

    def __init__(self, *transcripts, delay=0.0):
        self.transcripts = list(transcripts)
        self.delay = delay
        self.sent = []
        self._replies = asyncio.Queue()

    async def send(self, message):
        message = json.loads(message)
        self.sent.append(message)
        if message["commit"]:
            text = self.transcripts.pop(0) if self.transcripts else ""
            reply = {"message_type": "committed_transcript", "text": text}
            asyncio.get_running_loop().call_later(self.delay, self._replies.put_nowait, json.dumps(reply))

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self._replies.get()

    async def ping(self):  # Pipecat checks a reconnected socket with it
        pass

    async def close(self):
        self.state = State.CLOSED


# --- utilities for speech, turn and ending tests ---


class ChunkLLM(SarvamLLMService):
    """Streams each reply as the given chunks, the way Sarvam's stream may split it."""

    def __init__(self, *replies):
        super().__init__(api_key="test")
        self.replies = list(replies)
        self.contexts = []

    async def _process_context(self, context):
        self.contexts.append([dict(m) for m in context.messages])
        for chunk in self.replies.pop(0) if self.replies else ["Okay."]:
            await self.push_frame(LLMTextFrame(chunk))


class RecordingTTS(TTSService):
    """Records the text sent to the voice and the settings updates it gets."""

    def __init__(self):
        super().__init__()
        self.spoken = []
        self.updates = []

    async def run_tts(self, text, context_id):
        self.spoken.append(text.strip())
        # Fake: just return an empty audio frame
        from pipecat.frames.frames import TTSAudioRawFrame

        yield TTSAudioRawFrame(audio=b"", sample_rate=8000, num_channels=1)

    async def process_frame(self, frame, direction):
        from pipecat.frames.frames import TTSUpdateSettingsFrame

        if isinstance(frame, TTSUpdateSettingsFrame):
            self.updates.append(frame.delta)
        await super().process_frame(frame, direction)


def build(spec=SPEC, llm=None, tts=None, **kwargs):
    """Build a pipeline with the given LLM and TTS (or defaults)."""
    from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
    from pipecat.processors.filters.identity_filter import IdentityFilter
    from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies

    from voice import pipeline

    call = CallFlow(spec, [], FakeApi())
    call.enter("intent")
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    tts = tts or RecordingTTS()
    built = pipeline.build_pipeline(
        call, FakeTransport(), stt=IdentityFilter(), llm=llm, tts=tts, user_params=params, **kwargs
    )
    return built, call, tts


def said(call):
    """Get all 'said' event texts from the call."""
    return [e["text"] for e in call.events if e["type"] == "said"]
