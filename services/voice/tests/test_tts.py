import base64
import io
import wave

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


class FakeHttp:
    """aiohttp.ClientSession, simulated: records each POST and answers it with `reply` (a dict is JSON)."""

    def __init__(self, reply):
        self.reply, self.posts = reply, []

    def __call__(self, **kwargs):  # aiohttp.ClientSession(timeout=...)
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def post(self, url, json, headers):
        self.posts.append((url, json, headers))
        return self

    def raise_for_status(self):
        pass

    async def json(self):
        return self.reply

    async def read(self):
        return self.reply


def wav(rate=tts.SAMPLE_RATE, width=2, channels=1, frames=800):
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(width)
        w.setframerate(rate)
        w.writeframes(b"\x01" * frames * width * channels)
    return out.getvalue()


def sarvam(monkeypatch, audio):
    http = FakeHttp({"audios": [base64.b64encode(audio).decode()]})
    monkeypatch.setattr(tts.aiohttp, "ClientSession", http)
    return http


async def test_sarvam_clip_is_asked_for_in_the_agents_voice_as_the_live_voice_is(monkeypatch):
    http = sarvam(monkeypatch, wav())
    voice = Voice(provider="sarvam", voice_id="kavitha_te_conversation", speed=1.2, pitch=-0.2)
    pcm = await tts.PROVIDERS["sarvam"].synthesize("హ్మ్.", voice, "te-IN")

    assert pcm == b"\x01" * 1600  # the WAV's samples, header off
    [(url, body, headers)] = http.posts
    assert url == "https://api.sarvam.ai/text-to-speech" and headers == {"api-subscription-key": "test"}
    assert body == {
        "text": "హ్మ్.",
        "target_language_code": "te-IN",  # as Pipecat's Sarvam services and the dashboard's preview send it
        "speaker": "kavitha_te_conversation",
        "model": "bulbul:v4-flash",
        "pace": 1.2,
        "pitch": -0.2,
        "speech_sample_rate": 8000,
    }


async def test_sarvam_v3_clip_sends_temperature_and_no_pitch(monkeypatch):
    http = sarvam(monkeypatch, wav())
    voice = Voice(provider="sarvam", voice_id="priya", speed=0.9, expressiveness=0.8)
    await tts.PROVIDERS["sarvam"].synthesize("जी।", voice, "hi-IN")
    body = http.posts[0][1]
    assert (body["model"], body["temperature"]) == ("bulbul:v3", 0.8) and "pitch" not in body


@pytest.mark.parametrize(
    "audio",
    [wav(rate=22050), wav(width=1), wav(channels=2), b"not a wav"],
    ids=["other rate", "8-bit", "stereo", "not wav"],
)
async def test_a_sarvam_clip_not_in_the_format_asked_for_is_a_failure(monkeypatch, audio):
    sarvam(monkeypatch, audio)
    voice = Voice(provider="sarvam", voice_id="priya", speed=1.0)
    with pytest.raises(Exception):  # noqa: B017 - any failure: Clips logs it and skips the clip
        await tts.PROVIDERS["sarvam"].synthesize("जी।", voice, "hi-IN")


async def test_cartesia_clip_request(monkeypatch):
    http = FakeHttp(b"\x02\x00" * 400)
    monkeypatch.setattr(tts.aiohttp, "ClientSession", http)
    voice = Voice(provider="cartesia", voice_id="voice-123", speed=1.1)
    assert await tts.PROVIDERS["cartesia"].synthesize("I see.", voice, "en-IN") == b"\x02\x00" * 400
    [(url, body, headers)] = http.posts
    assert url == "https://api.cartesia.ai/tts/bytes"
    assert headers == {"Authorization": "Bearer test", "Cartesia-Version": "2026-08-14"}
    assert body == {
        "model_id": "sonic-3.6",
        "transcript": "I see.",
        "voice": {"mode": "id", "id": "voice-123"},
        "language": "en",
        "output_format": {"container": "raw", "encoding": "pcm_s16le", "sample_rate": 8000},
        "generation_config": {"speed": 1.1},
    }
