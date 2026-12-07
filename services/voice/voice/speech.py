"""Speech delivery (new_features.md Part 1): what the voice says, and how.

- SpokenText, between the LLM and the TTS: stage directions, markup and emojis never reach the voice, the
  transcript or the context. The one markup kept is our emotion marker ({happy}), for emotion_transform.
- pronunciation_transform, on the TTS: the spec's pronunciations, in the text sent to the voice only.
- heard_words and clarity: the STT's confidence in each word of a turn, where it gives one (4.1). Each
  turn's words are kept by the "heard" CallReporter (voice/pipeline.py).

Listening sounds (backchannels), caller pace matching and the barge-in note were removed from the pipeline
(they slowed the replies down); the spec's settings for them are accepted and ignored.
"""

import math
import re

from pipecat.frames.frames import (
    Frame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    TranscriptionFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.utils.text.transforms import replace_text
from pipecat.utils.text.transforms.text_transform import TextTransform

from voice import spec as specs
from voice.prompts import EMOTIONS

# --- spoken text ---

ANNOTATIONS = {"[": "]", "(": ")", "*": "*"}  # [Warm tone], (smiling), *laughs*: never said
LONGEST_ANNOTATION = 120  # characters; an opener with no closer by then is a stray symbol
# An opener not yet closed holds the voice back until a sentence ends or this many characters follow it;
# then it's taken as a stray symbol ("Dial *123#"), dropped, and the words after it said.
HOLD_CHARS = 40
SENTENCE_END = re.compile(r"[.?!।]")
EMOJI = re.compile("[\U0001f000-\U0001faff\u2600-\u27bf\u2b00-\u2bff\ufe0f]")
EMOTION_MARK = re.compile(r"\{(" + "|".join(EMOTIONS) + r")\}")  # our emotion marker: {happy}
BAD_MARK = re.compile(r"\{\s*[A-Za-z]{1,20}\s*\}")  # a marker-like word in braces that isn't one of ours
MARKUP = re.compile(r"[#_`~\])]")  # markdown symbols, and closers left without an opener


def _spoken(held: str, final: bool) -> tuple[str, str]:
    """What of `held` can be said now, and what to hold until more text arrives (an annotation not yet
    closed, or a "*" that may begin "**"). Annotations are dropped; "**" (emphasis) keeps its words."""
    said, i = [], 0
    while i < len(held):
        c = held[i]
        if c == "{" and (m := EMOTION_MARK.match(held, i)):  # kept whole, for the TTS to turn into its tag
            said.append(m.group())
            i = m.end()
            continue
        if c in "{}":  # a marker was taken whole above, so any other brace is stray: dropped
            if c == "{" and not final and any(f"{{{e}}}".startswith(held[i:]) for e in EMOTIONS):
                break  # a marker may be completed by the next chunk
            if c == "{" and (m := BAD_MARK.match(held, i)):
                i = m.end()  # a misspelt marker ({Happy}, {surprised}): its word must not be said either
                continue
            i += 1
            continue
        if held.startswith("**", i):
            i += 2
            continue
        if c in ANNOTATIONS:
            close = held.find(ANNOTATIONS[c], i + 1)
            if 0 < close <= i + LONGEST_ANNOTATION:
                inside = held[i + 1 : close]
                if c == "(" and any(ch.isdigit() for ch in inside):  # "(2 adults and 1 child)": content
                    said.append(inside)
                i = close + 1
                continue
            after = held[i + 1 :]
            if not final and close < 0 and len(after) < HOLD_CHARS and not SENTENCE_END.search(after):
                break  # it may close in a later chunk
            i += 1  # a stray opener: dropped, the words after it said
            continue
        said.append(c)
        i += 1
    return MARKUP.sub("", EMOJI.sub("", "".join(said))).replace("!", "."), held[i:]


class SpokenText(FrameProcessor):
    """Between the LLM and the TTS: keeps only the words to be said in a streamed reply, however the stream
    splits it. The TTS, the "said" events and the context all get the cleaned text."""

    def __init__(self):
        super().__init__()
        self._held = ""
        self._at_space = True  # nothing said yet in this reply, or what was ended in whitespace

    async def _say(self, text: str, frame: LLMTextFrame | None = None):
        if self._at_space:
            text = text.lstrip()
        text = re.sub(r"\s{2,}", " ", text)  # where an annotation was between two spaces
        if not text:
            return
        self._at_space = text[-1].isspace()
        if frame is None:
            frame = LLMTextFrame(text)
        frame.text = text
        await self.push_frame(frame)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMTextFrame) and not frame.skip_tts:
            said, self._held = _spoken(self._held + frame.text, final=False)
            await self._say(said, frame)
            return
        if isinstance(frame, LLMFullResponseEndFrame) and self._held:
            said, self._held = _spoken(self._held, final=True)
            await self._say(said)
        elif isinstance(frame, LLMFullResponseStartFrame | InterruptionFrame):
            self._held, self._at_space = "", True
        await self.push_frame(frame, direction)


