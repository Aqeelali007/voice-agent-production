"""Noise-aware clarification and conversation recovery (new_features.md Part 4; voice/speech.py, heard_words
and clarity; voice/pipeline.py, ContextBuilder). Transcripts are simulated in each STT's own result shape
(Pipecat 1.15); no network is used."""

import math

import pytest
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    LLMRunFrame,
    ProposedUserStartedSpeakingFrame,
    ProposedUserStoppedSpeakingFrame,
    TranscriptionFrame,
)
from pipecat.processors.frame_processor import FrameDirection
from pipecat.tests.utils import SleepFrame, run_test
from pipecat.utils.time import time_now_iso8601

from tests.fakes import SPEC, ChunkLLM, build, said, with_handoff
from voice.context import build_system_prompt
from voice.pipeline import UNDERSTANDING_LIMIT, TurnCommitElevenLabsSTT
from voice.prompts import RECOVERY_RULES, STUCK_PLAIN
from voice.spec import parse_spec
from voice.speech import LOW_CONFIDENCE, clarity, heard_words

SURE, UNSURE = 0.95, 0.2
assert UNSURE < LOW_CONFIDENCE < SURE


def soniox(*words):
    """Soniox's final tokens (pipecat/services/soniox/stt.py: the frame's result is the token list): a word
    may come in pieces; a new word starts with a space."""
    tokens = []
    for i, (word, confidence) in enumerate(words):
        pieces = [word[:2], word[2:]] if len(word) > 3 else [word]
        for j, piece in enumerate(pieces):
            text = (" " if i and not j else "") + piece
            tokens.append({"text": text, "confidence": confidence, "is_final": True, "language": "en"})
    return tokens


def scribe(*words):
    """Scribe's committed_transcript_with_timestamps message (include_timestamps): words, spacing between
    them, each word with its log probability."""
    items = []
    for i, (word, confidence) in enumerate(words):
        if i:
            items.append({"text": " ", "type": "spacing", "logprob": 0.0})
        items.append({"text": word, "type": "word", "logprob": math.log(confidence)})
    return {"message_type": "committed_transcript_with_timestamps", "text": "", "words": items}


def final(text, result=None):
    return TranscriptionFrame(text, "caller", time_now_iso8601(), result=result, finalized=True)


BUDGET = [("my", SURE), ("budget", SURE), ("is", SURE), ("around", UNSURE), ("seventy", SURE)]
BUDGET += [("lakhs", SURE)]
NOISE = [("um", UNSURE), ("the", UNSURE), ("thing", UNSURE), ("you", SURE)]
CLEAR = [("seventy", SURE), ("lakhs", SURE)]


def heard(words, shape=soniox):
    return final(" ".join(w for w, _ in words), shape(*words))


def turn(*frames):
    return [ProposedUserStartedSpeakingFrame(), *frames, ProposedUserStoppedSpeakingFrame(), SleepFrame(0.3)]


def turns(*word_lists):
    return [f for words in word_lists for f in turn(heard(words))]


def systems(llm):
    return [c[0]["content"] for c in llm.contexts]


def clarity_events(call):
    return [(e["type"], e.get("kind", e.get("turns"))) for e in call.events if e["type"] in CLARITY_EVENTS]


CLARITY_EVENTS = ("clarification", "not_understood")


class StateLLM(ChunkLLM):
    """Records the call's clarity state as each reply's prompt is built; `then(llm, n)` runs after reply n,
    for what Flows would do then (move to a step, run the LLM again)."""

    def __init__(self, *replies, then=None):
        super().__init__(*replies)
        self.call, self.then, self.states = None, then, []

    async def _process_context(self, context):
        state = self.call.state
        self.states.append((state.heard_turns, list(state.heard), state.unclear_turns, state.clarity))
        await super()._process_context(context)
        if self.then:
            await self.then(self, len(self.contexts))


def build_with_state(replies=8, then=None, node=None, spec=SPEC):
    llm = StateLLM(*[["Sorry?"]] * replies, then=then)
    built, call, tts = build(spec=spec, llm=llm)
    llm.call = call
    if node:
        call.enter(node)
    return built, call, llm


async def run_again(llm):
    """What Flows does after a function call: the LLM runs again in the same caller turn."""
    await llm.push_frame(LLMRunFrame(), FrameDirection.UPSTREAM)


