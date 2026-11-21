"""Speech delivery (new_features.md Part 1): what the voice says, and how.

- SpokenText, between the LLM and the TTS: stage directions, markup and emojis never reach the voice, the
  transcript or the context.
- pronunciation_transform, on the TTS: the spec's pronunciations, in the text sent to the voice only.
- CallerPace and PaceSync: the caller's pace, smoothed over turns, as a TTS speed within 10% of the voice's,
  applied at the start of a reply, and as a hint in the prompt.
- CallerTurns, between speech-to-text and the user aggregator: follows the caller's turns (transcripts pass
  down; the aggregator's VAD and turn frames and the output's bot-speaking frames pass up). It notes a turn
  that interrupted the agent, measures pace, plays backchannels and keeps how clearly the turn was heard.
- heard_words and clarity: the STT's confidence in each word of a turn, where it gives one (4.1).
- Clips: backchannel clips in the call's voice, synthesised once and cached on disk.
"""

import asyncio
import hashlib
import json
import math
import os
import random
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from time import monotonic

from loguru import logger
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
    TranscriptionFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.utils.text.transforms import replace_text
from pipecat.utils.text.transforms.text_transform import TextTransform

from voice import spec as specs
from voice.tts import SAMPLE_RATE, model_of

# --- spoken text ---

ANNOTATIONS = {"[": "]", "(": ")", "*": "*"}  # [Warm tone], (smiling), *laughs*: never said
LONGEST_ANNOTATION = 120  # characters; an opener with no closer by then is a stray symbol
# An opener not yet closed holds the voice back until a sentence ends or this many characters follow it;
# then it's taken as a stray symbol ("Dial *123#"), dropped, and the words after it said.
HOLD_CHARS = 40
SENTENCE_END = re.compile(r"[.?!।]")
EMOJI = re.compile("[\U0001f000-\U0001faff\u2600-\u27bf\u2b00-\u2bff\ufe0f]")
MARKUP = re.compile(r"[#_`~\])]")  # markdown symbols, and closers left without an opener


def _spoken(held: str, final: bool) -> tuple[str, str]:
    """What of `held` can be said now, and what to hold until more text arrives (an annotation not yet
    closed, or a "*" that may begin "**"). Annotations are dropped; "**" (emphasis) keeps its words."""
    said, i = [], 0
    while i < len(held):
        c = held[i]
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
    return MARKUP.sub("", EMOJI.sub("", "".join(said))), held[i:]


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


# A letter, digit or Indic sign: a pronunciation replaces whole words only (। and ॥ end words).
WORD_CHAR = r"[\w\u0900-\u0963\u0966-\u0dff]"


def pronunciation_transform(pronunciations: list[specs.Pronunciation]) -> TextTransform:
    """For the TTS's text_transforms: each word said as its `say_as` (whole words, any case). Pipecat runs
    these on the text sent to the voice only; the transcript and the context keep the word."""
    longest_first = sorted(pronunciations, key=lambda p: -len(p.word))
    return replace_text(
        [
            (rf"(?i)(?<!{WORD_CHAR}){re.escape(p.word)}(?!{WORD_CHAR})", p.say_as.replace("\\", r"\\"))
            for p in longest_first
        ]
    )


# --- caller pace ---

# Untuned guesses at an everyday phone pace, in characters of transcript (spaces not counted) per second of
# speech: about 150 words a minute in English, 6 to 7 syllables a second in Telugu, 5 to 6 in Hindi.
BASELINE_PACE = {"en-IN": 12.0, "te-IN": 14.0, "hi-IN": 12.0}
PACE_SMOOTHING = 0.5  # the newest turn's weight in the running average
PACE_TURNS = 2  # turns measured before the pace changes anything
PACE_MIN_SECS = 1.0  # a shorter turn ("yes") says little about pace and isn't measured
PACE_FOLLOW = 0.5  # how far the voice follows: a caller 20% faster than baseline gets a 10% faster voice
SPEED_SPAN = 0.10  # at most 10% faster or slower than the spec's voice
SPEED_STEP = 0.05  # smaller changes aren't sent
BRISK = (1.15, 3.0)  # faster than baseline by this much, in turns this short (s): be brief
MEASURED = (0.85, 6.0)  # slower than this, in turns this long: more measured


