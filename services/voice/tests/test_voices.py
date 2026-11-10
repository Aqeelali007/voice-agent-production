from voice.config import load_config
from voice.tts import PROVIDERS
from voice.voices import VOICES, voices_for


def test_catalogue_has_every_sarvam_voice_once():
    by_group = [v for v in VOICES if v.provider == "sarvam"]
    assert len(by_group) == 224 + 37
    assert len({(v.provider, v.voice_id) for v in VOICES}) == len(VOICES)
    assert all(v.provider in PROVIDERS and v.label and v.group for v in VOICES)


def test_v4_flash_ids_become_readable_labels_and_groups():
    voice = next(v for v in VOICES if v.voice_id == "kavitha_te_conversation")
    assert (voice.label, voice.group) == ("Kavitha · conversation", "Sarvam Bulbul v4-flash · Telugu")


def test_agent_language_voices_come_first_then_all_language_voices():
    voices = voices_for("te-IN")
    assert [v.voice_id for v in voices[:4]] == [
        "kavitha_te_conversation",
        "kavitha_te_narration",
        "pooja_te_conversation",
        "tarun_te_narration",
    ]
    assert {v.group for v in voices[4:41]} == {"Sarvam Bulbul v3 · all languages"}


def test_demo_agent_voice_is_in_the_catalogue():
    voice = load_config().voice
    assert any((v.provider, v.voice_id) == (voice.provider, voice.voice_id) for v in VOICES)
