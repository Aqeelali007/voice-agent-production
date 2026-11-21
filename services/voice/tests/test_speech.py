"""Speech delivery (new_features.md Part 1; voice/speech.py): spoken text, pronunciations, the per-reply
prompt notes, caller pace and backchannels. Vendors are simulated (tests/fakes.py); no network is used."""

import asyncio
from dataclasses import dataclass
from typing import Any

import pytest
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    OutputAudioRawFrame,
    ProposedUserStartedSpeakingFrame,
    ProposedUserStoppedSpeakingFrame,
    SystemFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSUpdateSettingsFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.services.tts_service import TTSService
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.transports.base_output import BaseOutputTransport
from pipecat.transports.base_transport import TransportParams
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.utils.time import time_now_iso8601

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeSmartTurn, FakeTransport, FakeTTS, FakeVAD
from tests.test_barge_in import CALLER, REPLY, assert_barged_in
from tests.test_barge_in import audio as caller_audio
from tests.test_pipeline import user_says
from tests.test_sonex import FakeSonex
from tests.test_tts import sarvam, wav
from voice import pipeline, speech
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.prompts import BARGED_IN_RULE, PACE_HINTS
from voice.sonex import SonexSTTService
from voice.spec import Backchannel, Pronunciation, Voice
from voice.speech import (
    BACKCHANNELS,
    Backchannels,
    CallerPace,
    CallerTurns,
    Clips,
    PaceSync,
    SpokenText,
    pronunciation_transform,
)
from voice.tts import PROVIDERS, SAMPLE_RATE, TextOnlyTTS

# --- helpers ---


class ChunkLLM(SarvamLLMService):
    """Streams each reply as the given chunks, the way Sarvam's stream may split it."""

    def __init__(self, *replies: list[str]):
        super().__init__(api_key="test")
        self.replies = list(replies)
        self.contexts = []

    async def _process_context(self, context):
        self.contexts.append([dict(m) for m in context.messages])
        for chunk in self.replies.pop(0) if self.replies else ["Okay."]:
            await self.push_frame(LLMTextFrame(chunk))


class RecordingTTS(FakeTTS):
    """Records the text sent to the voice and the settings updates it gets."""

    def __init__(self):
        super().__init__()
        self.spoken, self.updates = [], []

    async def run_tts(self, text, context_id):
        self.spoken.append(text.strip())
        async for frame in super().run_tts(text, context_id):
            yield frame

    async def process_frame(self, frame, direction):
        if isinstance(frame, TTSUpdateSettingsFrame):
            self.updates.append(frame.delta)
        await super().process_frame(frame, direction)


def spec_with(**speech: Any):
    return SPEC.model_copy(update={"speech": SPEC.speech.model_copy(update=speech)})


def build(spec=SPEC, llm=None, tts=None, **kwargs):
    call = CallFlow(spec, [], FakeApi())
    call.enter("intent")
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    tts = tts or RecordingTTS()
    built = pipeline.build_pipeline(
        call, FakeTransport(), stt=IdentityFilter(), llm=llm, tts=tts, user_params=params, **kwargs
    )
    return built, call, tts


def turn(text):
    return [*user_says(text), SleepFrame(0.3)]


def said(call):
    return [e["text"] for e in call.events if e["type"] == "said"]


def assistant_text(context):
    return " ".join(str(m.get("content")) for m in context.messages if m.get("role") == "assistant")


# --- 1.7: only the words to be said reach the voice, the transcript and the context ---


@pytest.mark.parametrize(
    "chunks",
    [
        ["[Warm and friendly tone]\nనమస్కారం అండి!"],
        ["[Warm and", " friendly tone]", "\nనమస్", "కారం అండి!"],
        ["[", "Warm and friendly tone", "] నమస్కారం ", "అండి!"],
    ],
)
async def test_stage_directions_are_never_said_shown_or_kept_even_split_across_chunks(chunks):
    built, call, tts = build(llm=ChunkLLM(chunks))
    await run_test(built.pipeline, frames_to_send=turn("hello"))
    assert tts.spoken == ["నమస్కారం అండి!"]
    assert said(call) == ["నమస్కారం అండి!"]
    assert assistant_text(built.context) == "నమస్కారం అండి!"


