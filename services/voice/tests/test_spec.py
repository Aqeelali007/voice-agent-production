import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from voice.spec import AgentSpec, parse_spec

FIXTURES = Path(__file__).parents[3] / "packages" / "agent-config" / "fixtures" / "spec"


def fixtures(kind):
    return [
        pytest.param(json.loads(p.read_text("utf-8")), id=p.stem)
        for p in sorted((FIXTURES / kind).glob("*.json"))
    ]


@pytest.mark.parametrize("spec", fixtures("valid"))
def test_accepts_the_same_valid_specs_as_the_dashboard(spec):
    assert parse_spec(spec).spec_version == 2


@pytest.mark.parametrize("spec", fixtures("invalid"))
def test_rejects_the_same_invalid_specs_as_the_dashboard(spec):
    with pytest.raises(ValidationError):
        parse_spec(spec)


def test_fixtures_exist():
    assert fixtures("valid") and fixtures("invalid")


def test_whole_numbers_are_accepted_where_the_dashboard_takes_any_number():
    spec = json.loads((FIXTURES / "valid" / "gas-support-telugu.json").read_text("utf-8"))
    spec["voice"] |= {"speed": 1, "pitch": 0}
    assert parse_spec(spec).voice.speed == 1


def test_helpers_find_steps_tools_and_connections():
    spec: AgentSpec = parse_spec(
        json.loads((FIXTURES / "valid" / "gas-support-telugu.json").read_text("utf-8"))
    )
    start = next(n for n in spec.workflow.nodes if n.type == "call_start")
    assert spec.node(start.id) is start
    assert len(spec.edges_from(start.id)) == 1
    assert spec.tool("get_price").name == "Get price"
    assert spec.tool("missing") is None


def gas_spec():
    return json.loads((FIXTURES / "valid" / "gas-support-telugu.json").read_text("utf-8"))


def test_speech_is_optional_and_its_defaults_apply_without_it():
    spec = gas_spec()
    speech = parse_spec(spec).effective_speech
    assert (speech.backchannel.enabled, speech.honorific, speech.pronunciations[0].word) == (
        True,
        "అండి",
        "LPG",
    )

    del spec["speech"]
    speech = parse_spec(spec).effective_speech
    assert speech.backchannel.model_dump() == {"enabled": False, "min_speech_secs": 3, "cooldown_secs": 8}
    assert (speech.match_caller_pace, speech.honorific, speech.pronunciations) == (True, None, [])


@pytest.mark.parametrize(
    "change",
    [
        lambda s: s["backchannel"].update(cooldown_secs=61),
        lambda s: s["backchannel"].update(min_speech_secs=1.5),
        lambda s: s["backchannel"].update(extra=1),
        lambda s: s.update(honorific="x" * 41),
        lambda s: s.update(honorific=" "),
        lambda s: s.update(pronunciations=[{"word": "a", "say_as": "b"}] * 51),
        lambda s: s.update(pronunciations=[{"word": "a", "say_as": "b" * 121}]),
        lambda s: s.update(pronunciations=[{"word": "a", "say_as": "b", "lang": "te"}]),
        lambda s: s.pop("match_caller_pace"),
        lambda s: s.update(style="warm"),
    ],
)
def test_speech_settings_out_of_range_or_unknown_are_rejected(change):
    spec = gas_spec()
    change(spec["speech"])
    with pytest.raises(ValidationError):
        parse_spec(spec)
