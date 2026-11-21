"""Sonex Labs speech-to-text (voice/sonex.py) against a simulated Sonex stream: no network, no API key."""

import asyncio
import json

from pipecat.frames.frames import (
    InputAudioRawFrame,
    InterimTranscriptionFrame,
    TranscriptionFrame,
    VADUserStartedSpeakingFrame,
)
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.transcriptions.language import Language
from pipecat.turns.user_stop import TurnAnalyzerUserTurnStopStrategy
from websockets.protocol import State

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeSmartTurn, FakeTransport, FakeTTS, FakeVAD
from voice import pipeline
from voice.flow import CallFlow
from voice.sonex import SonexSTTService


class FakeSonex:
    """One Sonex stream: records what it's sent; replays (delay, message) pairs, None closing the stream."""

    def __init__(self, *script):
        self.state = State.OPEN
        self.sent = []
        self._replies = asyncio.Queue()
        loop = asyncio.get_running_loop()
        for delay, message in script:
            loop.call_later(delay, self._replies.put_nowait, message)

    async def send(self, data):
        self.sent.append(data)

    def __aiter__(self):
        return self

    async def __anext__(self):
        message = await self._replies.get()
        if message is None:
            self.state = State.CLOSED
            raise StopAsyncIteration
        return json.dumps(message)

    async def close(self):
        self.state = State.CLOSED


def audio(byte: int):
    return InputAudioRawFrame(audio=bytes([byte]) * 3200, sample_rate=16000, num_channels=1)


class FakeClock:
    def __init__(self):
        self.now = 0.0
        self.sleepers = []

    def time(self):
        return self.now

    async def sleep(self, delay):
        if delay <= 0:
            return
        future = asyncio.get_running_loop().create_future()
        self.sleepers.append((self.now + delay, future))
        await future

    async def advance(self, seconds):
        self.now += seconds
        for deadline, future in self.sleepers:
            if deadline <= self.now and not future.done():
                future.set_result(None)
        await asyncio.sleep(0)
        await asyncio.sleep(0)


async def test_audio_waits_for_ready_transcripts_come_through_and_a_closed_stream_reopens(monkeypatch):
    streams, opened = [], []

    async def connect(self, uri, **kwargs):
        opened.append((uri, kwargs["additional_headers"]))
        stream = (
            FakeSonex(
                (0.1, {"type": "ready"}),
                (0.3, {"type": "partial", "text": "Where is"}),
                (0.35, {"type": "final", "text": "Where is my cylinder?"}),
                (0.4, None),  # Sonex closes it, as after 30 s without speech
            )
            if not streams
            else FakeSonex((0.05, {"type": "ready"}))
        )
        streams.append(stream)
        return stream

    monkeypatch.setattr(SonexSTTService, "_websocket_connect", connect)
    stt = SonexSTTService(api_key="vsk_test")
    down, _ = await run_test(
        stt,
        frames_to_send=[
            audio(1),  # before "ready": held
            SleepFrame(0.2),
            audio(2),
            SleepFrame(0.3),  # the first stream closes; the next opens straight away
            audio(3),  # while it opens: held again
            SleepFrame(0.2),
            audio(4),
        ],
    )

    assert (
        opened == [("wss://api.sonexlabs.com/v1/transcribe/stream", {"Authorization": "Bearer vsk_test"})] * 2
    )
    assert streams[0].sent == [bytes([1]) * 3200, bytes([2]) * 3200]
    assert streams[1].sent == [bytes([3]) * 3200, bytes([4]) * 3200]
    texts = [
        (type(f).__name__, f.text)
        for f in down
        if isinstance(f, TranscriptionFrame | InterimTranscriptionFrame)
    ]
    assert texts == [
        ("InterimTranscriptionFrame", "Where is"),
        ("TranscriptionFrame", "Where is my cylinder?"),
    ]
    assert next(f for f in down if isinstance(f, TranscriptionFrame)).finalized
    assert streams[1].state is State.CLOSED  # closed at the end of the call: billing stops


def test_sonex_comes_first_and_the_founders_vad_and_smart_turn_decide_the_turn(monkeypatch):
    monkeypatch.setenv("SONEX_API_KEY", "vsk_test")
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")
    monkeypatch.setenv("SONIOX_API_KEY", "test")
    assert type(pipeline.make_stt(Language.TE_IN)) is SonexSTTService

    built_with = {}
    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", lambda params: built_with.setdefault("vad", params))
    monkeypatch.setattr(
        pipeline, "LocalSmartTurnAnalyzerV3", lambda params: built_with.setdefault("smart_turn", params)
    )
    built = pipeline.build_pipeline(
        CallFlow(SPEC, [], FakeApi()), FakeTransport(), llm=FakeLLM("Okay.", delay=0), tts=FakeTTS()
    )
    params = built.aggregators.user()._params
    assert built_with == {"vad": pipeline.VAD_PARAMS, "smart_turn": pipeline.SMART_TURN_PARAMS}
    assert [type(s) for s in params.user_turn_strategies.stop] == [pipeline.SmartTurnDone]
    assert isinstance(params.user_turn_strategies.stop[0], TurnAnalyzerUserTurnStopStrategy)


