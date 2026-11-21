"""Language switching end to end (new_features.md Part 6): the call's state says which language the call is
in, and the STT, the TTS, the prompt and the fixed lines follow it. Vendors are simulated (tests/fakes.py)."""

import asyncio
import base64
import inspect
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any

import pytest
from pipecat.frames.frames import (
    Frame,
    InputAudioRawFrame,
    ProposedUserStartedSpeakingFrame,
    STTUpdateSettingsFrame,
    SystemFrame,
    TTSSpeakFrame,
)
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.settings import STTSettings
from pipecat.services.soniox.stt import SonioxSTTService
from pipecat.services.stt_service import STTService
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.transcriptions.language import Language
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies

from tests.fakes import (
    SPEC,
    FakeApi,
    FakeLLM,
    FakeScribe,
    FakeSmartTurn,
    FakeTransfer,
    FakeTTS,
    FakeVAD,
    with_handoff,
)
from tests.test_pipeline import user_says
from tests.test_sonex import FakeSonex
from voice import pipeline
from voice.flow import LANGUAGES, CallFlow, choose_language
from voice.prompts import DEFAULT_LINES, LANGUAGE_NAMES
from voice.sonex import SonexSTTService


@dataclass
class Act(SystemFrame):
    """Test-only: runs `do` (the console's choice, the LLM's set_language...) when it enters the pipeline."""

    do: Any = None


class Actor(FrameProcessor):
    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, Act):
            result = frame.do()
            if inspect.isawaitable(result):
                await result
            return
        await self.push_frame(frame, direction)


class Transport:
    def input(self):
        return Actor()

    def output(self):
        return IdentityFilter()


class LanguageSTT(STTService):
    """An STT with a language setting, as Scribe's, without the network."""

    def __init__(self, language):
        super().__init__(settings=STTSettings(model=None, language=language))

    async def run_stt(self, audio):
        yield None


class SpeakingTTS(FakeTTS):
    """Records each sentence with the language the TTS was set to when it spoke it."""

    def __init__(self, language):
        super().__init__()
        self._settings.language = language
        self.spoken = []

    async def run_tts(self, text, context_id):
        self.spoken.append((text.strip(), self._settings.language))
        async for frame in super().run_tts(text, context_id):
            yield frame


def agent(primary, *secondary):
    languages = SPEC.languages.model_copy(update={"primary": primary, "secondary": list(secondary)})
    return SPEC.model_copy(update={"languages": languages})


def build(spec=SPEC, reply="Okay.", delay=0.0, stt=None):
    call = CallFlow(spec, [], FakeApi())
    call.enter("intent")
    stt = stt or LanguageSTT(LANGUAGES[call.state.language])
    tts = SpeakingTTS(LANGUAGES[call.state.language])
    llm = FakeLLM(reply, delay=delay)
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    built = pipeline.build_pipeline(call, Transport(), stt=stt, llm=llm, tts=tts, user_params=params)
    return built, call, stt, tts, llm


def turn(text):
    return [*user_says(text), SleepFrame(0.2)]


def prompt_language(context):
    """The language the prompt tells the LLM to speak."""
    system = context[0]["content"]
    return next(code for code, name in LANGUAGE_NAMES.items() if f"Speak everyday spoken {name}" in system)


def detect(call, name):
    return lambda: call._set_language({"language": name}, None)


def select(call, code):
    return Act(do=lambda: call.select_language(code))


SWITCHES = [("te-IN", "en-IN"), ("en-IN", "te-IN"), ("hi-IN", "en-IN"), ("en-IN", "hi-IN")]