# --- confidence where the STT gives it, and only there ---


@pytest.mark.parametrize("shape", [soniox, scribe])
def test_confidence_is_read_per_word_from_soniox_tokens_and_scribe_logprobs(shape):
    words = heard_words(heard(BUDGET, shape))
    assert [w for w, _ in words] == [w for w, _ in BUDGET]
    assert [round(c, 2) for _, c in words] == [c for _, c in BUDGET]


def tokens(*pieces):
    return [{"text": text, "confidence": confidence, "is_final": True} for text, confidence in pieces]


@pytest.mark.parametrize(
    "pieces, words",
    [
        # An empty token is skipped, its confidence too.
        ([("", 0.1), ("my", 0.9), (" budget", 0.9)], [("my", 0.9), ("budget", 0.9)]),
        # A whitespace-only token breaks words and says nothing about them.
        ([("my", 0.9), (" ", 0.1), ("budget", 0.9)], [("my", 0.9), ("budget", 0.9)]),
        # Punctuation joins its word without its confidence.
        (
            [("my", 0.9), (" budget", 0.9), (",", 0.1), (" ok", 0.9), ("?", 0.1)],
            [("my", 0.9), ("budget,", 0.9), ("ok?", 0.9)],
        ),
        ([("हाँ", 0.9), ("।", 0.1)], [("हाँ।", 0.9)]),
        # A Telugu vowel sign is part of its word: its confidence counts.
        ([(" లక్షల", 0.9), ("ు", 0.3)], [("లక్షలు", 0.3)]),
        # English and Telugu in one turn.
        ([("seventy", 0.9), (" లక్ష", 0.9), ("లు", 0.4)], [("seventy", 0.9), ("లక్షలు", 0.4)]),
        # Spaces at a token's end or inside it break words too.
        ([("my ", 0.9), ("budget", 0.3)], [("my", 0.9), ("budget", 0.3)]),
        ([("seventy lakhs", 0.4)], [("seventy", 0.4), ("lakhs", 0.4)]),
        # A word of punctuation alone has no confidence of its own.
        ([("ok", 0.9), (" ?", 0.1)], [("ok", 0.9), ("?", None)]),
    ],
)
def test_soniox_pieces_make_words_and_only_word_characters_carry_confidence(pieces, words):
    assert heard_words(final("", tokens(*pieces))) == words


def scribe_words(*items):
    return {"message_type": "committed_transcript_with_timestamps", "text": "", "words": list(items)}


def test_scribe_skips_audio_events_and_caps_a_positive_logprob():
    result = scribe_words(
        {"text": "(laughs)", "type": "audio_event", "logprob": -9.0},
        {"text": "hi", "type": "word", "logprob": 0.2},
    )
    assert heard_words(final("hi", result)) == [("hi", 1.0)]


@pytest.mark.parametrize(
    "result",
    [
        None,  # Sonex: its finals carry text only
        {"message_type": "committed_transcript", "text": "my budget"},  # Scribe without timestamps
        {"message_type": "committed_transcript_with_timestamps", "words": None},
        scribe_words({"text": "my", "type": "word"}),  # a word without a logprob
        scribe_words({"text": "my", "type": "word", "logprob": float("nan")}),
        [{"text": "my", "is_final": True}],  # a token without confidence
        [{"text": "my", "confidence": 0.9}, {"text": " budget"}],  # one without: none for the turn
        tokens(("?", 0.1)),  # nothing but punctuation
    ],
)
def test_no_confidence_is_made_up_when_the_stt_gives_none(result):
    assert heard_words(final("my budget", result)) is None


def test_clarity_of_a_turn():
    assert clarity([(w, None) for w, _ in BUDGET]) is None  # no confidence: nothing known
    assert clarity(CLEAR) == "clear"
    assert clarity(BUDGET) == "partial"
    assert clarity(NOISE) == "repeat"


# --- a caller turn's words ---


async def test_a_turn_in_two_final_segments_is_one_turn_and_the_next_starts_fresh():
    built, call, llm = build_with_state()
    first = turn(heard(BUDGET[:3]), heard(BUDGET[3:]))
    await run_test(built.pipeline, frames_to_send=[*first, *turn(heard(CLEAR))])
    (turn1, words1, *_), (turn2, words2, *_) = llm.states
    assert (turn1, words1) == (1, BUDGET) and (turn2, words2) == (2, CLEAR)


