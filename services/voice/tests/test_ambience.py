import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from voice import ambience
from voice.spec import parse_spec

FIXTURE = (
    Path(__file__).parents[3]
    / "packages"
    / "agent-config"
    / "fixtures"
    / "spec"
    / "valid"
    / "gas-support-telugu.json"
)


def spec_with(extra=None):
    spec = json.loads(FIXTURE.read_text("utf-8"))
    if extra is not None:
        spec["voice"]["ambience"] = extra
    return spec


def test_specs_parse_with_or_without_ambience_and_old_ones_stay_unchanged():
    old = parse_spec(spec_with())
    assert old.voice.ambience is None
    assert "ambience" not in old.model_dump(exclude_unset=True)["voice"]
    new = parse_spec(spec_with({"sound": "hotel", "volume": 0.1}))
    assert new.voice.ambience.sound == "hotel"


@pytest.mark.parametrize(
    "bad", [{"sound": "beach", "volume": 0.1}, {"sound": "hotel", "volume": 1.1}, {"sound": "hotel"}]
)
def test_bad_ambience_is_rejected(bad):
    with pytest.raises(Exception):  # noqa: B017
        parse_spec(spec_with(bad))


def test_no_ambience_no_mixer():
    assert ambience.make_ambience_mixer(None) is None


def test_the_mixer_gets_the_chosen_file_volume_and_loops():
    mixer = ambience.make_ambience_mixer(SimpleNamespace(sound="office", volume=0.2))
    assert mixer._volume == 0.2 and mixer._loop and mixer._current_sound == "office"
    assert list(mixer._sound_files.values())[0].endswith("office ambience.mp3")


def test_volume_is_clamped():
    high = ambience.make_ambience_mixer(SimpleNamespace(sound="quiet", volume=3))
    low = ambience.make_ambience_mixer(SimpleNamespace(sound="quiet", volume=-1))
    assert high._volume == 1.0 and low._volume == 0


def test_a_missing_file_or_unknown_sound_means_no_ambience(monkeypatch, tmp_path, caplog):
    monkeypatch.setenv("AMBIENCE_DIR", str(tmp_path))
    assert ambience.make_ambience_mixer(SimpleNamespace(sound="hotel", volume=0.1)) is None
    assert ambience.make_ambience_mixer(SimpleNamespace(sound="nope", volume=0.1)) is None


async def test_an_unreadable_file_leaves_the_mixer_silent_not_failing(tmp_path, monkeypatch):
    bad = tmp_path / "hotel ambience.mp3"
    bad.write_bytes(b"not audio")
    monkeypatch.setenv("AMBIENCE_DIR", str(tmp_path))
    mixer = ambience.make_ambience_mixer(SimpleNamespace(sound="hotel", volume=0.1))
    await mixer.start(8000)
    audio = b"\x01\x00" * 160
    assert await mixer.mix(audio) == audio


@pytest.mark.parametrize("rate", [8000, 16000])
async def test_a_bundled_file_decodes_at_the_transport_rate_and_mixes(rate):
    mixer = ambience.make_ambience_mixer(SimpleNamespace(sound="quiet", volume=0.5))
    await mixer.start(rate)
    sound = mixer._sounds["quiet"]
    assert len(sound) > rate  # more than a second of audio at this rate
    mixer._sound_pos = rate  # past the near-silent lead-in
    out = await mixer.mix(b"\x00\x00" * (rate // 50))
    assert len(out) == 2 * (rate // 50) and any(out)
    assert ambience._decode(Path(mixer._sound_files["quiet"]), rate) is sound  # cached, not decoded per call