@pytest.mark.parametrize("how", ["selected", "detected"])
@pytest.mark.parametrize(("start", "target"), SWITCHES)
async def test_a_switch_moves_the_stt_the_tts_and_the_prompt(start, target, how):
    spec = agent(start, target)
    built, call, stt, tts, llm = build(spec, reply="Sure.")
    switch = select(call, target) if how == "selected" else Act(do=detect(call, LANGUAGE_NAMES[target]))

    await run_test(built.pipeline, frames_to_send=[*turn("hello"), switch, *turn("next")])

    assert prompt_language(llm.contexts[0]) == start and prompt_language(llm.contexts[1]) == target
    assert stt._settings.language == LANGUAGES[target]
    assert tts.spoken == [("Sure.", LANGUAGES[start]), ("Sure.", LANGUAGES[target])]
    state = call.state
    assert (state.primary_language, state.language) == (start, target)
    assert (state.selected_language, state.detected_language) == (
        (target, None) if how == "selected" else (None, target)
    )
    assert [e for e in call.events if e["type"].startswith("language")] == [
        {"type": "language", "language": LANGUAGE_NAMES[target], "code": target, "source": how}
    ]


async def test_a_switch_after_several_turns_holds_on_every_later_turn():
    built, call, stt, tts, llm = build(reply="Sure.")
    frames = [*turn("one"), *turn("two"), *turn("three"), select(call, "en-IN")]
    await run_test(built.pipeline, frames_to_send=[*frames, *turn("four"), *turn("five"), *turn("six")])

    assert [prompt_language(c) for c in llm.contexts] == ["te-IN"] * 3 + ["en-IN"] * 3
    assert [language for _, language in tts.spoken] == [Language.TE_IN] * 3 + [Language.EN_IN] * 3
    assert stt._settings.language == Language.EN_IN


REPLY = "Hello there. " + " ".join(f"word{i}" for i in range(20)) + ". Goodbye now."


async def test_a_switch_mid_reply_lets_the_reply_finish_in_its_language():
    built, call, stt, tts, llm = build(reply=REPLY, delay=0.03)
    frames = [*user_says("hi"), SleepFrame(0.2), select(call, "en-IN"), SleepFrame(1.0), *turn("next")]
    await run_test(built.pipeline, frames_to_send=[*frames, SleepFrame(1.0)])

    first, second = tts.spoken[:3], tts.spoken[3:]
    assert [text for text, _ in first] == [text for text, _ in second] and len(
        first
    ) == 3  # two whole replies
    assert {language for _, language in first} == {Language.TE_IN}
    assert {language for _, language in second} == {Language.EN_IN}
    assert prompt_language(llm.contexts[-1]) == "en-IN"


async def test_a_switch_mid_reply_survives_the_callers_barge_in():
    built, call, stt, tts, llm = build(reply=REPLY, delay=0.03)
    frames = [
        *user_says("hi"),
        SleepFrame(0.2),
        select(call, "en-IN"),
        SleepFrame(0.1),
        ProposedUserStartedSpeakingFrame(),  # the barge-in
        SleepFrame(0.1),
        *turn("in English please"),
        SleepFrame(1.0),
    ]
    await run_test(built.pipeline, frames_to_send=frames)

    assert stt._settings.language == Language.EN_IN
    # The cut-off reply in its language; the next one, in the new one.
    texts = [text for text, _ in tts.spoken]
    next_reply = texts.index("Hello there.", 1)
    assert {language for _, language in tts.spoken[:next_reply]} == {Language.TE_IN}
    assert {language for _, language in tts.spoken[next_reply:]} == {Language.EN_IN}
    assert prompt_language(llm.contexts[-1]) == "en-IN"


async def test_the_chosen_language_survives_a_reconnect_and_detection():
    # A reconnect is a new call, built in the primary; the console sends its choice in the start request and
    # voice/bot.py applies it when the browser is ready, before the greeting.
    built, call, stt, tts, llm = build(reply="Sure.")
    choice = Act(do=lambda: choose_language(call, {"session": "...", "mode": "voice", "language": "en-IN"}))
    frames = [choice, *turn("hello"), Act(do=detect(call, "Telugu")), *turn("again")]
    await run_test(built.pipeline, frames_to_send=frames)

    assert stt._settings.language == Language.EN_IN
    assert tts.spoken == [("Sure.", Language.EN_IN)] * 2
    assert [prompt_language(c) for c in llm.contexts] == ["en-IN"] * 2
    assert "The caller chose Indian English: answer only in it" in llm.contexts[0][0]["content"]
    assert "set_language" not in llm.contexts[0][0]["content"]  # no switching rules for the LLM
    assert (call.state.language, call.state.detected_language) == ("en-IN", None)  # detection didn't win