@dataclass
class CallerPace:
    turns: int = 0  # turns measured
    ratio: float = 1.0  # the caller's pace over the baseline, smoothed
    secs: float = 0.0  # speech per turn, smoothed

    def add(self, text: str, secs: float, language: str) -> None:
        chars = len(re.sub(r"\s", "", text))
        if secs < PACE_MIN_SECS or not chars:
            return
        ratio, weight = chars / secs / BASELINE_PACE[language], PACE_SMOOTHING if self.turns else 1.0
        self.ratio += weight * (ratio - self.ratio)
        self.secs += weight * (secs - self.secs)
        self.turns += 1

    def speed(self, base: float, limits: tuple[float, float]) -> float:
        if self.turns < PACE_TURNS:
            return base
        factor = min(max(1 + (self.ratio - 1) * PACE_FOLLOW, 1 - SPEED_SPAN), 1 + SPEED_SPAN)
        return round(min(max(base * factor, limits[0]), limits[1]), 2)

    def hint(self) -> str | None:
        """A key of prompts.PACE_HINTS, or None."""
        if self.turns < PACE_TURNS:
            return None
        if self.ratio >= BRISK[0] and self.secs <= BRISK[1]:
            return "brisk"
        if self.ratio <= MEASURED[0] and self.secs >= MEASURED[1]:
            return "measured"
        return None


class PaceSync(FrameProcessor):
    """In front of the TTS: at the start of each reply, moves the voice's speed to the caller's pace, when
    it differs by SPEED_STEP or more (`update(speed)` makes the provider's settings frame)."""

    def __init__(self, pace: CallerPace, base: float, limits: tuple[float, float], update: Callable):
        super().__init__()
        self._pace, self._base, self._limits, self._update = pace, base, limits, update
        self._speed = base

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMFullResponseStartFrame):
            speed = self._pace.speed(self._base, self._limits)
            if abs(speed - self._speed) >= SPEED_STEP - 1e-9:
                self._speed = speed
                await self.push_frame(self._update(speed))
        await self.push_frame(frame, direction)


# --- how clearly the caller was heard (new_features.md 4.1) ---

# shortcut: untuned guesses, the same for every STT; tune against real noisy calls per provider.
LOW_CONFIDENCE = 0.6  # a word heard with less confidence (0 to 1) is unclear
REPEAT_SHARE = 0.6  # this share of a turn's words unclear, or more: ask for the whole turn again

Heard = list[tuple[str, float | None]]  # a caller turn's words, each with the STT's confidence if it gave one


def heard_words(frame: TranscriptionFrame) -> Heard | None:
    """A final transcript's words with the STT's confidence, or None when it gave none.
    Soniox: the result is its final tokens, each with `confidence` (0 to 1); a word may come in pieces,
    words split at whitespace anywhere in a token (pipecat/services/soniox/stt.py). A piece with no word
    character (punctuation) joins its word without its confidence. Scribe with include_timestamps: the result
    is the committed_transcript_with_timestamps message, each word with `logprob` (a log probability)
    (pipecat/services/elevenlabs/stt.py). Sonex's finals, and typed text, carry none."""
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
    elif isinstance(result, dict) and isinstance(result.get("words"), list):
        for word in result["words"]:
            if not isinstance(word, dict) or word.get("type") != "word":
                continue  # spacing, audio events
            logprob = word.get("logprob")
            if not isinstance(logprob, int | float) or math.isnan(logprob):
                return None
            words.append((str(word.get("text") or "").strip(), math.exp(min(logprob, 0.0))))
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


# --- backchannels ---

# Non-committal listening sounds only: nothing that could sound like agreeing ("right", అవునండి).
BACKCHANNELS = {
    "en-IN": ["Mm-hmm.", "I see.", "Uh-huh."],
    "te-IN": ["హ్మ్.", "అలాగే."],
    "hi-IN": ["जी।", "अच्छा।", "हम्म।"],
}
CHUNK_SECS = 0.04  # the output transport's default chunk: clips are cut to it and played one at a time
CHUNK_BYTES = round(SAMPLE_RATE * CHUNK_SECS) * 2
BACKCHANNEL_GAP_SECS = 0.2  # after the VAD hears a pause: time for the turn detector to end the turn first
CLIPS = Path(__file__).parents[1] / ".cache" / "backchannels"

Synthesize = Callable[[str, specs.Voice, str], Awaitable[bytes]]


