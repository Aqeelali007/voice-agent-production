"""Barge-in (new_features.md Part 1.3, items 1-5) for each way a call takes turns: Scribe's and Sonex's turn
setups (Silero and Smart Turn simulated, the real aggregator and strategies) and text mode. Caller speech
during the agent's reply stops it: the LLM stream is cancelled, queued and later audio of the old reply never
plays, and the context keeps only what was said."""

import pytest
from pipecat.frames.frames import (
    InputAudioRawFrame,
    InterruptionFrame,
    LLMMessagesAppendFrame,
    TTSAudioRawFrame,
)
from pipecat.tests.utils import SleepFrame, run_test

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeScribe, FakeSmartTurn, FakeTransport, FakeTTS, FakeVAD
from tests.test_sonex import FakeSonex
from voice import pipeline
from voice.flow import CallFlow
from voice.sonex import SonexSTTService
from voice.tts import TextOnlyTTS

REPLY = "Hello there. " + " ".join(f"word{i}" for i in range(30)) + ". Goodbye now."
FRAME = 0.02


def audio(*parts):
    frames = []
    for seconds, speech in parts:
        chunk = (b"\x10\x00" if speech else b"\x00\x00") * 320
        for _ in range(round(seconds / FRAME)):
            frames += [InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1), SleepFrame(FRAME)]
    return frames


def assert_barged_in(down, llm, context):
    """The old reply started playing, then the caller's speech cut it off for good."""
    played = [f for f in down if isinstance(f, TTSAudioRawFrame)]
    assert played, "the reply never started playing"
    old = played[0].context_id
    first_audio = down.index(played[0])
    barge_in = next(i for i, f in enumerate(down) if isinstance(f, InterruptionFrame) and i > first_audio)
    # No audio of the old reply after the barge-in: nothing queued or still being generated plays.
    assert not [f for f in down[barge_in:] if isinstance(f, TTSAudioRawFrame) and f.context_id == old]
    # The LLM stream was cancelled mid-reply, and the context keeps only what was said.
    assert 0 < llm.sent < len(llm.words)
    said = " ".join(str(m.get("content")) for m in context.messages if m.get("role") == "assistant")
    assert "Hello there" in said and "Goodbye" not in said


@pytest.fixture
def simulated_turns(monkeypatch):
    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", lambda params: FakeVAD(params=params))
    monkeypatch.setattr(pipeline, "LocalSmartTurnAnalyzerV3", lambda params: FakeSmartTurn(params=params))


def call_flow():
    flow = CallFlow(SPEC, [], FakeApi())
    flow.enter("intent")
    return flow


# The caller speaks 0.5 s and stops; the reply starts; 0.3 s into it the caller speaks again (and goes on).
CALLER = audio((0.5, True), (0.9, False), (0.5, True))


async def test_scribe_call_caller_speech_cuts_the_reply_off(monkeypatch, simulated_turns):
    monkeypatch.delenv("SONEX_API_KEY", raising=False)
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")

    async def connect(self, uri, **kwargs):
        return FakeScribe("hi")

    monkeypatch.setattr(pipeline.TurnCommitElevenLabsSTT, "_websocket_connect", connect)
    llm = FakeLLM(REPLY, delay=0.06)
    built = pipeline.build_pipeline(call_flow(), FakeTransport(), llm=llm, tts=FakeTTS())
    assert any(isinstance(p, pipeline.TurnCommitElevenLabsSTT) for p in built.pipeline.processors)
    down, _ = await run_test(built.pipeline, frames_to_send=[*CALLER, SleepFrame(0.3)])
    assert_barged_in(down, llm, built.context)


async def test_sonex_call_caller_speech_cuts_the_reply_off(monkeypatch, simulated_turns):
    monkeypatch.setenv("SONEX_API_KEY", "vsk_test")

    async def connect(self, uri, **kwargs):
        return FakeSonex((0.05, {"type": "ready"}), (0.6, {"type": "final", "text": "hi"}))

    monkeypatch.setattr(SonexSTTService, "_websocket_connect", connect)
    llm = FakeLLM(REPLY, delay=0.06)
    built = pipeline.build_pipeline(call_flow(), FakeTransport(), llm=llm, tts=FakeTTS())
    down, _ = await run_test(built.pipeline, frames_to_send=[*CALLER, SleepFrame(0.3)])
    assert_barged_in(down, llm, built.context)


async def test_text_call_a_new_message_cuts_the_reply_off():
    # Text mode's pipeline as voice/bot.py builds it. RTVI itself isn't run: its handling of a typed message
    # with run_immediately (interrupt the bot, then append the message and run the LLM) is stood in for by an
    # InterruptionFrame, so this proves what an interruption does to the reply, not RTVI's part.
    llm = FakeLLM(REPLY, delay=0.06)
    built = pipeline.build_pipeline(
        call_flow(), FakeTransport(), stt=FakeTransport().input(), llm=llm, tts=TextOnlyTTS()
    )

    def typed(text):
        return LLMMessagesAppendFrame(messages=[{"role": "user", "content": text}], run_llm=True)

    down, _ = await run_test(
        built.pipeline,
        frames_to_send=[typed("hi"), SleepFrame(0.3), InterruptionFrame(), SleepFrame(0.5)],
    )
    assert_barged_in(down, llm, built.context)
