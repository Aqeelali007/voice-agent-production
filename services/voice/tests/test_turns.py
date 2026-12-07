"""Turn-taking with Scribe (voice/pipeline.py): the real aggregator, stop strategy and STT in a real pipeline,
fed audio in real time; Silero, Smart Turn and Scribe's socket are simulated (tests/fakes.py)."""

import pytest
from pipecat.frames.frames import InputAudioRawFrame
from pipecat.tests.utils import SleepFrame, run_test

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeScribe, FakeSmartTurn, FakeTransport, FakeTTS, FakeVAD
from voice import pipeline
from voice.flow import CallFlow

FRAME = 0.02  # seconds of audio per frame, as WebRTC delivers it


def near(seconds):
    """Within 3 frames: Pipecat's VAD counts in 32 ms windows, the audio comes in 20 ms frames."""
    return pytest.approx(seconds, abs=3 * FRAME)


def audio(*parts):
    """(seconds, speech?) parts as 20 ms frames, each followed by 20 ms of real time."""
    frames = []
    for seconds, speech in parts:
        chunk = (b"\x10\x00" if speech else b"\x00\x00") * 320
        for _ in range(round(seconds / FRAME)):
            frames += [InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1), SleepFrame(FRAME)]
    return frames


async def call(monkeypatch, frames, verdicts, scribe):
    """Runs the frames through a Scribe call's pipeline; the LLM it returns records each turn's context."""
    monkeypatch.delenv("SONEX_API_KEY", raising=False)  # Sonex would come first
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")
    built_with = {}

    def vad(params):
        built_with["vad"] = params
        return FakeVAD(params=params)

    def smart_turn(params):
        built_with["smart_turn"] = params
        return FakeSmartTurn(*verdicts, params=params)

    async def connect(self, uri, **kwargs):
        return scribe

    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", vad)
    monkeypatch.setattr(pipeline, "LocalSmartTurnAnalyzerV3", smart_turn)
    monkeypatch.setattr(pipeline.TurnCommitElevenLabsSTT, "_websocket_connect", connect)
    flow = CallFlow(SPEC, [], FakeApi())
    flow.enter("intent")
    llm = FakeLLM("Okay.", delay=0)
    built = pipeline.build_pipeline(flow, FakeTransport(), llm=llm, tts=FakeTTS())
    await run_test(built.pipeline, frames_to_send=[*frames, SleepFrame(0.5)])
    assert built_with == {"vad": pipeline.VAD_PARAMS, "smart_turn": pipeline.SMART_TURN_PARAMS}
    return llm


def commits(scribe):
    """For each commit, the seconds of audio Scribe had received before it."""
    heard = lambda i: sum(not m["commit"] for m in scribe.sent[:i]) * FRAME  # noqa: E731
    return [round(heard(i), 2) for i, m in enumerate(scribe.sent) if m["commit"]]


async def test_scribe_hears_every_frame_and_commits_once_when_smart_turn_says_the_caller_is_done(monkeypatch):
    scribe = FakeScribe("I want to book a table for four.")
    frames = audio((0.5, True), (0.4, False), (0.5, True), (0.6, False))
    # At the first pause Smart Turn says the caller isn't done; at the second, that they are.
    llm = await call(monkeypatch, frames, [False, True], scribe)

    assert sum(not m["commit"] for m in scribe.sent) == 100  # 2 s of audio, silence included
    # One commit: the VAD's 0.25 s after the last word, not at the pause.
    assert commits(scribe) == [near(1.4 + 0.26)]
    assert len(llm.contexts) == 1
    assert llm.contexts[0][-1] == {"role": "user", "content": "I want to book a table for four."}


async def test_a_caller_who_goes_on_after_a_commit_is_answered_once_with_all_they_said(monkeypatch):
    # Smart Turn calls the first pause the end; with the new VAD (stop_secs=0.25), 0.3s silence ends the turn.
    # The caller speaks again after the commit, so there are 2 separate turns and 2 LLM calls.
    scribe = FakeScribe("I want to book", "a table for four.", delay=0.4)
    pause = pipeline.VAD_PARAMS.stop_secs + 0.1  # long enough for the VAD to hear the stop
    frames = audio((0.5, True), (pause, False), (0.5, True), (0.8, False))
    llm = await call(monkeypatch, frames, [True, True], scribe)

    assert len(commits(scribe)) == 2
    assert len(llm.contexts) == 2  # two separate turns with the new VAD settings
    assert llm.contexts[0][-1] == {"role": "user", "content": "I want to book"}
    assert llm.contexts[1][-1] == {"role": "user", "content": "a table for four."}


async def test_the_silence_limit_ends_a_turn_smart_turn_calls_unfinished(monkeypatch):
    scribe = FakeScribe("I want to book")
    llm = await call(monkeypatch, audio((0.5, True), (1.8, False)), [False], scribe)

    # Committed once the silence reaches the limit, after the 0.5 s of speech.
    assert commits(scribe) == [near(0.5 + pipeline.MAX_TURN_SILENCE_SECS + 0.02)]
    assert llm.contexts[0][-1] == {"role": "user", "content": "I want to book"}
