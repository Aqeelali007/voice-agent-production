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

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeSTT, FakeTransport, FakeTTS
from voice.flow import CallFlow
from voice.pipeline import build_pipeline

REPLY = "Hello there. " + " ".join(f"word{i}" for i in range(20)) + ". Goodbye now."


def build(llm, node="intent"):
    # External turn strategies: the test's Proposed*SpeakingFrames play the role of the STT's turn detection.
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    call = CallFlow(SPEC, [{"kind": "price", "subject": "19 kg cylinder", "value": "Rs 1850"}], FakeApi())
    call.enter(node)
    built = build_pipeline(call, FakeTransport(), stt=FakeSTT(), llm=llm, tts=FakeTTS(), user_params=params)
    return built, call


def user_says(text):
    return [
        ProposedUserStartedSpeakingFrame(),
        TranscriptionFrame(text, "caller", time_now_iso8601()),
        ProposedUserStoppedSpeakingFrame(),
    ]


async def test_llm_sees_the_context_builders_prompt_for_the_current_step():
    llm = FakeLLM("Sure.", delay=0)
    built, call = build(llm, node="identify")
    await run_test(built.pipeline, frames_to_send=[*user_says("my delivery is late"), SleepFrame(0.3)])
    system, *history = llm.contexts[0]
    assert system["role"] == "system"
    assert SPEC.agent.purpose in system["content"]
    assert "19 kg cylinder: Rs 1850" in system["content"]
    assert "You're at the step “Identify the customer”." in system["content"]
    assert "save_details" in system["content"]
    assert history[-1]["role"] == "user" and "my delivery is late" in history[-1]["content"]


async def test_barge_in_cancels_llm_and_tts_and_drops_the_stale_reply():
    llm = FakeLLM(REPLY, delay=0.03)
    built, _ = build(llm)
    frames = [*user_says("hi"), SleepFrame(0.25), ProposedUserStartedSpeakingFrame(), SleepFrame(1.0)]
    down, _ = await run_test(built.pipeline, frames_to_send=frames)

    # The LLM stream was cut off mid-reply.
    assert 0 < llm.sent < len(llm.words)

    # Audio from the first sentence played; nothing from the old reply comes after the barge-in.
    barge_in = max(i for i, f in enumerate(down) if isinstance(f, InterruptionFrame))
    before = [f for f in down[:barge_in] if isinstance(f, TTSAudioRawFrame)]
    after = [f for f in down[barge_in:] if isinstance(f, TTSAudioRawFrame)]
    assert before and not after

    # The context keeps only what was spoken, not the full reply.
    assistant = " ".join(m["content"] for m in built.context.messages if m.get("role") == "assistant")
    assert "Hello there" in assistant and "Goodbye" not in assistant


async def test_the_conversation_is_reported_as_heard_and_said_events():
    llm = FakeLLM("Sure. Your phone number please?", delay=0)
    built, call = build(llm, node="identify")
    call.events.clear()
    await run_test(built.pipeline, frames_to_send=[*user_says("my delivery is late"), SleepFrame(0.5)])
    talk = [(e["type"], e["text"]) for e in call.events if e["type"] in ("heard", "said")]
    assert talk == [
        ("heard", "my delivery is late"),
        ("said", "Sure."),
        ("said", "Your phone number please?"),
    ]


async def test_the_model_must_call_the_tool_before_speaking_in_a_tool_step():
    llm = FakeLLM("Booked.", delay=0)
    built, call = build(llm, node="fetch_status")
    context = []
    original = llm._process_context

    async def spy(ctx):
        context.append(ctx.tool_choice)
        await original(ctx)

    llm._process_context = spy
    await run_test(built.pipeline, frames_to_send=[*user_says("ok"), SleepFrame(0.3)])
    assert context[0] == "required" and "NOT been done" in llm.contexts[0][0]["content"]


async def test_a_failed_model_call_is_spoken_and_recorded_in_a_voice_call():
    from voice.llm import GemmaLLMService
    from voice.prompts import LLM_FALLBACK

    class Failing(GemmaLLMService):
        async def get_chat_completions(self, context):
            raise RuntimeError("Sarvam is down")

    built, call = build(Failing(api_key="test"))  # the voice pipeline: STT, TTS and all, as in a phone call
    await run_test(built.pipeline, frames_to_send=[*user_says("my delivery is late"), SleepFrame(0.5)])
    assert any(e["type"] == "llm_error" for e in call.events)
    said = [e["text"] for e in call.events if e["type"] == "said"]
    assert " ".join(said) == LLM_FALLBACK[False]["te-IN"]  # the spec's language; no person to offer here