class Clips:
    """The call voice's backchannel clips (16-bit mono PCM at SAMPLE_RATE): synthesised once per voice,
    language and phrase, and kept on disk. prepare() runs in the background; a clip not ready is skipped.
    They must stay at the TTS's rate: Pipecat 1.15's output transport resamples through one stream, which
    raises on a second input rate (voice/bot.py sends both out at that rate, unresampled)."""

    def __init__(self, voice: specs.Voice, synthesize: Synthesize, folder: Path | None = None):
        self._voice, self._synthesize, self._folder = voice, synthesize, folder or CLIPS
        self._ready: dict[tuple[str, str], bytes] = {}

    def get(self, language: str, phrase: str) -> bytes | None:
        return self._ready.get((language, phrase))

    def _path(self, language: str, phrase: str) -> Path:
        key = [self._voice.model_dump(), model_of(self._voice), language, phrase, SAMPLE_RATE]
        return self._folder / f"{hashlib.sha256(json.dumps(key).encode()).hexdigest()[:32]}.pcm"

    async def prepare(self, language: str) -> None:
        for phrase in BACKCHANNELS[language]:
            if self.get(language, phrase):
                continue
            path = self._path(language, phrase)
            try:
                cached = path.exists()
                audio = path.read_bytes() if cached else await self._synthesize(phrase, self._voice, language)
                if len(audio) < CHUNK_BYTES or len(audio) % 2:
                    raise ValueError(f"{len(audio)} bytes isn't a clip of 16-bit audio")
                if not cached:  # written whole or not at all: another call may be reading the folder
                    path.parent.mkdir(parents=True, exist_ok=True)
                    temporary = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
                    try:
                        temporary.write_bytes(audio)
                        os.replace(temporary, path)
                    finally:
                        temporary.unlink(missing_ok=True)
                # Pipecat's output plays whole 40 ms chunks and holds a shorter tail until more audio comes.
                self._ready[(language, phrase)] = audio + bytes(-len(audio) % CHUNK_BYTES)
            except Exception as e:  # the call goes on without this clip
                logger.warning(f"backchannel clip {phrase!r} ({language}) not made: {e}")


@dataclass
class Backchannels:
    settings: specs.Backchannel
    clips: Clips
    play: Callable[[Frame], Awaitable]  # puts a frame straight into the transport's output


