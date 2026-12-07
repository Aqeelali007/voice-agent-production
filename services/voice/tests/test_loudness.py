import numpy as np
import pytest
from pipecat.frames.frames import LLMTextFrame, TTSAudioRawFrame
from pipecat.tests.utils import run_test

from voice.loudness import TARGET_DBFS, VoiceLevel

RATE = 24000


def tone(amplitude, ms=40, rate=RATE):
    t = np.arange(rate * ms // 1000) / rate
    return (amplitude * np.sin(2 * np.pi * 180 * t)).astype(np.int16).tobytes()


def audio(pcm, rate=RATE):
    return TTSAudioRawFrame(audio=pcm, sample_rate=rate, num_channels=1)


def dbfs(pcm):
    x = np.frombuffer(pcm, dtype=np.int16).astype(np.float64)
    return 20 * np.log10(np.sqrt(np.mean(x**2)) / 32768)


async def levelled(chunks, rate=RATE):
    down, _ = await run_test(VoiceLevel(), frames_to_send=[audio(c, rate) for c in chunks])
    return [f.audio for f in down if isinstance(f, TTSAudioRawFrame)]


@pytest.mark.parametrize("amplitude", [1500, 12000])
async def test_quiet_and_loud_voices_both_settle_at_the_target(amplitude):
    out = await levelled([tone(amplitude)] * 40)
    assert dbfs(out[0]) == pytest.approx(TARGET_DBFS, abs=1.5)  # the first words are already right
    assert dbfs(out[-1]) == pytest.approx(TARGET_DBFS, abs=1.0)


async def test_works_at_any_sample_rate():
    out = await levelled([tone(3000, rate=8000)] * 10, rate=8000)
    assert dbfs(out[-1]) == pytest.approx(TARGET_DBFS, abs=1.0)


async def test_silence_stays_silent_and_does_not_drag_the_level():
    silence = bytes(len(tone(1000)))
    out = await levelled([silence] * 20 + [tone(3000)] * 20)
    assert out[0] == silence
    assert dbfs(out[-1]) == pytest.approx(TARGET_DBFS, abs=1.0)


async def test_output_never_wraps_around():
    peak = (np.full(960, 32767, dtype=np.int16)).tobytes()
    out = await levelled([tone(400)] * 3 + [peak] * 3)  # the first chunks seed the top gain
    assert all(np.frombuffer(c, dtype=np.int16).min() >= 0 for c in out[3:])  # clipped, not wrapped


async def test_other_frames_pass_through_untouched():
    down, _ = await run_test(VoiceLevel(), frames_to_send=[LLMTextFrame("hello")])
    assert [f.text for f in down if isinstance(f, LLMTextFrame)] == ["hello"]
