"""A loose integration tool is offered only near steps that use its integration; read and write outcomes get
their own rule; steps never run ahead of the flow or invent an outcome; an approved read-back jumps to the
write step. Stubs only: no vendor is called."""

from types import SimpleNamespace

from tests.fakes import SPEC, FakeApi, unconnected
from voice.context import FORWARD_RULE, NO_INVENTED_OUTCOME_RULE, build_system_prompt
from voice.flow import CallFlow
from voice.prompts import APPROVAL_RULE, TOOL_OUTCOME_RULE, TOOL_PENDING_RULE, TOOL_READ_RULE

ID = "11111111-1111-4111-8111-111111111111"
JUMP = "go_to_place_order"


def spec_with(calendar_steps=True):
    """get_price is the flow's read step, create_order its write step, native_find a loose lookup."""
    tools = []
    for t in SPEC.tools:
        if calendar_steps and t.id == "get_price":
            t = t.model_copy(update={"integration_id": ID, "idempotency_mode": "safe_read"})
        elif calendar_steps and t.id == "create_order":
            t = t.model_copy(update={"integration_id": ID, "action_id": "create_event"})
        tools.append(t)
    loose = next(t for t in SPEC.tools if t.id == "create_order").model_copy(
        update={"id": "native_find", "name": "Find", "integration_id": ID, "action_id": "find_free_slots"}
    )
    return SPEC.model_copy(update={"tools": [*tools, loose]})


def offered(spec, step):
    return {x.name for x in CallFlow(spec, [], FakeApi()).enter(step)["functions"]}


def prompt(spec, step, **kw):
    return build_system_prompt(spec, [], spec.node(step), {}, "en-IN", **kw)


def test_a_loose_tool_is_offered_only_at_its_integrations_steps_and_their_neighbours():
    spec = spec_with()
    for step in ("greet", "intent", "faq", "identify", "tell_status"):
        assert "run_native_find" not in offered(spec, step)
    for step in ("collect_order", "confirm"):  # next to the integration's tool steps
        assert "run_native_find" in offered(spec, step)
    assert "run_native_find" in offered(spec, "price")  # the integration's own tool steps too


def test_without_a_step_using_the_integration_the_tool_is_offered_everywhere():
    spec = spec_with(calendar_steps=False)
    for step in ("greet", "intent", "faq", "collect_order"):
        assert "run_native_find" in offered(spec, step)
        assert JUMP not in offered(spec, step)


def test_functions_without_an_integration_are_unchanged_by_scoping():
    assert not [n for n in offered(SPEC, "greet") if n.startswith(("run_", "go_to_"))]
    scoped = CallFlow(spec_with(), [], FakeApi()).global_functions()
    assert [f.name for f in scoped] == [f.name for f in CallFlow(SPEC, [], FakeApi()).global_functions()]


async def test_a_read_tool_leads_to_the_read_rule_and_a_write_to_the_write_rule():
    f = CallFlow(spec_with(), [], FakeApi())
    read = {x.name: x for x in f.enter("price")["functions"]}["run_get_price"]
    await read.handler({}, SimpleNamespace())
    assert f.state.tool_outcome and f.state.tool_read
    text = prompt(f.spec, "confirm", tool_outcome=True, tool_read=f.state.tool_read)
    assert TOOL_READ_RULE in text and TOOL_OUTCOME_RULE not in text
    write = {x.name: x for x in f.enter("place_order")["functions"]}["run_create_order"]
    await write.handler({}, SimpleNamespace())
    assert f.state.tool_outcome and not f.state.tool_read
    text = prompt(f.spec, "closing", tool_outcome=True, tool_read=f.state.tool_read)
    assert TOOL_OUTCOME_RULE in text and TOOL_READ_RULE not in text


def test_the_write_outcome_rule_says_done_only_on_ok_and_offers_listed_open_times():
    assert "only if the result says ok" in TOOL_OUTCOME_RULE and "open times" in TOOL_OUTCOME_RULE
    assert "Nothing has been booked" in TOOL_READ_RULE


def test_forward_and_no_invented_outcome_rules_sit_in_conversational_steps_not_tool_steps():
    plain = unconnected(spec_with(calendar_steps=False))
    for step in ("intent", "confirm", "collect_order"):
        text = prompt(plain, step)
        assert FORWARD_RULE in text and NO_INVENTED_OUTCOME_RULE in text and "approval" not in text
    tool_step = prompt(spec_with(), "place_order", tool_pending="create_order")
    assert FORWARD_RULE not in tool_step and NO_INVENTED_OUTCOME_RULE not in tool_step
    assert TOOL_PENDING_RULE.format(function="run_create_order") in tool_step


def test_the_jump_function_is_offered_only_in_the_scoped_steps_never_the_write_step_itself():
    spec = spec_with()
    for step in ("collect_order", "confirm"):  # adjacent to the integration's steps
        assert JUMP in offered(spec, step)
    for step in ("greet", "intent", "faq", "identify", "price", "place_order"):
        assert JUMP not in offered(spec, step)


def test_the_approval_rule_replaces_the_forward_rule_where_the_jump_is_offered():
    spec = spec_with()
    approval = APPROVAL_RULE.format(step="place_order", fields="{}", function=JUMP).split("{}")[0]
    for step in ("collect_order", "confirm"):
        text = prompt(spec, step)
        assert "reads them back in one short sentence and asks for a yes" in text
        assert f"call {JUMP} now" in text and FORWARD_RULE not in text and NO_INVENTED_OUTCOME_RULE in text
    assert "reads them back" not in prompt(spec, "intent") and approval


async def test_the_jump_only_moves_to_the_write_step_which_then_requires_its_tool():
    f = CallFlow(spec_with(), [], FakeApi())
    jump = {x.name: x for x in f.enter("confirm")["functions"]}[JUMP]
    result, node = await jump.handler({}, SimpleNamespace())
    assert result is None and node["name"] == "place_order"
    assert f.api.calls == [] and not f.state.collected  # nothing recorded or claimed
    assert f.state.tool_pending == "create_order"  # the pipeline then sets tool_choice "required"
    assert "run_create_order" in {x.name for x in node["functions"]}


async def test_a_slot_taken_failure_stays_to_offer_the_open_times_and_books_again_in_place():
    taken = {"ok": False, "retryable": False, "code": "slot_unavailable", "error": "Offer 5pm."}
    api = FakeApi(outcomes={"create_order": [taken, {"ok": True, "result": "booked"}]})
    f = CallFlow(spec_with(), [], api)
    node = f.enter("place_order")
    write = {x.name: x for x in node["functions"]}["run_create_order"]
    result, nxt = await write.handler({}, SimpleNamespace())
    assert result["error"] == "Offer 5pm." and nxt["name"] == "place_order"  # no fallback, no person
    assert f.state.tool_outcome and f.state.tool_pending is None  # free to speak, told by the outcome rule
    result, _ = await write.handler({"slot": "5pm"}, SimpleNamespace())
    assert result["result"] == "booked"
    # without the code, a failure still takes the step's fallback as before
    f = CallFlow(spec_with(), [], FakeApi(outcomes={"create_order": [{"ok": False, "retryable": False}]}))
    write = {x.name: x for x in f.enter("place_order")["functions"]}["run_create_order"]
    _, nxt = await write.handler({}, SimpleNamespace())
    assert nxt["name"] == "handoff"
