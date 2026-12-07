import pytest
from pipecat.transcriptions.language import Language

from voice import tts
from voice.spec import Voice


@pytest.fixture(autouse=True)
def keys(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "test")
    monkeypatch.setenv("CARTESIA_API_KEY", "test")


def make(provider, voice_id, speed=1.0, **settings):
    return tts.make_tts(Voice(provider=provider, voice_id=voice_id, speed=speed, **settings), Language.TE_IN)


def test_sarvam_v4_flash_voice_uses_its_model_with_the_agents_pitch_and_speed():
    service = make("sarvam", "kavitha_te_conversation", 1.35, pitch=-0.2)
    assert service._settings.model == "bulbul:v4-flash"
    assert (service._settings.pace, service._settings.pitch) == (1.35, -0.2)
    assert service._settings.temperature is None
    assert service._init_sample_rate == tts.SAMPLE_RATE == 8000  # Sarvam's own default would be 22.05 kHz


def test_sarvam_v3_voice_gets_expressiveness_as_temperature_and_no_pitch():
    service = make("sarvam", "priya", 0.5, expressiveness=0.8)
    assert service._settings.model == "bulbul:v3"
    assert service._settings.pace == 0.5 and service._settings.pitch is None
    assert service._settings.temperature == 0.8


def test_cartesia_speed_goes_in_its_generation_config():
    service = make("cartesia", "voice-123", 1.2)
    assert service._settings.voice == "voice-123" and service._settings.generation_config.speed == 1.2
    assert service._settings.generation_config.emotion == "neutral"  # a fixed calm delivery
    assert service._init_sample_rate == tts.SAMPLE_RATE


@pytest.mark.parametrize(
    ("provider", "voice_id", "speed"),
    [("sarvam", "not_a_voice", 1.0), ("cartesia", "v", 1.6), ("cartesia", "v", 0.55)],
)
def test_unknown_voice_or_speed_outside_the_vendor_range_is_rejected(provider, voice_id, speed):
    with pytest.raises(ValueError):
        make(provider, voice_id, speed)


async def test_text_mode_tts_is_silent_and_fully_configured():
    service = tts.TextOnlyTTS()
    assert (
        service._settings.model is None
        and service._settings.voice is None
        and service._settings.language is None
    )
    assert service._init_sample_rate == tts.SAMPLE_RATE
    [frame] = [f async for f in service.run_tts("Hello.", "c1")]
    assert (frame.sample_rate, frame.audio) == (tts.SAMPLE_RATE, bytes(160))  # 10 ms of silence at 8 kHz
