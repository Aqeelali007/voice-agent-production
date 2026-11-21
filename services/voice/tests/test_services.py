from pipecat.services.elevenlabs.stt import CommitStrategy
from pipecat.transcriptions.language import Language

from voice import pipeline


def test_without_sonex_stt_prefers_elevenlabs_scribe_v2_realtime(monkeypatch):
    monkeypatch.delenv("SONEX_API_KEY", raising=False)
    monkeypatch.setenv("SONIOX_API_KEY", "test")
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test")
    stt = pipeline.make_stt(Language.TE_IN)
    assert type(stt).__name__ == "TurnCommitElevenLabsSTT"
    assert stt._commit_strategy == CommitStrategy.MANUAL  # the turn detector commits (test_turns.py)
    assert stt._settings.model == "scribe_v2_realtime"
    assert stt._settings.language == "tel"  # sent as language_code=tel


def test_soniox_listens_for_the_agents_languages_without_an_elevenlabs_key(monkeypatch):
    monkeypatch.delenv("SONEX_API_KEY", raising=False)
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.setenv("SONIOX_API_KEY", "test")
    stt = pipeline.make_stt(Language.HI_IN, [Language.TE_IN])
    assert type(stt).__name__ == "SonioxSTTService"
    assert stt._settings.language_hints == [Language.HI_IN, Language.TE_IN, Language.EN]
