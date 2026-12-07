import json
from pathlib import Path
from types import NoneType
from typing import get_args

import pytest
from pydantic import ValidationError

from voice.spec import AgentSpec, Tool, parse_spec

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


def test_the_prompt_is_optional_and_kept_word_for_word_apart_from_the_space_around_it():
    specs = {p.stem: json.loads(p.read_text("utf-8")) for p in (FIXTURES / "valid").glob("*.json")}
    for spec in specs.values():
        assert parse_spec(spec).prompt == spec.get("prompt")
        assert parse_spec(spec).model_dump(exclude_unset=True) == spec  # parsing adds no keys
    assert specs["minimal-receptionist-hindi"].get("prompt") is None
    longest = specs["prompt-longest"]["prompt"]
    assert len(longest) == 12_000
    assert parse_spec(specs["prompt-longest"] | {"prompt": f"\n {longest} \n"}).prompt == longest


def test_native_tool_policy_is_optional_and_does_not_change_legacy_shapes():
    legacy = {
        "id": "get_price",
        "name": "Get price",
        "description": "Returns the current price.",
        "input_schema": {"type": "object"},
        "integration_id": None,
    }
    spec = gas_spec()
    spec["tools"] = [legacy]
    assert parse_spec(spec).model_dump(exclude_unset=True)["tools"] == [legacy]

    native = legacy | {
        "action_id": "create_event",
        "connection_required": True,
        "trigger_guidance": "Use after the caller confirms the appointment details.",
        "confirmation_mode": "caller_confirmation",
        "idempotency_mode": "application_key",
        "risk": "medium",
    }
    spec["tools"] = [native]
    assert parse_spec(spec).model_dump(exclude_unset=True)["tools"] == [native]

    input_schema = Tool.model_json_schema(mode="validation")
    input_properties = input_schema["properties"]
    assert all(
        "default" not in property_schema or property_schema["default"] is not None
        for property_schema in input_properties.values()
    )
    for field in (
        "action_id",
        "connection_required",
        "trigger_guidance",
        "confirmation_mode",
        "idempotency_mode",
        "risk",
    ):
        model_field = Tool.model_fields[field]
        assert model_field.default is None
        assert NoneType in get_args(model_field.annotation)
        assert field not in input_schema["required"]
        assert input_properties[field].get("type") != "null"
        assert "default" not in input_properties[field]
        assert {"type": "null"} not in input_properties[field].get("anyOf", [])


def test_agent_spec_serialization_omits_unset_native_tool_policy_and_round_trips():
    model = parse_spec(gas_spec())
    dumped = model.model_dump(mode="json")

    assert (
        not {
            "action_id",
            "connection_required",
            "trigger_guidance",
            "confirmation_mode",
            "idempotency_mode",
            "risk",
        }
        & dumped["tools"][0].keys()
    )
    assert parse_spec(dumped) == model


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("action_id", "delete_everything"),
        ("action_id", None),
        ("connection_required", None),
        ("trigger_guidance", None),
        ("confirmation_mode", None),
        ("idempotency_mode", None),
        ("risk", None),
        ("confirmation_mode", "always"),
        ("idempotency_mode", "retry_blindly"),
        ("risk", "critical"),
    ],
)
def test_native_tool_policy_rejects_unknown_values(field, value):
    spec = gas_spec()
    spec["tools"][0][field] = value
    with pytest.raises(ValidationError):
        parse_spec(spec)


@pytest.mark.parametrize("field", ["url", "headers", "token", "secret", "method", "body", "unknown"])
def test_tool_rejects_provider_controls_and_secrets(field):
    spec = gas_spec()
    spec["tools"][0][field] = "untrusted"
    with pytest.raises(ValidationError):
        parse_spec(spec)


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
