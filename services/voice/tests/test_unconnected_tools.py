"""A tool the owner never connected to an integration can't run: it is never offered, never promised."""

from tests.fakes import SPEC, FakeApi, unconnected
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.prompts import TOOL_MISSING_RULE, TOOL_PENDING_RULE
from voice.spec import Conversation


def disconnect(spec, *ids):
    tools = [t.model_copy(update={"integration_id": None}) if t.id in ids else t for t in spec.tools]
    return spec.model_copy(update={"tools": tools})


def prompt(spec, step, **kw):
    return build_system_prompt(spec, [], spec.node(step), {}, "en-IN", **kw)


def test_a_guided_tool_step_without_a_connection_offers_no_tool_and_says_it_isnt_set_up():
    spec = disconnect(SPEC, "create_order")
    flow = CallFlow(spec, [], FakeApi())
    config = flow.enter("place_order")
    assert "run_create_order" not in {x.name for x in config["functions"]}
    assert any(e["type"] == "tool" and not e["ok"] for e in flow.events)  # recorded as failed
    text = prompt(spec, "place_order", tool_pending="create_order")
    assert TOOL_MISSING_RULE in text and TOOL_PENDING_RULE.format(function="run_create_order") not in text
    assert spec.usable_tool("create_order") is None and SPEC.usable_tool("create_order")


def test_a_connected_tool_step_keeps_its_function_and_pending_rule():
    flow = CallFlow(SPEC, [], FakeApi())
    assert "run_create_order" in {x.name for x in flow.enter("place_order")["functions"]}
    assert TOOL_PENDING_RULE.format(function="run_create_order") in prompt(
        SPEC, "place_order", tool_pending="create_order"
    )


def open_flow(spec):
    conversation = Conversation(mode="open", end_uninterested=False)
    flow = CallFlow(spec.model_copy(update={"conversation": conversation}), [], FakeApi())
    return flow, flow.first_node()


def test_open_mode_offers_only_connected_tools_in_functions_and_prompt():
    flow, node = open_flow(disconnect(SPEC, "create_order"))
    names = {x.name for x in node["functions"]}
    assert "run_create_order" not in names and "run_get_price" in names
    text = build_system_prompt(flow.spec, [], flow.node(), {}, "en-IN")
    assert "run_create_order" not in text and "run_get_price" in text


def test_open_mode_with_nothing_connected_has_no_tool_functions_and_no_tool_tasks():
    flow, node = open_flow(unconnected(SPEC))
    assert not [x.name for x in node["functions"] if x.name.startswith("run_")]
    assert "run_" not in build_system_prompt(flow.spec, [], flow.node(), {}, "en-IN")