async def test_a_call_set_to_telugu_stays_telugu_when_the_agent_hears_english():
    built, call, stt, tts, llm = build(reply="Sure.")  # a Telugu agent that also speaks English
    frames = [select(call, "te-IN"), *turn("hello"), Act(do=detect(call, "Indian English")), *turn("again")]
    await run_test(built.pipeline, frames_to_send=frames)

    assert stt._settings.language == Language.TE_IN
    assert tts.spoken == [("Sure.", Language.TE_IN)] * 2
    assert [prompt_language(c) for c in llm.contexts] == ["te-IN"] * 2
    assert (call.state.language, call.state.detected_language) == ("te-IN", None)  # detection didn't win
    assert not [e for e in call.events if e["type"] == "language"]  # never left Telugu


def test_the_consoles_choice_is_read_from_the_start_body_or_a_message():
    call = CallFlow(SPEC, [], FakeApi())
    choose_language(call, {"session": "token", "mode": "text"})  # nothing chosen: the agent's primary
    choose_language(call, "en-IN")  # not {language}
    choose_language(call, None)
    assert (call.state.language, call.state.switches, call.events) == ("te-IN", 0, [])

    choose_language(call, {"language": "fr-FR"})  # not one of this agent's: shown, nothing changes
    assert call.state.language == "te-IN"
    assert call.events == [
        {"type": "language_error", "language": "fr-FR", "error": "This agent doesn't speak that language."}
    ]

    choose_language(call, {"language": "en-IN"})
    assert (call.state.language, call.state.selected_language) == ("en-IN", "en-IN")
    assert call.events[-1]["type"] == "language"


async def test_no_switched_event_for_the_language_the_call_is_already_in():
    call = CallFlow(SPEC, [], FakeApi())
    assert call.select_language("te-IN")
    assert call.events == [] and call.state.switches == 1  # still sent again: that retries a failed switch

    call = CallFlow(SPEC, [], FakeApi())
    assert await call._set_language({"language": "Telugu"}, None) == {"language": "Telugu"}
    assert call.events == [] and call.state.switches == 0


async def test_by_default_the_services_start_in_the_calls_language(monkeypatch):
    made = {}

    def make_stt(language, others):
        made["stt"] = (language, others)
        return LanguageSTT(language)

    def make_tts(voice, language):
        made["tts"] = language
        return FakeTTS()

    monkeypatch.setattr(pipeline, "make_stt", make_stt)
    monkeypatch.setattr(pipeline, "make_tts", make_tts)
    pipeline.build_pipeline(CallFlow(SPEC, [], FakeApi()), Transport(), llm=FakeLLM("ok"))
    assert made == {"stt": (Language.TE_IN, [Language.EN_IN]), "tts": Language.TE_IN}


async def test_fixed_lines_and_spoken_lines_follow_the_chosen_language():
    spec = agent("te-IN", "hi-IN")
    call = CallFlow(with_handoff(spec), [], FakeApi(), transfer=FakeTransfer())
    call.select_language("hi-IN")
    call.enter("handoff")
    _, connected = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert connected["pre_actions"][0] == {"type": "tts_say", "text": DEFAULT_LINES["human_handoff"]["hi-IN"]}

    built, call, stt, tts, llm = build(spec)
    line = DEFAULT_LINES["call_ending"]["hi-IN"]
    await run_test(
        built.pipeline, frames_to_send=[select(call, "hi-IN"), TTSSpeakFrame(line), SleepFrame(0.2)]
    )
    assert tts.spoken == [(line, Language.HI_IN)]


async def test_soniox_keeps_the_other_languages_as_hints(monkeypatch):
    async def offline(self):
        pass

    for method in ("_connect", "_disconnect"):
        monkeypatch.setattr(SonioxSTTService, method, offline)
    stt = SonioxSTTService(
        api_key="test",
        settings=SonioxSTTService.Settings(
            language_hints=pipeline.soniox_hints(Language.TE_IN, [Language.EN_IN])
        ),
    )
    built, call, stt, tts, llm = build(reply="Sure.", stt=stt)
    await run_test(built.pipeline, frames_to_send=[*turn("hello"), select(call, "en-IN"), *turn("next")])

    assert stt._settings.language_hints == [Language.EN_IN, Language.TE_IN, Language.EN]  # Telugu kept
    assert [language for _, language in tts.spoken] == [Language.TE_IN, Language.EN_IN]


