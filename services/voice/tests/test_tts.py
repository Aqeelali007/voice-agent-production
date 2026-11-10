import pytest
from pipecat.transcriptions.language import Language
from pydantic import ValidationError

from tests.fakes import CONFIG
from voice import tts
from voice.bot import tts_for_call
from voice.config import VoiceRef


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "test")
    monkeypatch.setenv("CARTESIA_API_KEY", "test")


def make(provider, voice_id, speed=1.0):
    return tts.make_tts(VoiceRef(provider=provider, voice_id=voice_id), Language.TE_IN, speed)


def test_sarvam_v4_flash_voice_uses_its_model_with_pitch_and_speed():
    service = make("sarvam", "kavitha_te_conversation", 1.35)
    assert service._settings.model == "bulbul:v4-flash"
    assert (service._settings.pace, service._settings.pitch) == (1.35, -0.1)
    assert service._init_sample_rate == 22050


def test_sarvam_v3_voice_uses_v3_without_pitch():
    service = make("sarvam", "priya", 0.5)
    assert service._settings.model == "bulbul:v3"
    assert service._settings.pace == 0.5 and service._settings.pitch is None


def test_cartesia_speed_goes_in_its_generation_config():
    service = make("cartesia", "voice-123", 1.2)
    assert service._settings.voice == "voice-123" and service._settings.generation_config.speed == 1.2
    assert service._init_sample_rate == 8000


@pytest.mark.parametrize(
    ("provider", "voice_id", "speed"),
    [
        ("sarvam", "not_a_voice", 1.0),
        ("sarvam", "priya", 2.05),
        ("sarvam", "priya", 0.45),
        ("cartesia", "v", 1.6),
    ],
)
def test_unknown_voice_or_speed_outside_the_vendor_range_is_rejected(provider, voice_id, speed):
    with pytest.raises(ValueError):
        make(provider, voice_id, speed)


def test_vendor_without_speed_control_ignores_speed(monkeypatch):
    built = []
    fixed = tts.Provider(speed_range=None, build=lambda voice_id, language, speed: built.append(speed))
    monkeypatch.setitem(tts.PROVIDERS, "sarvam", fixed)
    make("sarvam", "any", 1.9)
    assert built == [tts.DEFAULT_SPEED]


def test_call_without_a_choice_uses_the_config_voice():
    service = tts_for_call(CONFIG, None)
    assert service._settings.voice == CONFIG.voice.voice_id and service._settings.pace == tts.DEFAULT_SPEED


def test_call_uses_the_voice_and_speed_picked_on_the_page():
    body = {"voice": {"provider": "sarvam", "voice_id": "tarun_te_narration"}, "speed": 1.15}
    service = tts_for_call(CONFIG, body)
    assert service._settings.voice == "tarun_te_narration" and service._settings.pace == 1.15


def test_malformed_choice_from_the_browser_is_rejected():
    with pytest.raises(ValidationError):
        tts_for_call(CONFIG, {"voice": {"provider": "elevenlabs", "voice_id": "x"}})
    with pytest.raises(ValidationError):
        tts_for_call(CONFIG, {"speed": "fast"})
