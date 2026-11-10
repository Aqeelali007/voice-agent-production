from types import SimpleNamespace

from pipecat.frames.frames import (
    STTUpdateSettingsFrame,
    TTSUpdateSettingsFrame,
)
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.elevenlabs.stt import CommitStrategy
from pipecat.transcriptions.language import Language

from voice import pipeline
from voice.config import load_config


def test_stt_prefers_elevenlabs_scribe_v2_realtime(monkeypatch):
    monkeypatch.setenv("SONIOX_API_KEY", "test")
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")
    stt = pipeline.make_stt(Language.TE_IN)
    assert type(stt).__name__ == "VendorTurnElevenLabsSTT"
    assert stt._settings.model == "scribe_v2_realtime"
    assert stt._settings.language == "tel"  # sent as language_code=tel


def test_stt_falls_back_to_soniox_without_elevenlabs_key(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.setenv("SONIOX_API_KEY", "test")
    stt = pipeline.make_stt(Language.HI_IN)
    assert type(stt).__name__ == "SonioxSTTService"
    assert stt._settings.language_hints == [Language.HI_IN, Language.TE_IN, Language.EN]


def test_demo_config_is_valid():
    assert load_config().config_version == 1


class FakeLLM:
    def __init__(self):
        self.pushed = []

    async def push_frame(self, frame, direction=FrameDirection.DOWNSTREAM):
        self.pushed.append((frame, direction))


async def call_set_language(language):
    results = []

    async def result_callback(result):
        results.append(result)

    llm = FakeLLM()
    params = SimpleNamespace(arguments={"language": language}, llm=llm, result_callback=result_callback)
    await pipeline.set_language(params)
    return llm.pushed, results


async def test_set_language_switches_tts_down_and_stt_up():
    pushed, results = await call_set_language("hindi")
    (tts, tts_dir), (stt, stt_dir) = pushed
    assert isinstance(tts, TTSUpdateSettingsFrame) and tts_dir == FrameDirection.DOWNSTREAM
    assert isinstance(stt, STTUpdateSettingsFrame) and stt_dir == FrameDirection.UPSTREAM
    assert tts.delta.language == stt.delta.language == Language.HI_IN
    assert results == [{"language": "hindi"}]


async def test_set_language_rejects_unknown_language():
    pushed, results = await call_set_language("tamil")
    assert pushed == [] and "error" in results[0]


async def test_scribe_partial_starts_the_turn_and_commit_ends_it(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")
    stt = pipeline.make_stt(Language.TE_IN)
    assert stt._commit_strategy == CommitStrategy.VAD  # ElevenLabs' server VAD decides where utterances end
    events = []

    async def broadcast_frame(frame_cls, **kwargs):
        events.append(frame_cls.__name__)

    async def push_frame(frame, direction=FrameDirection.DOWNSTREAM):
        events.append(type(frame).__name__)

    monkeypatch.setattr(stt, "broadcast_frame", broadcast_frame)
    monkeypatch.setattr(stt, "push_frame", push_frame)

    await stt._on_partial_transcript({"text": "నమస్"})
    await stt._on_partial_transcript({"text": "నమస్కారం"})
    await stt._on_committed_transcript({"text": "నమస్కారం."})
    assert events == [
        "ProposedUserStartedSpeakingFrame",  # once, on the first partial
        "InterimTranscriptionFrame",
        "InterimTranscriptionFrame",
        "TranscriptionFrame",
        "ProposedUserStoppedSpeakingFrame",  # after the transcript, so the turn ends with its text
    ]