async def test_sonex_gets_no_update_but_the_prompt_and_voice_switch(monkeypatch):
    async def connect(self, uri, **kwargs):
        return FakeSonex((0.01, {"type": "ready"}))

    updates = []

    async def update(self, delta):
        updates.append(delta)

    monkeypatch.setattr(SonexSTTService, "_websocket_connect", connect)
    monkeypatch.setattr(SonexSTTService, "_update_settings", update)
    built, call, stt, tts, llm = build(reply="Sure.", stt=SonexSTTService(api_key="vsk_test"))
    await run_test(built.pipeline, frames_to_send=[*turn("hello"), select(call, "en-IN"), *turn("next")])

    assert updates == []  # Sonex detects the language itself
    assert not any(isinstance(p, pipeline.LanguageSync) for p in built.pipeline.processors[:3])
    assert [prompt_language(c) for c in llm.contexts] == ["te-IN", "en-IN"]
    assert [language for _, language in tts.spoken] == [Language.TE_IN, Language.EN_IN]


# --- Scribe: a new language is a new connection ---


class SwitchingScribe:
    """Scribe's sockets: the first connects; later ones are slow, or fail while `down`."""

    def __init__(self, down=False, slow=0.0):
        self.down, self.slow = down, slow
        self.uris, self.sockets = [], []

    async def connect(self, uri):
        self.uris.append(uri)
        if len(self.uris) > 1:
            await asyncio.sleep(self.slow)
            if self.down:
                raise OSError("simulated: no connection")
        self.sockets.append(FakeScribe("I want Hindi."))
        return self.sockets[-1]

    def languages(self):
        return [uri.split("language_code=")[1].split("&")[0] for uri in self.uris]


def scribe_stt(monkeypatch, scribe):
    async def connect(stt, uri, **kwargs):
        return await scribe.connect(uri)

    monkeypatch.setattr(pipeline.TurnCommitElevenLabsSTT, "_websocket_connect", connect)
    stt = pipeline.TurnCommitElevenLabsSTT(
        api_key="test",
        settings=pipeline.ElevenLabsRealtimeSTTService.Settings(
            model="scribe_v2_realtime", language=Language.TE_IN
        ),
    )
    stt._reconnect_backoff_min_wait = stt._reconnect_backoff_max_wait = 0.01
    return stt


def chunk(byte):
    return InputAudioRawFrame(audio=bytes([byte]) * 640, sample_rate=16000, num_channels=1)


def heard(socket):
    """What a socket was sent, in order: each audio chunk's first byte, or "commit"."""
    return ["commit" if m["commit"] else base64.b64decode(m["audio_base_64"])[0] for m in socket.sent]


def errors(call):
    return [e for e in call.events if e["type"] == "language_error"]


async def test_scribe_reconnects_in_the_new_language_without_losing_the_callers_audio(monkeypatch):
    scribe = SwitchingScribe(slow=0.2)
    built, call, *_ = build(stt=scribe_stt(monkeypatch, scribe))
    frames = [chunk(1), SleepFrame(0.05), select(call, "en-IN"), chunk(2), SleepFrame(0.05), chunk(3)]
    await run_test(built.pipeline, frames_to_send=[*frames, SleepFrame(0.3), chunk(4), SleepFrame(0.1)])

    assert scribe.languages() == ["tel", "eng"]
    # Every chunk went out once and in order; what came during the reconnect went out on the new one.
    assert heard(scribe.sockets[0]) + heard(scribe.sockets[1]) == [1, 2, 3, 4]
    assert heard(scribe.sockets[1])[0] in (2, 3)
    assert errors(call) == []