async def test_a_barge_in_turn_replaces_what_was_heard_before():
    built, call, llm = build_with_state()
    frames = [
        *turn(heard(NOISE)),
        BotStartedSpeakingFrame(),  # the agent is speaking when the caller starts
        SleepFrame(0.05),
        *turn(heard(CLEAR)),
        BotStoppedSpeakingFrame(),
    ]
    await run_test(built.pipeline, frames_to_send=frames)
    assert call.state.heard == CLEAR  # the barge-in flag (barged_in) was removed with CallerTurns
    assert "could hardly make out" in systems(llm)[0] and "Speech recognition" not in systems(llm)[1]


# --- the note for one reply ---


async def test_an_unclear_span_is_noted_for_one_reply_and_never_reaches_the_voice_events_or_context():
    llm = ChunkLLM(["Sorry, around what?"], ["Okay."])
    built, call, tts = build(llm=llm)
    await run_test(built.pipeline, frames_to_send=turns(BUDGET, CLEAR))
    first, second = systems(llm)
    assert "my budget is [unclear: around] seventy lakhs" in first
    assert "ask only about the unclear part" in first and "Never guess a price, name, phone number" in first
    assert "[unclear" not in second and "Speech recognition" not in second  # one reply only
    # The whole stored context once the call has gone on (its system prompt too), the voice and the events.
    stored = [str(m.get("content")) for m in built.context.messages]
    shown = [e.get("text", "") for e in call.events]
    texts = [*stored, *shown, *tts.spoken, *said(call)]
    assert not [t for t in texts if "[unclear" in t or "Speech recognition" in t]
    assert clarity_events(call) == [("clarification", "partial")]


def test_quotes_and_brackets_in_the_callers_words_never_reach_the_note():
    words = [("“seventy”", True), ('"lakhs"', False), ("[ok]", False), ("[]", True), ("fine]", False)]
    system = build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "en-IN", heard=words, clarity="partial")
    assert "marked: “[unclear: seventy] lakhs ok fine”." in system


async def test_a_turn_heard_with_no_confidence_gets_no_note():
    llm = ChunkLLM(["Okay."])
    built, call, _ = build(llm=llm)
    await run_test(built.pipeline, frames_to_send=turn(final("my budget is around seventy lakhs")))
    assert "## This reply" not in systems(llm)[0]
    assert call.state.heard == [(w, None) for w, _ in BUDGET] and call.state.unclear_turns == 0
    assert not clarity_events(call)


async def test_a_turn_hardly_heard_asks_for_a_repeat():
    llm = ChunkLLM(["Sorry, could you say that again?"])
    built, call, _ = build(llm=llm)
    await run_test(built.pipeline, frames_to_send=turns(NOISE))
    assert "could hardly make out" in systems(llm)[0] and "say it again" in systems(llm)[0]
    assert clarity_events(call) == [("clarification", "repeat")]


# --- repeated failure ---


async def test_only_turns_hardly_heard_count_a_clear_one_resets_and_the_limit_takes_the_way_out_once():
    assert UNDERSTANDING_LIMIT == 3
    # Its way out: the escalation to the handoff, offered while a person can take the call.
    built, call, llm = build_with_state(10, node="complaint", spec=with_handoff())
    heard_turns = [NOISE, NOISE, CLEAR, BUDGET, BUDGET, BUDGET, NOISE, NOISE, NOISE, NOISE]
    await run_test(built.pipeline, frames_to_send=turns(*heard_turns))
    assert [s[2] for s in llm.states] == [1, 2, 0, 0, 0, 0, 1, 2, 3, 4]  # three partial turns: no way out
    prompts = systems(llm)
    way_out = ["Call escalation_to_handoff now" in p for p in prompts]
    assert way_out == [False] * 8 + [True, True]
    assert "3 turns in a row" in prompts[8] and "could hardly make out" not in prompts[8]  # stops asking
    assert clarity_events(call) == [
        ("clarification", "repeat"),
        ("clarification", "repeat"),
        ("clarification", "partial"),
        ("clarification", "partial"),
        ("clarification", "partial"),
        ("clarification", "repeat"),
        ("clarification", "repeat"),
        ("not_understood", 3),  # once, when the limit is reached
    ]