async def spoken_text(*chunks):
    frames = [LLMFullResponseStartFrame(), *[LLMTextFrame(c) for c in chunks], LLMFullResponseEndFrame()]
    down, _ = await run_test(SpokenText(), frames_to_send=frames)
    return "".join(f.text for f in down if isinstance(f, LLMTextFrame))


@pytest.mark.parametrize(
    ("chunks", "expected"),
    [
        (["(smiling) Sure, ", "your booking is done."], "Sure, your booking is done."),
        (["*laughs* That's ", "fine 😊!"], "That's fine !"),
        (["This is **really** ", "#important."], "This is really important."),
        (["Price: 1,850 rupees", " (", "with delivery) only."], "Price: 1,850 rupees only."),
        (["ఆర్డర్ నంబర్ 4 5 6, ", "రెండు రోజుల్లో వస్తుంది।"], "ఆర్డర్ నంబర్ 4 5 6, రెండు రోజుల్లో వస్తుంది।"),
        (["ठीक है जी। *", "*कल** आएगा।"], "ठीक है जी। कल आएगा।"),
        (["An open ( bracket never closed."], "An open bracket never closed."),
        # Round brackets with a number in them hold content, not a stage direction: only the brackets go.
        (["A table for 3 ", "(2 adults and", " 1 child) at 8."], "A table for 3 2 adults and 1 child at 8."),
        (["[2 seconds pause] Done."], "Done."),
    ],
)
async def test_annotations_markup_and_emojis_go_digits_and_punctuation_stay(chunks, expected):
    assert await spoken_text(*chunks) == expected


@pytest.mark.parametrize(
    ("chunks", "released"),
    [
        (["Please dial *123", "# now. ", "Then wait"], "Please dial 123 now. "),  # at the sentence's end
        (["Your code is [", "A B C 1 2 3 4 5 6 7 8 9 0, and then the ", "rest"], "Your code is A B C"),  # ~40
        (["Open ( one. ", "Two"], "Open one. "),
    ],
)
async def test_a_stray_symbol_holds_the_voice_back_only_to_the_sentence_end_or_40_characters(
    chunks, released
):
    # No end of reply: only what was released as the text streamed in comes out.
    frames = [LLMFullResponseStartFrame(), *[LLMTextFrame(c) for c in chunks]]
    down, _ = await run_test(SpokenText(), frames_to_send=frames)
    assert "".join(f.text for f in down if isinstance(f, LLMTextFrame)).startswith(released)


async def test_an_interruption_drops_a_half_received_annotation():
    frames = [
        LLMFullResponseStartFrame(),
        LLMTextFrame("Sure. [warm"),
        InterruptionFrame(),
        LLMFullResponseStartFrame(),
        LLMTextFrame("Next one."),
        LLMFullResponseEndFrame(),
    ]
    down, _ = await run_test(SpokenText(), frames_to_send=frames)
    assert [f.text for f in down if isinstance(f, LLMTextFrame)] == ["Sure. ", "Next one."]


# --- 1.8: pronunciations change only what the voice is sent ---


async def test_pronunciations_replace_whole_words_in_any_case():
    say = pronunciation_transform(
        [Pronunciation(word="LPG", say_as="ఎల్ పీ జీ"), Pronunciation(word="కార", say_as="కా ర")]
    )
    assert await say("lpg, LPG. LPGs MyLPG", "sentence") == "ఎల్ పీ జీ, ఎల్ పీ జీ. LPGs MyLPG"
    assert await say("కార కారు కారణం।", "sentence") == "కా ర కారు కారణం।"  # not inside a word


async def test_the_voice_gets_the_pronunciation_the_transcript_and_context_keep_the_word():
    assert SPEC.speech.pronunciations[0].word == "LPG"
    built, call, tts = build(llm=ChunkLLM(["Your LPG booking is done."]))
    await run_test(built.pipeline, frames_to_send=turn("hello"))
    assert tts.spoken == ["Your ఎల్ పీ జీ booking is done."]
    assert said(call) == ["Your LPG booking is done."]
    assert assistant_text(built.context) == "Your LPG booking is done."


# --- 1.2, 1.4, 1.5, 1.8, 1.3: the prompt ---