async def test_a_commit_during_a_switch_goes_out_after_the_audio_held_for_it(monkeypatch):
    scribe = SwitchingScribe(slow=0.2)
    stt = scribe_stt(monkeypatch, scribe)
    update = STTUpdateSettingsFrame(delta=STTSettings(language=Language.EN_IN))
    frames = [
        chunk(1),
        SleepFrame(0.05),
        update,
        SleepFrame(0.02),
        chunk(2),
        pipeline.CommitTranscriptFrame(),
    ]
    await run_test(stt, frames_to_send=[*frames, chunk(3), SleepFrame(0.4)])

    assert heard(scribe.sockets[0]) == [1]
    assert heard(scribe.sockets[1]) == [2, 3, "commit"]


async def test_scribe_waits_for_the_callers_turn_to_end_before_reconnecting(monkeypatch):
    # The real turn setup (Silero and Smart Turn simulated): the VAD's and the turn's frames reach the STT, so
    # a switch made while the caller speaks waits, and their words are committed and heard first.
    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", lambda params: FakeVAD(params=params))
    monkeypatch.setattr(pipeline, "LocalSmartTurnAnalyzerV3", lambda params: FakeSmartTurn(params=params))
    scribe = SwitchingScribe()
    stt = scribe_stt(monkeypatch, scribe)
    call = CallFlow(SPEC, [], FakeApi())
    call.enter("intent")
    llm = FakeLLM("Sure.", delay=0)
    built = pipeline.build_pipeline(call, Transport(), stt=stt, llm=llm, tts=FakeTTS())
    speech = [
        InputAudioRawFrame(audio=b"\x10\x00" * 320, sample_rate=16000, num_channels=1),
        SleepFrame(0.02),
    ]
    silence = [
        InputAudioRawFrame(audio=b"\x00\x00" * 320, sample_rate=16000, num_channels=1),
        SleepFrame(0.02),
    ]
    frames = speech * 15 + [select(call, "en-IN")] + speech * 10 + silence * 40
    await run_test(built.pipeline, frames_to_send=[*frames, SleepFrame(0.3)])

    assert scribe.languages() == ["tel", "eng"]
    old = heard(scribe.sockets[0])
    assert old.count("commit") == 1 and old[: old.index("commit")].count(0x10) == 25  # all their speech
    assert llm.contexts and llm.contexts[0][-1] == {"role": "user", "content": "I want Hindi."}
    assert errors(call) == []


async def test_a_failed_switch_is_reported_and_a_switch_to_another_language_recovers(monkeypatch):
    scribe = SwitchingScribe(down=True)
    built, call, *_ = build(agent("te-IN", "en-IN", "hi-IN"), stt=scribe_stt(monkeypatch, scribe))
    frames = [chunk(1), select(call, "en-IN"), chunk(2), SleepFrame(0.3)]  # Pipecat's retries fail too
    frames += [
        Act(do=lambda: setattr(scribe, "down", False)),
        select(call, "hi-IN"),
        chunk(3),
        SleepFrame(0.1),
    ]
    await run_test(built.pipeline, frames_to_send=[*frames, chunk(4), SleepFrame(0.1)])

    assert errors(call) == [
        {
            "type": "language_error",
            "language": "Indian English",
            "error": "Speech recognition couldn't reconnect.",
        }
    ]
    assert call.state.language == "hi-IN"
    assert scribe.languages()[-1] == "hin" and heard(scribe.sockets[-1])[-1] == 4


async def test_a_failed_switch_is_reported_and_choosing_it_again_retries(monkeypatch):
    scribe = SwitchingScribe(down=True)
    built, call, *_ = build(stt=scribe_stt(monkeypatch, scribe))
    frames = [chunk(1), select(call, "en-IN"), chunk(2), SleepFrame(0.3)]
    frames += [
        Act(do=lambda: setattr(scribe, "down", False)),
        select(call, "en-IN"),
        chunk(3),
        SleepFrame(0.1),
    ]
    await run_test(built.pipeline, frames_to_send=[*frames, chunk(4), SleepFrame(0.1)])

    assert len(errors(call)) == 1
    assert call.state.language == "en-IN"  # not silently put back
    assert scribe.languages()[-1] == "eng" and heard(scribe.sockets[-1])[-1] == 4