async def test_a_second_llm_run_in_the_same_turn_neither_counts_nor_reports_it_again():
    async def then(llm, n):
        if n == 1:
            await run_again(llm)  # as after a tool call

    built, call, llm = build_with_state(then=then)
    await run_test(built.pipeline, frames_to_send=turns(NOISE))
    assert [s[2] for s in llm.states] == [1, 1] and call.state.unclear_turns == 1
    assert all("could hardly make out" in p for p in systems(llm))  # the same reply's note
    assert clarity_events(call) == [("clarification", "repeat")]


async def test_reentering_the_step_starts_the_count_afresh():
    async def then(llm, n):
        if n == 2:
            llm.call.enter(llm.call.state.node)  # e.g. a confirmation going back to its own step

    built, call, llm = build_with_state(then=then, node="complaint")
    await run_test(built.pipeline, frames_to_send=turns(NOISE, NOISE, NOISE))
    assert [s[2] for s in llm.states] == [1, 2, 1]
    assert not [e for e in call.events if e["type"] == "not_understood"]


async def test_once_the_way_out_is_taken_the_next_step_starts_afresh():
    async def then(llm, n):
        if "Call fallback_to_collect_order now" in llm.contexts[-1][0]["content"]:
            llm.call.enter("collect_order")  # as Flows does when the LLM calls it
            await run_again(llm)

    built, call, llm = build_with_state(then=then, node="confirm")  # way out: back to the order details
    await run_test(built.pipeline, frames_to_send=turns(NOISE, NOISE, NOISE))
    prompts = systems(llm)
    assert len(prompts) == 4 and "Call fallback_to_collect_order now" in prompts[2]
    assert "turns in a row" not in prompts[3] and "Speech recognition" not in prompts[3]
    assert call.state.node == "collect_order"
    assert call.state.unclear_turns == 0 and call.state.clarity is None


def test_scribe_is_asked_for_word_timestamps_so_its_words_carry_logprobs():
    assert TurnCommitElevenLabsSTT(api_key="test")._include_timestamps is True


def test_a_step_with_no_way_out_says_plainly_it_cant_hear_and_offers_no_handover():
    assert STUCK_PLAIN == (
        "Say plainly, in a few words, that you're having trouble hearing them, and offer to end the call so "
        "they can call back."
    )
    stuck = build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "en-IN", clarity="stuck", unclear_turns=3)
    note = stuck.split("## This reply")[1]
    assert STUCK_PLAIN in note and "3 turns in a row" in note and "Call " not in note
    way_out = build_system_prompt(SPEC, [], SPEC.node("place_order"), {}, "en-IN", clarity="stuck")
    assert "Call fallback_to_handoff now" in way_out


@pytest.mark.parametrize("status", ["off", "closed", "failed"])
def test_the_way_out_to_a_person_is_offered_only_while_one_can_take_the_call(status):
    complaint = SPEC.node("complaint")  # its only way out: the escalation to the handoff
    stuck = build_system_prompt(SPEC, [], complaint, {}, "en-IN", clarity="stuck", handoff=status)
    assert "escalation_to_handoff" not in stuck.split("## This reply")[1] and STUCK_PLAIN in stuck
    open_ = build_system_prompt(SPEC, [], complaint, {}, "en-IN", clarity="stuck", handoff="open")
    assert "Call escalation_to_handoff now" in open_


# --- standing recovery rules ---


@pytest.mark.parametrize("language", ["te-IN", "hi-IN", "en-IN"])
def test_every_agent_has_the_recovery_rules_beside_the_rules_for_the_calls_language(language):
    languages = {**SPEC.languages.model_dump(), "primary": language, "secondary": []}
    spec = parse_spec({**SPEC.model_dump(mode="json"), "languages": languages})
    system = build_system_prompt(spec, [], spec.node("intent"), {}, language, chosen=True)
    talk = system.split("## How you talk")[1].split("## Business facts")[0]
    assert all(rule in talk for rule in RECOVERY_RULES)
    for topic in ("stops mid-sentence", "contradicts", "corrects", "misunderstood", "wants something else"):
        assert topic in talk
    assert "didn't catch it and ask again" not in system  # the old generic rule is gone
    name = {"te-IN": "Telugu", "hi-IN": "Hindi", "en-IN": "Indian English"}[language]
    assert f"Speak everyday spoken {name}" in talk
    assert f"The caller chose {name}: answer only in it" in talk  # the reply's language: language_rules