def test_the_prompt_has_the_length_acknowledgement_hesitation_and_honorific_rules():
    system = build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "te-IN")
    assert "one or two short" not in system
    assert "a confirmation is a word or two" in system and "No monologues" in system
    assert "Acknowledge before answering only when" in system and "one reply in two or three" in system
    assert "never to cover a wait" in system and "అంటే" in system and "मतलब" in system
    assert "no stage directions" in system
    assert "Address the caller as “అండి”" in system
    assert "## This reply" not in system  # nothing about the reply to come yet
    without = SPEC.model_copy(update={"speech": None})
    assert "Address the caller" not in build_system_prompt(without, [], SPEC.node("intent"), {}, "te-IN")


async def test_recent_openings_reach_the_prompt_after_replies():
    llm = ChunkLLM(["Sure, I can check that. One moment."], ["Okay, it's on the way."], ["Fine."], ["Good."])
    built, call, _ = build(llm=llm)
    await run_test(built.pipeline, frames_to_send=[*turn("a"), *turn("b"), *turn("c"), *turn("d")])
    systems = [c[0]["content"] for c in llm.contexts]
    assert "began with" not in systems[0]
    assert "Your last replies began with “Sure, I can”: start this one differently." in systems[1]
    assert "“Sure, I can”, “Okay, it's on”, “Fine.”" in systems[3]
    assert call.state.openings == ["Okay, it's on", "Fine.", "Good."]  # the last three


async def test_the_barge_in_note_is_only_in_the_reply_after_an_interrupting_turn():
    llm = ChunkLLM(["One."], ["Two."], ["Three."])
    built, call, _ = build(llm=llm)
    frames = [
        *turn("a"),
        BotStartedSpeakingFrame(),  # the agent is speaking when the caller starts
        SleepFrame(0.05),
        *turn("wait, stop"),
        BotStoppedSpeakingFrame(),
        SleepFrame(0.05),
        *turn("c"),
    ]
    await run_test(built.pipeline, frames_to_send=frames)
    notes = [BARGED_IN_RULE in c[0]["content"] for c in llm.contexts]
    assert notes == [False, True, False]


# --- 1.6: caller pace ---


def test_pace_follows_a_fast_or_slow_caller_by_at_most_ten_percent_after_two_turns():
    fast = CallerPace()
    fast.add("x" * 36, 2.0, "te-IN")  # 18 characters a second against 14
    assert fast.speed(1.0, (0.5, 2.0)) == 1.0 and fast.hint() is None  # one turn changes nothing
    fast.add("x" * 36, 2.0, "te-IN")
    assert fast.speed(1.0, (0.5, 2.0)) == 1.1  # capped at +10%
    assert fast.hint() == "brisk"

    slow = CallerPace()
    for _ in range(2):
        slow.add("x" * 70, 7.0, "te-IN")  # 10 a second
    assert slow.speed(1.0, (0.5, 2.0)) == pytest.approx(0.9, abs=0.01)
    assert slow.hint() == "measured"
    assert slow.speed(0.6, PROVIDERS["cartesia"].speed_range) == 0.6  # clamped to the provider's range


def test_pace_is_smoothed_and_ignores_short_turns():
    pace = CallerPace()
    pace.add("x" * 28, 2.0, "te-IN")  # on baseline
    pace.add("x" * 2, 0.5, "te-IN")  # "yes": too short to measure
    assert pace.turns == 1
    pace.add("x" * 42, 2.0, "te-IN")  # 1.5x baseline: halfway there
    assert pace.ratio == pytest.approx(1.25)
    assert pace.speed(1.0, (0.5, 2.0)) == pytest.approx(1.1, abs=0.01)
    assert (pace.secs, pace.hint()) == (2.0, "brisk")  # 1.25x in 2 s turns; unsmoothed it'd be 1.5x


async def test_pace_sync_updates_the_voice_at_a_reply_start_only_past_the_threshold():
    pace = CallerPace(turns=2, ratio=1.06)  # +3%: under the 0.05 step
    sync = PaceSync(pace, 1.0, (0.5, 2.0), update=lambda s: TTSUpdateSettingsFrame(delta=s))

    async def reply():
        down, _ = await run_test(sync, frames_to_send=[LLMFullResponseStartFrame(), LLMTextFrame("Hi.")])
        return [f.delta for f in down if isinstance(f, TTSUpdateSettingsFrame)]

    assert await reply() == []
    pace.ratio = 1.2
    assert await reply() == [1.1]
    assert await reply() == []  # already there