async def test_a_final_sonex_transcript_releases_the_turn_without_waiting_for_smart_turn():
    stopped = []
    strategy = pipeline.SmartTurnDone(
        turn_analyzer=FakeSmartTurn(),
        continuation_grace_secs=0.01,
    )
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))

    await strategy.process_frame(
        TranscriptionFrame(
            text="I have finished.",
            user_id="caller",
            timestamp="",
            finalized=True,
        )
    )
    await asyncio.sleep(0.02)

    assert len(stopped) == 1
    assert pipeline.CONTINUATION_GRACE_SECS < pipeline.MAX_TURN_SILENCE_SECS / 2


async def test_a_final_does_not_split_continuation_audio_that_precedes_the_vad_start():
    stopped = []
    strategy = pipeline.SmartTurnDone(
        turn_analyzer=FakeSmartTurn(),
        continuation_grace_secs=0.03,
    )
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))

    await strategy.process_frame(
        TranscriptionFrame(
            text="I have finished.",
            user_id="caller",
            timestamp="",
            finalized=True,
        )
    )
    assert len(stopped) == 0

    # Sonex finalizes the first pause, then the caller immediately resumes. The VAD has not
    # crossed its start threshold yet, so frame-level non-silent audio is the only evidence.
    await strategy.process_frame(audio(1))
    await strategy.process_frame(VADUserStartedSpeakingFrame(start_secs=0.25))
    await asyncio.sleep(0.05)
    assert len(stopped) == 0


async def test_late_continuation_audio_rearms_grace_until_its_vad_start_threshold():
    clock = FakeClock()
    stopped = []
    strategy = pipeline.SmartTurnDone(
        turn_analyzer=FakeSmartTurn(),
        continuation_grace_secs=0.3,
        continuation_hard_cap_secs=1.5,
        clock=clock.time,
        sleep=clock.sleep,
    )
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))

    await strategy.process_frame(
        TranscriptionFrame(text="I may be finished", user_id="caller", timestamp="", finalized=True)
    )
    await asyncio.sleep(0)

    # The final arrived 280 ms ago, but VAD still needs its 250 ms start threshold to confirm speech.
    await clock.advance(0.28)
    await strategy.process_frame(audio(1))
    await clock.advance(0.04)
    assert stopped == []

    await clock.advance(0.23)
    await strategy.process_frame(VADUserStartedSpeakingFrame(start_secs=0.25))
    await clock.advance(0.5)

    assert stopped == []


async def test_continuation_audio_cannot_rearm_past_the_absolute_cap():
    clock = FakeClock()
    stopped = []
    strategy = pipeline.SmartTurnDone(
        turn_analyzer=FakeSmartTurn(),
        continuation_grace_secs=0.3,
        continuation_hard_cap_secs=0.7,
        clock=clock.time,
        sleep=clock.sleep,
    )
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))
    final = TranscriptionFrame(text="finished", user_id="caller", timestamp="", finalized=True)

    await strategy.process_frame(final)
    await asyncio.sleep(0)
    await clock.advance(0.25)
    await strategy.process_frame(audio(1))
    await asyncio.sleep(0)
    await clock.advance(0.25)
    await strategy.process_frame(audio(2))
    await asyncio.sleep(0)
    await clock.advance(0.2)

    assert len(stopped) == 1


async def test_final_releases_immediately_after_vad_stop_and_smart_turn_complete():
    stopped = []
    strategy = pipeline.SmartTurnDone(turn_analyzer=FakeSmartTurn())
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))
    strategy._vad_stopped = True
    strategy._turn_complete = True

    await strategy.process_frame(
        TranscriptionFrame(text="finished", user_id="caller", timestamp="", finalized=True)
    )

    assert len(stopped) == 1


async def test_provider_finals_are_preserved_as_one_logical_turn_when_the_caller_resumes():
    stopped = []
    strategy = pipeline.SmartTurnDone(
        turn_analyzer=FakeSmartTurn(),
        continuation_grace_secs=10,
    )
    strategy.add_event_handler("on_user_turn_stopped", lambda _, params: stopped.append(params))

    await strategy.process_frame(
        TranscriptionFrame(text="I need a cylinder", user_id="caller", timestamp="", finalized=True)
    )
    await strategy.process_frame(VADUserStartedSpeakingFrame(start_secs=0.25))
    await strategy.process_frame(
        TranscriptionFrame(text="for tomorrow.", user_id="caller", timestamp="", finalized=True)
    )

    assert strategy._text == "I need a cylinder for tomorrow."
    await strategy._maybe_report_user_turn_stopped()
    assert stopped == []

    strategy._vad_user_speaking = False
    strategy._vad_stopped = True
    strategy._turn_complete = True
    strategy._released_by_final = True
    await strategy._maybe_report_user_turn_stopped()

    assert len(stopped) == 1
    assert strategy._text == "I need a cylinder for tomorrow."


def test_measurement_vad_uses_the_production_parameters(monkeypatch):
    built = []
    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", lambda params: built.append(params) or FakeVAD())
    pipeline.make_latency_observer()
    assert built == [pipeline.VAD_PARAMS]
