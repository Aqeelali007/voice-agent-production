from pipecat.frames.frames import (
    InterruptionFrame,
    ProposedUserStartedSpeakingFrame,
    ProposedUserStoppedSpeakingFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
)
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.utils.time import time_now_iso8601

from tests.fakes import CONFIG, FakeLLM, FakeSTT, FakeTransport, FakeTTS
from voice.pipeline import build_pipeline

REPLY = "Hello there. " + " ".join(f"word{i}" for i in range(20)) + ". Goodbye now."


def build(llm):
    # External turn strategies: the test's Proposed*SpeakingFrames play the role of the STT's turn detection.
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    return build_pipeline(CONFIG, FakeTransport(), stt=FakeSTT(), llm=llm, tts=FakeTTS(), user_params=params)


def user_says(text):
    return [
        ProposedUserStartedSpeakingFrame(),
        TranscriptionFrame(text, "caller", time_now_iso8601()),
        ProposedUserStoppedSpeakingFrame(),
    ]


async def test_llm_sees_context_from_the_context_builder():
    llm = FakeLLM("Sure.", delay=0)
    pipeline, _ = build(llm)
    await run_test(pipeline, frames_to_send=[*user_says("table for two"), SleepFrame(0.3)])
    system, *history = llm.contexts[0]
    assert system["role"] == "system" and CONFIG.system_prompt in system["content"]
    assert history[-1]["role"] == "user" and "table for two" in history[-1]["content"]


async def test_barge_in_cancels_llm_and_tts_and_drops_the_stale_reply():
    llm = FakeLLM(REPLY, delay=0.03)
    pipeline, context = build(llm)
    frames = [*user_says("hi"), SleepFrame(0.25), ProposedUserStartedSpeakingFrame(), SleepFrame(1.0)]
    down, _ = await run_test(pipeline, frames_to_send=frames)

    # The LLM stream was cut off mid-reply.
    assert 0 < llm.sent < len(llm.words)

    # Audio from the first sentence played; nothing from the old reply comes after the barge-in.
    barge_in = max(i for i, f in enumerate(down) if isinstance(f, InterruptionFrame))
    before = [f for f in down[:barge_in] if isinstance(f, TTSAudioRawFrame)]
    after = [f for f in down[barge_in:] if isinstance(f, TTSAudioRawFrame)]
    assert before and not after

    # The context keeps only what was spoken, not the full reply.
    assistant = " ".join(m["content"] for m in context.messages if m.get("role") == "assistant")
    assert "Hello there" in assistant and "Goodbye" not in assistant