@dataclass
class Act(SystemFrame):
    """Test-only: runs `do` (here: move the clock) when it enters the pipeline."""

    do: Any = None


class Actor(FrameProcessor):
    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, Act):
            frame.do()
            return
        await self.push_frame(frame, direction)


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now

    def after(self, secs):
        def move():
            self.now += secs

        return [Act(do=move), SleepFrame(0.02)]


@pytest.fixture
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(speech, "monotonic", clock)
    return clock


def spoken_turn(clock, text, secs):
    """A caller's turn with `secs` of VAD speech and its final transcript."""
    return [
        ProposedUserStartedSpeakingFrame(),
        SleepFrame(0.02),
        VADUserStartedSpeakingFrame(start_secs=0),
        SleepFrame(0.02),  # so it reaches CallerTurns before the clock moves
        *clock.after(secs),
        VADUserStoppedSpeakingFrame(stop_secs=0),
        TranscriptionFrame(text, "caller", time_now_iso8601()),
        SleepFrame(0.02),
        ProposedUserStoppedSpeakingFrame(),
        SleepFrame(0.3),
    ]


FAST = "x" * 36  # in 2 s: 18 characters a second, against Telugu's 14


async def test_a_fast_caller_speeds_the_voice_up_from_the_reply_to_their_second_turn(clock):
    llm = FakeLLM("Sure.", delay=0)
    built, call, tts = build(llm=llm)
    turns = [*spoken_turn(clock, FAST, 2.0), *spoken_turn(clock, FAST, 2.0), *spoken_turn(clock, FAST, 2.0)]
    await run_test(Pipeline([Actor(), built.pipeline]), frames_to_send=turns)
    assert [u.pace for u in tts.updates] == [1.1]  # Sarvam's pace, once: then it's already there
    assert call.state.pace == "brisk"
    hinted = [PACE_HINTS["brisk"] in c[0]["content"] for c in llm.contexts]
    assert hinted == [False, True, True]


async def test_no_pace_change_when_matching_is_off_or_in_text_mode(clock):
    off, call, tts = build(spec=spec_with(match_caller_pace=False), llm=FakeLLM("Sure.", delay=0))
    assert not any(isinstance(p, PaceSync) for p in off.pipeline.processors)
    turns = [*spoken_turn(clock, FAST, 2.0), *spoken_turn(clock, FAST, 2.0), *spoken_turn(clock, FAST, 2.0)]
    await run_test(Pipeline([Actor(), off.pipeline]), frames_to_send=turns)
    assert tts.updates == [] and call.state.pace is None

    # Text mode: typed turns have no speech to time, so nothing is measured and the voice keeps its speed.
    text, call, _ = build(llm=FakeLLM("Sure.", delay=0), tts=TextOnlyTTS())
    await run_test(text.pipeline, frames_to_send=[*turn("a" * 80), *turn("b" * 80), *turn("c" * 80)])
    assert call.state.pace is None


# --- 1.1: backchannels ---


class FakeSynth:
    """The provider's synthesize(text, voice, language): each phrase's "audio" is its own text, padded."""

    def __init__(self, fail=False, never=False, secs=0.2, audio=None):
        self.fail, self.never, self.secs, self.audio, self.calls = fail, never, secs, audio, []

    async def __call__(self, text, voice, language):
        self.calls.append((text, language))
        if self.never:
            await asyncio.Event().wait()  # still being made when the caller pauses
        if self.fail:
            raise RuntimeError("vendor down")
        if self.audio is not None:
            return self.audio
        return text.encode().ljust(round(SAMPLE_RATE * self.secs) * 2, b"\0")


def phrase_of(frame):
    return frame.audio.rstrip(b"\0").decode()


SETTINGS = Backchannel(enabled=True, min_speech_secs=3, cooldown_secs=8)


def listener(tmp_path, settings=SETTINGS, synth=None):
    call = CallFlow(SPEC, [], FakeApi())
    played = []

    async def play(frame):
        played.append(frame)

    clips = Clips(SPEC.voice, synth or FakeSynth(), folder=tmp_path)
    closing = (pipeline.CommitTranscriptFrame,)
    turns = CallerTurns(call, None, Backchannels(settings, clips, play), closing=closing)
    return Pipeline([Actor(), turns]), call, played


