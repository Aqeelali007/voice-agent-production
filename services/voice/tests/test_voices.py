from tests.fakes import SPEC
from voice.voices import SARVAM_MODEL_OF


def test_every_sarvam_voice_maps_to_its_model():
    assert len(SARVAM_MODEL_OF) == 224 + 37
    assert set(SARVAM_MODEL_OF.values()) == {"bulbul:v4-flash", "bulbul:v3"}
    assert SARVAM_MODEL_OF["kavitha_te_conversation"] == "bulbul:v4-flash"
    assert SARVAM_MODEL_OF["priya"] == "bulbul:v3"


def test_the_fixture_agents_voice_is_in_the_catalogue():
    assert SPEC.voice.voice_id in SARVAM_MODEL_OF