def emotion_transform(translate) -> TextTransform:
    """For the TTS's text_transforms: each emotion marker becomes the voice's own tag (`translate`, from
    voice/tts.py Provider.emotion), or is removed when the voice has none. The transcript and the context
    keep the marker (Pipecat's TTS transforms reach the voice only); strip_emotions cleans what's reported."""

    async def transform(text: str, text_type: str) -> str:
        return EMOTION_MARK.sub(lambda m: translate(m.group(1)) if translate else "", text)

    return transform


def strip_emotions(text: str) -> str:
    """The text without emotion markers, for the "said" events and the openings."""
    return re.sub(r"\s{2,}", " ", EMOTION_MARK.sub("", text)).strip()


# A letter, digit or Indic sign: a pronunciation replaces whole words only (। and ॥ end words).
WORD_CHAR = r"[\w\u0900-\u0963\u0966-\u0dff]"


def pronunciation_transform(pronunciations: list[specs.Pronunciation]) -> TextTransform:
    """For the TTS's text_transforms: each word said as its `say_as` (whole words, any case). Pipecat runs
    these on the text sent to the voice only; the transcript and the context keep the word."""
    longest_first = sorted(pronunciations, key=lambda p: -len(p.word))
    return replace_text(
        [
            # never inside an emotion marker ({calm}), which the emotion transform still has to find
            (
                rf"(?i)(?<![{{]|{WORD_CHAR}){re.escape(p.word)}(?![}}]|{WORD_CHAR})",
                p.say_as.replace("\\", r"\\"),
            )
            for p in longest_first
        ]
    )


# --- how clearly the caller was heard (new_features.md 4.1) ---

# shortcut: untuned guesses, the same for every STT; tune against real noisy calls per provider.
LOW_CONFIDENCE = 0.6  # a word heard with less confidence (0 to 1) is unclear
REPEAT_SHARE = 0.6  # this share of a turn's words unclear, or more: ask for the whole turn again

Heard = list[tuple[str, float | None]]  # a caller turn's words, each with the STT's confidence if it gave one


def heard_words(frame: TranscriptionFrame) -> Heard | None:
    """A final transcript's words with the STT's confidence, or None when it gave none.
    Soniox: the result is its final tokens, each with `confidence` (0 to 1); a word may come in pieces,
    words split at whitespace anywhere in a token (pipecat/services/soniox/stt.py). A piece with no word
    character (punctuation) joins its word without its confidence. ElevenLabs Scribe's word logprobs are not
    used (they marked clearly heard turns unclear), and Sonex's finals and typed text carry none."""
    result, words, new_word = frame.result, [], True
    if isinstance(result, list):
        for token in result:
            confidence = token.get("confidence") if isinstance(token, dict) else None
            if not isinstance(confidence, int | float) or math.isnan(confidence):
                return None
            for piece in re.split(r"(\s+)", str(token.get("text") or "")):
                if not piece or piece.isspace():
                    new_word = new_word or bool(piece)
                    continue
                sure = confidence if re.search(WORD_CHAR, piece) else None
                if new_word or not words:
                    words.append((piece, sure))
                else:
                    known = [c for c in (words[-1][1], sure) if c is not None]
                    words[-1] = (words[-1][0] + piece, min(known) if known else None)
                new_word = False
    words = [w for w in words if w[0]]
    return words if any(c is not None for _, c in words) else None


def unclear(confidence: float | None) -> bool:
    return confidence is not None and confidence < LOW_CONFIDENCE


def clarity(heard: Heard | None) -> str | None:
    """How clearly a turn was heard: "clear", "partial" (some words unclear), "repeat" (mostly unclear), or
    None when the STT gave no confidence to go on."""
    known = [c for _, c in heard or [] if c is not None]
    if not known:
        return None
    count = sum(unclear(c) for c in known)
    return "clear" if not count else "repeat" if count >= REPEAT_SHARE * len(known) else "partial"