def speaking(clock, secs, pause=0.35):
    """The VAD hears `secs` of the caller's speech, then a pause of `pause` real seconds."""
    return [
        VADUserStartedSpeakingFrame(start_secs=0),
        SleepFrame(0.02),
        *clock.after(secs),
        VADUserStoppedSpeakingFrame(stop_secs=0),
        SleepFrame(pause),
    ]


def opened(heard=True):
    words = [InterimTranscriptionFrame("నా సిలిండర్", "caller", time_now_iso8601())] if heard else []
    return [SleepFrame(0.05), UserStartedSpeakingFrame(), *words, SleepFrame(0.02)]


def backchannels(call):
    return [e for e in call.events if e["type"] == "backchannel"]


async def test_a_long_turn_gets_one_backchannel_in_the_calls_language_at_a_pause(tmp_path, clock):
    turns, call, played = listener(tmp_path)
    await run_test(turns, frames_to_send=[*opened(), *speaking(clock, 3.2), UserStoppedSpeakingFrame()])
    # The 0.2 s clip, in 40 ms chunks of plain output audio at the call's rate.
    assert [(type(f), len(f.audio), f.sample_rate) for f in played] == [
        (OutputAudioRawFrame, speech.CHUNK_BYTES, SAMPLE_RATE)
    ] * 5
    phrase = phrase_of(played[0])
    assert phrase in BACKCHANNELS["te-IN"]
    assert backchannels(call) == [{"type": "backchannel", "text": phrase, "language": "te-IN"}]


@pytest.mark.parametrize(
    "case",
    [
        "short statement",
        "nothing transcribed",
        "turn ends",
        "turn closing",
        "caller goes on",
        "agent speaking",
    ],
)
async def test_no_backchannel_without_a_safe_opening(tmp_path, clock, case):
    turns, call, played = listener(tmp_path)
    frames = [*opened(heard=case != "nothing transcribed")]
    if case == "agent speaking":
        frames.insert(0, BotStartedSpeakingFrame())
    if case == "short statement":
        frames += speaking(clock, 2.5)
    elif case in ("turn ends", "turn closing", "caller goes on"):
        after = {
            "turn ends": UserStoppedSpeakingFrame(),
            "turn closing": pipeline.CommitTranscriptFrame(),
            "caller goes on": VADUserStartedSpeakingFrame(start_secs=0),
        }[case]
        frames += [*speaking(clock, 3.2, pause=0.05), after, SleepFrame(0.35)]
    else:
        frames += speaking(clock, 3.2)
    await run_test(turns, frames_to_send=[*frames, UserStoppedSpeakingFrame()])
    assert played == [] and backchannels(call) == []


async def test_backchannels_keep_their_cooldown_and_never_repeat_the_last_phrase(tmp_path, clock):
    turns, call, played = listener(tmp_path)
    frames = [*opened(), *speaking(clock, 3.2), *speaking(clock, 2.0)]  # the second pause: 2 s later
    for _ in range(4):
        frames += speaking(clock, 8.0)  # past the 8 s cooldown each time
    await run_test(turns, frames_to_send=[*frames, UserStoppedSpeakingFrame()])
    phrases = [phrase_of(f) for f in played[::5]]  # each clip's first chunk
    assert len(played) == 25 and len(phrases) == 5  # none at the pause inside the cooldown
    assert all(a != b for a, b in zip(phrases, phrases[1:], strict=False))
    assert [e["text"] for e in backchannels(call)] == phrases


@pytest.mark.parametrize("then", [VADUserStartedSpeakingFrame, InterruptionFrame])
async def test_a_clip_stops_as_soon_as_the_caller_goes_on_or_the_call_is_interrupted(tmp_path, clock, then):
    turns, call, played = listener(tmp_path, synth=FakeSynth(secs=1.0))  # 25 chunks
    frames = [*opened(), *speaking(clock, 3.2, pause=0.3), then()]
    # The clip starts 0.2 s into the pause; the caller is back (or the call interrupted) 0.1 s into it.
    await run_test(turns, frames_to_send=[*frames, SleepFrame(0.5), UserStoppedSpeakingFrame()])
    assert len(backchannels(call)) == 1
    assert 2 <= len(played) <= 7  # one chunk ahead of the output, then one per 40 ms until the caller spoke


