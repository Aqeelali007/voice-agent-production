"""Emotion markers ({happy}): written by the model, kept until the TTS, turned into the voice's own tag or
removed there, and never in what's reported. Must do section: the last, closest to generation."""

import pytest
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeSTT, FakeTransport, FakeTTS
from tests.test_pipeline import user_says
from voice import tts
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.pipeline import build_pipeline
from voice.prompts import EMOTIONS, MUST_DO_EMOTION
from voice.speech import _spoken, emotion_transform, strip_emotions
from voice.tts import PROVIDERS, cartesia_emotion


def test_emotions_are_off_for_every_voice_and_every_name_has_a_cartesia_tag():
    assert all(provider.emotion is None for provider in PROVIDERS.values())
    assert {cartesia_emotion(e) for e in EMOTIONS} == {f'<emotion value="{e}"/>' for e in EMOTIONS}


async def test_the_transform_makes_a_tag_or_removes_the_marker():
    text = "{happy} Sure, done. {calm} Okay."
    tag = emotion_transform(cartesia_emotion)
    assert await tag(text, "sentence") == '<emotion value="happy"/> Sure, done. <emotion value="calm"/> Okay.'
    assert (await emotion_transform(None)(text, "sentence")).split() == ["Sure,", "done.", "Okay."]


@pytest.mark.parametrize("chunks", [["{happy} Hi."], ["{ha", "ppy} Hi."], ["{", "happy", "} Hi."]])
def test_a_marker_split_across_chunks_arrives_whole(chunks):
    held, said = "", ""
    for chunk in chunks:
        out, held = _spoken(held + chunk, final=False)
        said += out
    assert said + _spoken(held, final=True)[0] == "{happy} Hi."


def test_other_braces_and_unknown_markers_are_dropped():
    assert _spoken("{wow} Hi {there}.", final=True)[0] == " Hi ."  # a word in braces is a misspelt marker
    assert _spoken("Price {is 5}.", final=True)[0] == "Price is 5."  # other braces: only they go
    assert strip_emotions("{happy} Hi. {calm}") == "Hi."


def prompt(provider_has_emotion, language="en-IN"):
    return build_system_prompt(SPEC, [], SPEC.node("intent"), {}, language, emotions=provider_has_emotion)


@pytest.mark.parametrize("language", ["te-IN", "hi-IN", "en-IN"])
def test_must_do_closes_the_prompt_and_asks_for_emotions_only_when_the_voice_has_them(language):
    with_, without = prompt(True, language), prompt(False, language)
    for text in (with_, without):
        must = text.split("## Must do\n")[1]
        assert text.rstrip().endswith(must.rstrip()) and "## " not in must  # the last section
        assert must.startswith("1. ") and "filler" in must and "acknowledgement" in must
        assert "within 2 lines" in must and "plain spoken text" in must
        assert text.count("filler") == 1 and text.count("within 2 lines") == 1  # moved, not repeated
    assert MUST_DO_EMOTION.split(" (like")[0] in with_ and "{happy}" not in without


async def test_markers_reach_the_voice_as_tags_but_never_the_said_events(monkeypatch):
    # Emotions are off; this checks the path for when a provider has a translator again.
    monkeypatch.setitem(
        tts.PROVIDERS,
        "cartesia",
        tts.PROVIDERS["cartesia"].__class__(
            speed_range=(0.6, 1.5), build=tts.PROVIDERS["cartesia"].build, emotion=cartesia_emotion
        ),
    )

    class Recording(FakeTTS):
        spoken = []

        async def run_tts(self, text, context_id):
            self.spoken.append(text)
            async for frame in super().run_tts(text, context_id):
                yield frame

    voice = SPEC.voice.model_copy(update={"provider": "cartesia", "voice_id": "v"})
    english = SPEC.languages.model_copy(update={"primary": "en-IN"})  # Cartesia emotion tags: English only
    call = CallFlow(SPEC.model_copy(update={"voice": voice, "languages": english}), [], FakeApi())
    call.enter("identify")
    llm = FakeLLM("{happy} Sure. {sympathetic} Your number please?", delay=0)
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    built = build_pipeline(call, FakeTransport(), stt=FakeSTT(), llm=llm, tts=Recording(), user_params=params)
    call.events.clear()
    await run_test(built.pipeline, frames_to_send=[*user_says("my delivery is late"), SleepFrame(0.5)])
    assert [e["text"] for e in call.events if e["type"] == "said"] == ["Sure.", "Your number please?"]
    assert Recording.spoken == [
        '<emotion value="happy"/> Sure.',
        '<emotion value="sympathetic"/> Your number please?',
    ]
    assert (
        "{happy}" in llm.contexts[0][0]["content"] or "Start every sentence" in llm.contexts[0][0]["content"]
    )


@pytest.mark.parametrize("bad", ["{Happy}", "{surprised}", "{ excited }"])
def test_a_misspelt_marker_is_never_said(bad):
    from voice.speech import _spoken

    said, held = _spoken(f"{bad} Oh great.", final=True)
    assert said.strip() == "Oh great." and not held


def test_a_pronunciation_never_rewrites_a_marker():
    import asyncio

    from voice.spec import Pronunciation
    from voice.speech import pronunciation_transform

    transform = pronunciation_transform([Pronunciation(word="calm", say_as="kaam")])
    assert asyncio.run(transform("{calm} Stay calm.", "sentence")) == "{calm} Stay kaam."