class CallerTurns(FrameProcessor):
    """Between speech-to-text and the user aggregator: follows each of the caller's turns.

    - A turn that starts while the agent is speaking is a barge-in: call.state.barged_in, for the prompt.
    - Each turn's words as heard, with the STT's confidence where it gives one: call.state.heard (and
      heard_turns counts the turns), for the prompt (voice/pipeline.py, ContextBuilder). A turn's words
      are kept from its first final transcript after the last turn ended, so one that ends the turn (or
      starts it) before the aggregator's turn frames come back up here is kept whole.
    - Pace: each final transcript's characters per second of the VAD speech since the last one go to `pace`.
      Measured as the transcript passes, before the aggregator can end the turn on it, so the reply to that
      turn already follows it (the turn's end comes back up to here only after the reply has started).
    - Backchannels: at a pause in a turn that has had min_speech_secs of speech and some transcript, while
      the agent is silent and cooldown_secs after the last one, a clip in the call's language plays if
      BACKCHANNEL_GAP_SECS later the turn is still open and the caller hasn't gone on. It goes straight to
      the transport's output as plain OutputAudioRawFrame audio: Pipecat 1.15's output transport only
      counts TTS (TTSAudioRawFrame) and speech-stream audio as the bot speaking, so a clip never starts the
      bot-speaking frames that the user aggregator and turn strategies react to; it isn't text, so neither
      the context nor the "said" events see it. It goes 40 ms at a time and stops when the caller speaks
      again, the turn closes, the agent speaks or the call is interrupted (which also clears the output).
    `closing` are frames that mean the turn detector judged the caller done (the commit asked of Scribe,
    Sonex's TurnDoneFrame): from then until the caller speaks again, no backchannel.
    """

    def __init__(
        self,
        call,
        pace: CallerPace | None = None,
        backchannels: Backchannels | None = None,
        closing: tuple[type[Frame], ...] = (),
    ):
        super().__init__()
        self._call, self._pace, self._bc, self._closing_frames = call, pace, backchannels, closing
        self._bot_speaking = False
        self._turn = 0  # turns ended so far
        self._in_turn = self._closing = self._heard = False
        self._new_turn = True  # the next final transcript starts the caller's next turn
        self._speech_secs = 0.0  # VAD speech in this turn
        self._unmeasured_secs = 0.0  # VAD speech since the last final transcript
        self._speaking_since: float | None = None  # while the VAD hears the caller
        self._interruptions = 0
        self._last_backchannel: tuple[str | None, float] = (None, float("-inf"))
        self._prepared: str | None = None
        self._tasks: set[asyncio.Task] = set()

    def _start(self, coroutine):
        task = self.create_task(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def cleanup(self):
        for task in list(self._tasks):
            await self.cancel_task(task)
        await super().cleanup()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if self._bc and self._prepared != self._call.state.language:
            self._prepared = self._call.state.language  # at the call's start and on a switch
            self._start(self._bc.clips.prepare(self._prepared))
        now = monotonic()
        if isinstance(frame, BotStartedSpeakingFrame | BotStoppedSpeakingFrame):
            self._bot_speaking = isinstance(frame, BotStartedSpeakingFrame)
        elif isinstance(frame, UserStartedSpeakingFrame):
            self._in_turn = True
            self._call.state.barged_in = self._bot_speaking
        elif isinstance(frame, UserStoppedSpeakingFrame):
            self._end_turn()
        elif isinstance(frame, VADUserStartedSpeakingFrame):
            self._speaking_since = now - frame.start_secs
            self._closing = False  # the caller went on: the turn detector decides afresh at the next pause
        elif isinstance(frame, InterruptionFrame):
            self._interruptions += 1
        elif isinstance(frame, VADUserStoppedSpeakingFrame) and self._speaking_since is not None:
            spoke = now - frame.stop_secs - self._speaking_since
            self._speech_secs += spoke
            self._unmeasured_secs += spoke
            self._speaking_since = None
            if self._backchannel_due(now):
                self._start(self._backchannel(self._turn))
        elif isinstance(frame, TranscriptionFrame | InterimTranscriptionFrame) and frame.text.strip():
            self._heard = True
            if isinstance(frame, TranscriptionFrame):
                self._keep_heard(frame)
            if isinstance(frame, TranscriptionFrame) and self._pace:
                self._pace.add(frame.text, self._unmeasured_secs, self._call.state.language)
                self._call.state.pace = self._pace.hint()
                self._unmeasured_secs = 0.0
        elif isinstance(frame, self._closing_frames):
            self._closing = True
        await self.push_frame(frame, direction)

    def _keep_heard(self, frame: TranscriptionFrame):
        state = self._call.state
        if self._new_turn:
            self._new_turn = False
            state.heard, state.heard_turns = [], state.heard_turns + 1
        state.heard = [*state.heard, *(heard_words(frame) or [(w, None) for w in frame.text.split()])]

    def _end_turn(self):
        self._turn += 1
        self._in_turn = self._closing = self._heard = False
        self._new_turn = True
        self._speech_secs = 0.0

    def _backchannel_due(self, now: float) -> bool:
        if not self._bc or not self._bc.settings.enabled:
            return False
        settings = self._bc.settings
        return (
            self._in_turn
            and self._heard
            and not self._closing
            and not self._bot_speaking
            and self._speech_secs >= settings.min_speech_secs
            and now - self._last_backchannel[1] >= settings.cooldown_secs
        )

    def _still_quiet(self, turn: int, interruptions: int) -> bool:
        """The caller is still pausing in the same turn, which isn't closing, and the agent is silent."""
        return (
            turn == self._turn
            and interruptions == self._interruptions
            and self._speaking_since is None
            and not self._closing
            and not self._bot_speaking
        )

    async def _backchannel(self, turn: int):
        await asyncio.sleep(BACKCHANNEL_GAP_SECS)
        interruptions = self._interruptions
        if not self._backchannel_due(monotonic()) or not self._still_quiet(turn, interruptions):
            return
        language = self._call.state.language
        last = self._last_backchannel[0]
        ready = [p for p in BACKCHANNELS[language] if p != last and self._bc.clips.get(language, p)]
        if not ready:
            return
        phrase = random.choice(ready)
        audio = self._bc.clips.get(language, phrase)
        self._last_backchannel = (phrase, monotonic())
        self._call.emit("backchannel", text=phrase, language=language)
        # A chunk at a time, one ahead of the output so it plays without gaps, and none once the caller
        # goes on: mid-turn nothing would interrupt audio already queued in the output.
        for n, start in enumerate(range(0, len(audio), CHUNK_BYTES)):
            if not self._still_quiet(turn, interruptions):
                return
            chunk = audio[start : start + CHUNK_BYTES]
            await self._bc.play(OutputAudioRawFrame(audio=chunk, sample_rate=SAMPLE_RATE, num_channels=1))
            if n:
                await asyncio.sleep(CHUNK_SECS)