async def test_the_caller_going_on_after_a_commit_lets_a_later_pause_have_a_backchannel(tmp_path, clock):
    turns, call, played = listener(tmp_path)
    frames = [*opened(), *speaking(clock, 3.2, pause=0.05), pipeline.CommitTranscriptFrame(), SleepFrame(0.3)]
    frames += speaking(clock, 1.0)  # Scribe's turn goes on: the next pause is open again
    await run_test(turns, frames_to_send=[*frames, UserStoppedSpeakingFrame()])
    assert len(backchannels(call)) == 1


async def test_a_backchannel_follows_the_calls_language_once_its_clips_are_made(tmp_path, clock):
    synth = FakeSynth()
    turns, call, played = listener(tmp_path, synth=synth)
    switch = Act(do=lambda: call.select_language("en-IN"))
    frames = [SleepFrame(0.05), switch, *opened(), *speaking(clock, 3.2), UserStoppedSpeakingFrame()]
    await run_test(turns, frames_to_send=frames)
    assert phrase_of(played[0]) in BACKCHANNELS["en-IN"]
    assert backchannels(call)[0]["language"] == "en-IN"
    assert {language for _, language in synth.calls} == {"te-IN", "en-IN"}


@pytest.mark.parametrize("synth", [FakeSynth(never=True), FakeSynth(fail=True)], ids=["not ready", "failed"])
async def test_a_clip_not_ready_is_skipped_never_waited_for(tmp_path, clock, synth):
    turns, call, played = listener(tmp_path, synth=synth)
    await run_test(turns, frames_to_send=[*opened(), *speaking(clock, 3.2), UserStoppedSpeakingFrame()])
    assert played == [] and backchannels(call) == []


async def test_disabled_backchannels_play_nothing_and_make_no_clips(tmp_path, clock):
    off = Backchannel(enabled=False, min_speech_secs=3, cooldown_secs=8)
    turns, call, played = listener(tmp_path, settings=off)
    await run_test(turns, frames_to_send=[*opened(), *speaking(clock, 3.2), UserStoppedSpeakingFrame()])
    assert played == []

    synth = FakeSynth()
    built, _, _ = build(spec=spec_with(backchannel=off), llm=FakeLLM("Sure.", delay=0), synthesize=synth)
    await run_test(built.pipeline, frames_to_send=turn("hello"))
    assert synth.calls == []


@pytest.mark.parametrize(
    "synth", [FakeSynth(audio=b""), FakeSynth(audio=b"\x01\x00" * 100), FakeSynth(fail=True)]
)
async def test_a_clip_too_short_or_failed_is_neither_used_nor_kept(tmp_path, synth):
    clips = Clips(SPEC.voice, synth, folder=tmp_path)
    await clips.prepare("hi-IN")
    assert [clips.get("hi-IN", p) for p in BACKCHANNELS["hi-IN"]] == [None] * 3
    assert list(tmp_path.iterdir()) == []


async def test_a_sarvam_clip_in_the_wrong_format_is_neither_used_nor_kept(monkeypatch, tmp_path):
    monkeypatch.setenv("SARVAM_API_KEY", "test")
    sarvam(monkeypatch, wav(rate=22050))  # 8 kHz was asked for
    voice = Voice(provider="sarvam", voice_id="priya", speed=1.0)
    clips = Clips(voice, PROVIDERS["sarvam"].synthesize, folder=tmp_path)
    await clips.prepare("hi-IN")
    assert clips.get("hi-IN", "जी।") is None and list(tmp_path.iterdir()) == []


async def test_clips_are_made_once_per_voice_and_kept_on_disk(tmp_path):
    synth = FakeSynth()
    await Clips(SPEC.voice, synth, folder=tmp_path).prepare("hi-IN")
    assert [text for text, _ in synth.calls] == BACKCHANNELS["hi-IN"]
    again = Clips(SPEC.voice, synth, folder=tmp_path)
    await again.prepare("hi-IN")
    assert len(synth.calls) == 3 and again.get("hi-IN", "जी।") == "जी।".encode().ljust(3200, b"\0")
    faster = SPEC.voice.model_copy(update={"speed": 1.2})
    await Clips(faster, synth, folder=tmp_path).prepare("hi-IN")  # another voice setting: new clips
    assert len(synth.calls) == 6 and sorted(p.suffix for p in tmp_path.iterdir()) == [".pcm"] * 6


