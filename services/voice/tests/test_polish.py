import random

import numpy as np
import pytest
from pipecat.processors.frame_processor import FrameProcessor

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeSTT, FakeTransport, FakeTTS
from voice.flow import CallFlow
from voice.pipeline import build_pipeline
from voice.polish import CEILING, VoicePolish
from voice.speech import _spoken
from voice.tts import SAMPLE_RATE

CEILING_INT = 29204  # -1 dBFS


def speechlike(seconds=2.0, seed=1):
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    x = 6000 * np.sin(2 * np.pi * 140 * t) + 3000 * np.sin(2 * np.pi * 900 * t) * np.sin(2 * np.pi * 3 * t)
    x += 2500 * rng.standard_normal(len(t)) * (np.sin(2 * np.pi * 5 * t) > 0.6)
    x[int(0.7 * SAMPLE_RATE) : int(1.0 * SAMPLE_RATE)] = 0  # a gap
    return np.clip(x, -32768, 32767).astype(np.int16)


def run(samples, chunks=None):
    polish, out, i = VoicePolish(), [], 0
    for n in chunks or [len(samples)]:
        out.append(np.frombuffer(polish._polish(samples[i : i + n].tobytes()), dtype=np.int16))
        i += n
    return np.concatenate(out)


def test_chunks_of_any_size_give_the_same_audio_as_the_whole():
    x = speechlike()
    rng, sizes = random.Random(3), []
    while sum(sizes) < len(x):
        sizes.append(rng.randint(80, 640))  # 10-80 ms
    diff = np.abs(run(x).astype(int) - run(x, sizes).astype(int))
    assert diff.max() <= 1


def test_nothing_goes_above_minus_1_dbfs():
    t = np.arange(2 * SAMPLE_RATE) / SAMPLE_RATE
    sweep = 32767 * np.sin(2 * np.pi * (50 * t + (3900 - 50) / 4 * t**2))  # 50 Hz to 3.9 kHz
    for x in (sweep, 32767 * np.sign(np.sin(2 * np.pi * 300 * t)), speechlike() * 4.0):
        assert np.abs(run(np.clip(x, -32768, 32767).astype(np.int16)).astype(int)).max() <= CEILING_INT
    assert CEILING <= CEILING_INT


def test_speech_at_voicelevel_s_level_leaves_near_minus_16_dbfs():
    # peaky like speech (Laplacian, syllable-rate bursts): the make-up gain must survive the compressor
    rng = np.random.default_rng(1)
    t = np.arange(4 * SAMPLE_RATE) / SAMPLE_RATE
    bursts = np.clip(np.sin(2 * np.pi * 4 * t), 0, None) ** 0.7
    x = np.convolve(rng.laplace(size=len(t)), np.ones(4) / 4, "same") * bursts
    active = np.repeat(bursts.reshape(-1, 80).mean(1) > 0.3, 80)

    def dbfs(a):
        return 20 * np.log10(np.sqrt(np.mean(a[active].astype(float) ** 2)) / 32768)

    x = (x * 32768 * 10 ** (-20 / 20) / np.sqrt(np.mean(x[active] ** 2))).astype(np.int16)
    assert abs(dbfs(run(x)) - -16) <= 1


def test_silence_stays_silence():
    assert not run(np.zeros(SAMPLE_RATE, dtype=np.int16)).any()


def test_a_50_hz_tone_is_strongly_attenuated():
    t = np.arange(SAMPLE_RATE) / SAMPLE_RATE

    def level(hz):  # quiet enough to stay clear of the compressor
        y = run((800 * np.sin(2 * np.pi * hz * t)).astype(np.int16))[SAMPLE_RATE // 2 :]
        return np.sqrt(np.mean(y.astype(float) ** 2))

    assert level(50) < 0.3 * level(1000)


def test_odd_length_audio_passes_untouched():
    assert VoicePolish()._polish(b"abc") == b"abc"


def test_the_exclamation_mark_is_said_as_a_full_stop():
    assert _spoken("Great! Done.", final=True)[0] == "Great. Done."


@pytest.mark.parametrize("polish", [True, False])
def test_the_pipeline_has_the_filter_only_when_the_voice_asks_for_it(polish):
    voice = SPEC.voice.model_copy(update={"polish": polish})
    call = CallFlow(SPEC.model_copy(update={"voice": voice}), [], FakeApi())
    built = build_pipeline(call, FakeTransport(), stt=FakeSTT(), llm=FakeLLM("Hi."), tts=FakeTTS())
    stages = [p for p in built.pipeline.processors if isinstance(p, FrameProcessor)]
    assert any(isinstance(p, VoicePolish) for p in stages) is polish


def test_matches_the_shared_fixture_the_dashboard_preview_is_checked_against():
    """apps/web/src/server/voice/polish.ts ports this DSP; change a constant and regenerate the fixture."""
    import json
    from pathlib import Path

    from voice.loudness import VoiceLevel

    path = Path(__file__).parents[3] / "packages/agent-config/fixtures/voice-polish.json"
    fixture = json.loads(path.read_text())
    x = np.array(fixture["input"], dtype=np.int16)
    level, polish = VoiceLevel(), VoicePolish()
    out = b"".join(polish._polish(level._adjust(x[i : i + 160].tobytes())) for i in range(0, len(x), 160))
    assert np.frombuffer(out, dtype=np.int16).tolist() == fixture["output"]