class Speaker(BaseOutputTransport):
    """Pipecat's own output transport, writing in real time to nowhere: it decides when the bot speaks."""

    def __init__(self):
        super().__init__(TransportParams(audio_out_enabled=True))
        self.clip_written_at, self.bot_started_at, self.chunks = None, [], []

    async def start(self, frame):
        await super().start(frame)
        await self.set_transport_ready(frame)

    async def write_audio_frame(self, frame):
        sound = any(frame.audio)
        self.chunks.append(sound)
        if type(frame) is OutputAudioRawFrame and sound and self.clip_written_at is None:
            self.clip_written_at = asyncio.get_running_loop().time()
        await asyncio.sleep(len(frame.audio) / 2 / self.sample_rate)
        return True

    async def push_frame(self, frame, direction=FrameDirection.DOWNSTREAM):
        if isinstance(frame, BotStartedSpeakingFrame) and direction == FrameDirection.UPSTREAM:
            self.bot_started_at.append(asyncio.get_running_loop().time())
        await super().push_frame(frame, direction)


class AudibleTTS(TTSService):
    """0.2 s of sound per sentence at the call's rate: enough for the output transport to play it."""

    def __init__(self):
        super().__init__(sample_rate=SAMPLE_RATE)

    async def run_tts(self, text, context_id):
        audio = b"\x01\x00" * (SAMPLE_RATE // 5)
        yield TTSAudioRawFrame(audio=audio, sample_rate=SAMPLE_RATE, num_channels=1, context_id=context_id)


def simulated_sonex(monkeypatch, tmp_path, *script, verdicts=(), stream=None):
    monkeypatch.setenv("SONEX_API_KEY", "vsk_test")
    monkeypatch.setattr(speech, "CLIPS", tmp_path)
    monkeypatch.setattr(pipeline, "SileroVADAnalyzer", lambda params: FakeVAD(params=params))
    monkeypatch.setattr(
        pipeline, "LocalSmartTurnAnalyzerV3", lambda params: FakeSmartTurn(*verdicts, params=params)
    )

    async def connect(self, uri, **kwargs):
        return stream() if stream else FakeSonex(*script)

    monkeypatch.setattr(SonexSTTService, "_websocket_connect", connect)


async def test_a_backchannel_in_a_real_turn_leaves_the_turn_and_its_transcript_alone(monkeypatch, tmp_path):
    # Sonex's turn setup: the real aggregator and Smart Turn stop strategy, and Pipecat's own output
    # transport; Silero and Smart Turn are simulated (Smart Turn: "not done" at the pause, then "done").
    final = "నా సిలిండర్ ఇంకా రాలేదు, రెండు రోజులైంది."
    script = [(0.05, {"type": "ready"}), (1.0, {"type": "partial", "text": "నా సిలిండర్"})]
    simulated_sonex(monkeypatch, tmp_path, *script, (4.3, {"type": "final", "text": final}), verdicts=[0, 1])
    speaker = Speaker()

    class Transport(FakeTransport):
        def output(self):
            return speaker

    call = CallFlow(
        spec_with(backchannel=Backchannel(enabled=True, min_speech_secs=2, cooldown_secs=8)), [], None
    )
    call.enter("intent")
    llm = FakeLLM("సరే అండి, చూస్తాను.", delay=0)
    built = pipeline.build_pipeline(call, Transport(), llm=llm, tts=AudibleTTS(), synthesize=FakeSynth())
    turn_ended = []

    @built.aggregators.user().event_handler("on_user_turn_stopped")
    async def on_user_turn_stopped(aggregator, strategy, message):
        turn_ended.append(asyncio.get_running_loop().time())

    frames = caller_audio((2.6, True), (0.6, False), (0.6, True), (1.2, False))
    params = PipelineParams(audio_in_sample_rate=16000, audio_out_sample_rate=SAMPLE_RATE)  # as voice/bot.py
    # The audio is fed slower than real time, so the reply comes well after the last frame.
    await run_test(built.pipeline, frames_to_send=[*frames, SleepFrame(2.5)], pipeline_params=params)

    assert len(backchannels(call)) == 1 and speaker.clip_written_at is not None
    # The caller's turn went on through the clip: one turn, its whole transcript, answered once.
    assert len(turn_ended) == 1 and speaker.clip_written_at < turn_ended[0]
    assert len(llm.contexts) == 1 and llm.contexts[0][-1] == {"role": "user", "content": final}
    # The clip never counted as the agent speaking: only the reply did, after the turn.
    assert speaker.bot_started_at and all(t > turn_ended[0] for t in speaker.bot_started_at)
    # Neither said nor kept in the context.
    assert said(call) == ["సరే అండి, చూస్తాను."]
    assert backchannels(call)[0]["text"] not in assistant_text(built.context)


class LateFinalSonex(FakeSonex):
    """Sonex sending a partial as the caller speaks and the final `late` seconds after the audio goes
    silent: timed by what it hears, since the test feeds audio slower than real time."""

    def __init__(self, final, late):
        super().__init__((0.05, {"type": "ready"}))
        self.final, self.late, self.spoken, self.silent = final, late, False, False

    async def send(self, data):
        await super().send(data)
        if any(data) and not self.spoken:
            self.spoken = True
            self._replies.put_nowait({"type": "partial", "text": self.final[:10]})
        elif not any(data) and self.spoken and not self.silent:
            self.silent = True
            message = {"type": "final", "text": self.final}
            asyncio.get_running_loop().call_later(self.late, self._replies.put_nowait, message)


async def test_no_backchannel_once_smart_turn_has_called_the_turn_done_while_sonex_finishes(
    monkeypatch, tmp_path
):
    # Smart Turn says "done" at the pause; Sonex's final comes 0.4 s after the VAD's stop (0.25 s of
    # quiet), so the turn is still open when a backchannel's gap is over. It mustn't play before the reply.
    final = "నా సిలిండర్ ఇంకా రాలేదు, రెండు రోజులైంది."
    simulated_sonex(monkeypatch, tmp_path, verdicts=[1], stream=lambda: LateFinalSonex(final, late=0.9))
    call = CallFlow(
        spec_with(backchannel=Backchannel(enabled=True, min_speech_secs=2, cooldown_secs=8)), [], None
    )
    call.enter("intent")
    llm = FakeLLM("సరే అండి.", delay=0)
    built = pipeline.build_pipeline(call, FakeTransport(), llm=llm, tts=FakeTTS(), synthesize=FakeSynth())
    await run_test(built.pipeline, frames_to_send=[*caller_audio((2.6, True), (1.5, False)), SleepFrame(0.5)])
    assert llm.contexts and llm.contexts[0][-1] == {"role": "user", "content": final}
    assert backchannels(call) == []


async def test_an_interruption_clears_a_playing_clip_from_the_output():
    speaker = Speaker()
    clip = OutputAudioRawFrame(audio=b"\x01\x00" * SAMPLE_RATE, sample_rate=SAMPLE_RATE, num_channels=1)
    await run_test(speaker, frames_to_send=[clip, SleepFrame(0.3), InterruptionFrame(), SleepFrame(1.0)])
    heard = speaker.chunks.count(True) * 0.04  # Pipecat writes 40 ms chunks
    assert 0.1 < heard < 0.6  # of a 1 s clip


async def test_a_barge_in_still_cuts_the_reply_off_with_backchannels_on(monkeypatch, tmp_path):
    simulated_sonex(monkeypatch, tmp_path, (0.05, {"type": "ready"}), (0.6, {"type": "final", "text": "hi"}))
    call = CallFlow(SPEC, [], FakeApi())
    call.enter("intent")
    llm = FakeLLM(REPLY, delay=0.06)
    built = pipeline.build_pipeline(call, FakeTransport(), llm=llm, tts=FakeTTS(), synthesize=FakeSynth())
    assert any(isinstance(p, CallerTurns) and p._bc for p in built.pipeline.processors)
    down, _ = await run_test(built.pipeline, frames_to_send=[*CALLER, SleepFrame(0.3)])
    assert_barged_in(down, llm, built.context)
