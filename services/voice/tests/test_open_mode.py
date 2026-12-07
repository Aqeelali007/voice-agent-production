"""The call record (every agent), open mode (one free conversation, writes held until a yes) and the
optional end for callers with no interest."""

import json
from types import SimpleNamespace

from tests.fakes import FIXTURE, SPEC, FakeApi
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.spec import Conversation, parse_spec

READ = {"idempotency_mode": "safe_read"}
ORDER = {"cylinder_size": "19kg", "quantity": 2, "address": "Plot 4"}
ASKS = {"ok": False, "needs_confirmation": True, "proposal_id": "p1", "summary": "A leak ticket"}


def spec_with(mode="open", end_uninterested=False):
    """The gas fixture in `mode` (None: no conversation key); get_price and check_delivery_status are reads,
    create_ticket asks the caller itself (the server holds it)."""
    updates = {
        "get_price": READ,
        "check_delivery_status": READ,
        "create_ticket": {"confirmation_mode": "caller_confirmation"},
    }
    conversation = Conversation(mode=mode, end_uninterested=end_uninterested) if mode else None
    return SPEC.model_copy(
        update={
            "conversation": conversation,
            "tools": [t.model_copy(update=updates.get(t.id, {})) for t in SPEC.tools],
        }
    )


def open_call(api=None, **kwargs):
    call = CallFlow(spec_with(**kwargs), [], api or FakeApi())
    return call, call.first_node()


def fns(node):
    return {f.name: f for f in node["functions"]}


async def call(node, name, **args):
    return await fns(node)[name].handler(args, SimpleNamespace())


def prompt(flow):
    return build_system_prompt(
        flow.spec,
        [],
        flow.node(),
        flow.state.collected,
        "en-IN",
        actions=flow.actions(),
        waiting=flow.state.waiting,
    )


# --- the spec ---


def test_an_old_spec_parses_without_a_conversation_and_stays_unchanged():
    data = json.loads(FIXTURE.read_text("utf-8"))
    spec = parse_spec(data)
    assert spec.conversation is None and not spec.open_mode and not spec.end_uninterested
    assert "conversation" not in spec.model_dump(exclude_unset=True)
    parsed = parse_spec({**data, "conversation": {"mode": "open", "end_uninterested": True}})
    assert parsed.open_mode and parsed.end_uninterested


# --- the call record (every mode) ---


async def test_the_record_says_nothing_was_done_then_the_action_then_the_wait():
    f = CallFlow(SPEC, [], FakeApi())
    node = f.enter("place_order")
    assert "Nothing has been booked, changed, cancelled or saved" in prompt(f)
    await call(node, "run_create_order", **ORDER)
    text = prompt(f)
    assert "Actions done:" in text and "(ok)" in text and "Nothing has been booked" not in text

    g = CallFlow(spec_with(mode=None), [], FakeApi(outcomes={"create_ticket": [ASKS]}))
    await call(g.enter("ticket"), "run_create_ticket", category="leak", details="x")
    assert "Waiting for the caller's yes" in prompt(g) and "A leak ticket" in prompt(g)


async def test_a_failed_write_is_recorded_as_failed_and_nothing_is_still_said_to_be_done():
    outcome = {"ok": False, "error": "no stock", "retryable": False}
    f = CallFlow(SPEC, [], FakeApi(outcomes={"create_order": [outcome]}))
    await call(f.enter("place_order"), "run_create_order", **ORDER)
    text = prompt(f)
    assert "no stock (failed)" in text and "Nothing has been booked" in text


# --- open mode ---


def test_open_mode_offers_everything_from_the_first_turn_after_the_greeting():
    f, node = open_call()
    names = set(fns(node))
    assert node["respond_immediately"] is False and node["pre_actions"][0]["type"] == "tts_say"
    assert {"save_details", "run_get_price", "run_create_order", "run_create_ticket", "end_call"} <= names
    assert not [n for n in names if n.startswith(("next_to", "branch_to", "go_to", "fallback_to"))]
    assert f.state.node == "conversation" and f.state.tool_pending is None
    assert [e["kind"] for e in f.events if e["type"] == "step"] == ["user_input"]
    assert "set_language" in {x.name for x in f.global_functions()}


async def test_save_details_takes_every_collection_field_and_later_values_win():
    f, node = open_call()
    save = fns(node)["save_details"]
    assert set(save.properties) >= {"phone", "order_id", "cylinder_size", "quantity", "address", "category"}
    assert save.required == []
    await call(node, "save_details", cylinder_size="14kg", phone="98480 12345")
    await call(node, "save_details", cylinder_size="19kg", bogus="x")
    assert f.state.collected == {"cylinder_size": "19kg", "phone": "98480 12345"}
    await call(node, "run_get_price", cylinder_size="19kg")  # a side question
    assert "cylinder_size: 19kg" in prompt(f) and f.state.node == "conversation"


async def test_a_read_runs_at_once_and_a_write_is_held_until_a_new_caller_turn():
    api = FakeApi()
    f, node = open_call(api)
    await call(node, "run_get_price", cylinder_size="19kg")
    assert [c[0] for c in api.calls] == ["get_price"]

    held, nxt = await call(node, "run_create_order", **ORDER)
    assert nxt is None and held["held"] and "Plot 4" in held["summary"]
    assert "Nothing has been done" in held["next"] and len(api.calls) == 1
    assert "Waiting for the caller's yes" in prompt(f)
    again, _ = await call(node, "run_create_order", **ORDER)  # no new caller turn: still held
    assert again["held"] and len(api.calls) == 1

    f.state.heard_turns += 1  # the caller said yes
    done, nxt = await call(node, "run_create_order", **ORDER)
    assert nxt is None and done["ok"] and [c[0] for c in api.calls] == ["get_price", "create_order"]
    text = prompt(f)
    assert "Waiting for the caller's yes" not in text and "Actions done:" in text
    assert f.state.tool_outcome and not f.state.tool_read and f.state.tool_pending is None
    tools = [e for e in f.events if e["type"] == "tool" and e["tool"] == "create_order"]
    assert [bool(e.get("needs_confirmation")) for e in tools] == [True, True, False]


async def test_changed_details_are_a_new_hold_and_the_old_yes_does_not_carry():
    api = FakeApi()
    f, node = open_call(api)
    await call(node, "run_create_order", **ORDER)
    f.state.heard_turns += 1
    held, _ = await call(node, "run_create_order", **{**ORDER, "quantity": 3})
    assert held["held"] and not api.calls
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_order", **{**ORDER, "quantity": 3})
    assert done["ok"] and api.calls[0][1]["quantity"] == 3


async def test_a_caller_confirmation_tool_is_not_held_twice():
    api = FakeApi(outcomes={"create_ticket": [ASKS]})
    f, node = open_call(api)
    first, _ = await call(node, "run_create_ticket", category="leak", details="x")
    assert first["needs_confirmation"] and "held" not in first and len(api.calls) == 1
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_ticket", category="leak", details="x")
    assert done["ok"] and api.confirmations == [None, "p1"]


async def test_end_call_ends_the_call_in_open_mode_with_the_ended_outcome():
    f, node = open_call()
    f.reply_spoke = lambda: True
    _, final = await call(node, "end_call")
    assert f.state.ended and f.state.outcome == "ended"
    assert final["pre_actions"][-1]["type"] == "end_conversation"


def test_the_open_prompt_has_the_tasks_from_the_workflow_and_no_step_walking_rules():
    f, _ = open_call()
    text = prompt(f)
    assert "## Tasks" in text and "run_create_order" in text and "Needs:" in text
    assert "call end_call" in text and "call search_knowledge" in text
    for rule in ("NOT been done yet", "go_to_", "the flow may be behind"):
        assert rule not in text
    assert "free conversation" in text and "You're at the step" not in text


# --- no interest ---


def test_end_call_covers_no_interest_only_when_the_agent_says_so():
    def description(spec):
        return fns(CallFlow(spec, [], FakeApi()).enter("intent"))["end_call"].description

    assert "isn't interested in anything the business offers" in description(spec_with("guided", True))
    off = description(spec_with("guided", False))
    assert "isn't interested in anything" not in off and "first mention once what else" in off
    assert description(SPEC) == off  # an old agent: the same as switched off
    assert "clearly wants to finish" in off and "plain “no” to one question" in off


# --- one read-back, the closing, nothing after the end ---


def test_open_mode_never_asks_for_a_yes_before_the_call_and_the_guidance_has_no_confirmation_step():
    from voice.prompts import HELD_NEXT, OPEN_NOW

    assert "never ask for a yes first" in OPEN_NOW and "the one read-back" in OPEN_NOW
    assert "anything else" in OPEN_NOW and "the only time you ask" in HELD_NEXT
    f, _ = open_call()
    confirm = next(n for n in f.spec.workflow.nodes if n.type == "confirmation")
    text = prompt(f)
    assert confirm.name not in text and (not confirm.instructions or confirm.instructions[:40] not in text)


def test_open_mode_without_a_closing_step_still_gets_the_closing_in_the_active_language():
    from voice.context import open_tasks
    from voice.prompts import DEFAULT_LINES

    spec = spec_with()
    nodes = [n for n in spec.workflow.nodes if n.type != "call_ending"]
    bare = spec.model_copy(update={"workflow": spec.workflow.model_copy(update={"nodes": nodes})})
    line = open_tasks(bare, "te-IN")[-1]
    assert "Telugu" in line and DEFAULT_LINES["call_ending"]["te-IN"] in line and "end_call" in line


async def test_a_caller_turn_after_the_call_ended_gets_no_new_reply():
    from pipecat.frames.frames import LLMContextFrame
    from pipecat.processors.aggregators.llm_context import LLMContext
    from pipecat.tests.utils import run_test

    from voice.pipeline import ContextBuilder

    f, _ = open_call()
    context = LLMContext([{"role": "user", "content": "bye"}])
    f.end("ended")  # end_call ran; the goodbye is still playing when the caller says "bye"
    down, _ = await run_test(ContextBuilder(f), frames_to_send=[LLMContextFrame(context)])
    assert not [x for x in down if isinstance(x, LLMContextFrame)]


# --- roles in open mode ---

ROLES = {"create_order": "request", "create_ticket": "offer", "check_delivery_status": "record"}
TICKET = {"category": "leak", "details": "x"}


def roles_call(api=None, roles=ROLES):
    spec = spec_with()
    spec = spec.model_copy(
        update={
            "tools": [
                t.model_copy(
                    update={"role": roles.get(t.id), "confirmation_mode": None}
                    if t.id == "create_ticket"
                    else {"role": roles.get(t.id)}
                )
                for t in spec.tools
            ]
        }
    )
    flow = CallFlow(spec, [], api or FakeApi())
    return flow, flow.first_node()


def test_tool_role_defaults_by_action_and_agrees_with_the_shared_fixture():
    from pathlib import Path

    from voice.spec import tool_role

    tool = SPEC.tools[0]
    cases = [("send_template", "offer"), ("append_lead", "record"), ("create_lead", "record")]
    cases += [("update_lead", "record"), ("create_event", "request"), (None, "request")]
    for action, role in cases:
        assert tool_role(tool.model_copy(update={"action_id": action, "role": None})) == role
    assert tool_role(tool.model_copy(update={"action_id": "send_template", "role": "request"})) == "request"
    path = Path(__file__).parents[3] / "packages/agent-config/fixtures/tool-roles.json"
    if not path.exists():
        import pytest

        pytest.skip("packages/agent-config/fixtures/tool-roles.json is not there yet")
    for row in json.loads(path.read_text("utf-8")):
        assert tool_role(tool.model_copy(update={"action_id": row["action_id"], "role": None})) == row["role"]


async def test_a_record_tool_is_not_in_the_functions_the_tools_or_the_tasks():
    f, node = roles_call()
    assert "run_check_delivery_status" not in fns(node) and "run_create_order" in fns(node)
    assert "check_delivery_status" not in prompt(f)
    g = CallFlow(SPEC, [], FakeApi())  # guided mode keeps it
    assert "run_check_delivery_status" in {x.name for x in g.enter("fetch_status")["functions"]}


async def test_an_offer_is_made_once_after_a_request_its_hold_is_the_offer_and_a_yes_runs_it():
    api = FakeApi()
    f, node = roles_call(api)
    assert "Extra" in fns(node)["run_create_ticket"].description
    await call(node, "run_create_order", **ORDER)
    f.state.heard_turns += 1
    await call(node, "run_create_order", **ORDER)  # yes: the request runs
    held, _ = await call(node, "run_create_ticket", **TICKET)  # the offer
    assert (
        held["held"]
        and "one short question" in held["next"]
        and f.offers() == [("Create support ticket", "asked")]
    )
    assert "Offered: Create support ticket (asked)" in prompt_with_offers(f)
    f.state.heard_turns += 1  # yes
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"] and [c[0] for c in api.calls] == ["create_order", "create_ticket"]
    assert "Done: Create support ticket" in prompt_with_offers(f)


async def test_a_declined_offer_is_dropped_and_still_runs_when_the_caller_asks():
    api = FakeApi()
    f, node = roles_call(api)
    await call(node, "run_create_order", **ORDER)
    f.state.heard_turns += 1
    await call(node, "run_create_order", **ORDER)
    await call(node, "run_create_ticket", **TICKET)
    f.state.heard_turns += 2  # the caller said no, then talked of something else
    assert f.offers() == [("Create support ticket", "declined")] and f.state.waiting is None
    assert "Offered: Create support ticket (declined)" in prompt_with_offers(f)
    again, _ = await call(node, "run_create_ticket", **TICKET)  # the caller asks for it themselves
    assert again["held"] and "Nothing has been done" in again["next"] and len(api.calls) == 1
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"] and [c[0] for c in api.calls] == ["create_order", "create_ticket"]
    assert ("Create support ticket", "declined") in f.offers()


async def test_an_offer_the_caller_asks_for_works_anytime_without_being_tracked():
    api = FakeApi()
    f, node = roles_call(api)
    held, _ = await call(node, "run_create_ticket", **TICKET)  # no request done yet
    assert held["held"] and f.offers() == []
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"] and [c[0] for c in api.calls] == ["create_ticket"]


def prompt_with_offers(flow):
    return build_system_prompt(
        flow.spec, [], flow.node(), flow.state.collected, "en-IN", actions=flow.actions(),
        waiting=flow.state.waiting, offers=flow.offers(),
    )  # fmt: skip


def confirm_call(api):
    """The ticket (the offer) asks the caller itself, as send_template does."""
    flow, node = roles_call(api)
    spec = flow.spec.model_copy(
        update={
            "tools": [
                t.model_copy(update={"confirmation_mode": "caller_confirmation"})
                if t.id == "create_ticket"
                else t
                for t in flow.spec.tools
            ]
        }
    )
    flow = CallFlow(spec, [], api)
    return flow, flow.first_node()


async def request_done(f, node):
    await call(node, "run_create_order", **ORDER)
    f.state.heard_turns += 1
    await call(node, "run_create_order", **ORDER)


async def test_a_caller_confirmation_offer_is_tracked_and_a_yes_runs_it():
    api = FakeApi(outcomes={"create_ticket": [ASKS]})
    f, node = confirm_call(api)
    await request_done(f, node)
    first, _ = await call(node, "run_create_ticket", **TICKET)
    assert first["needs_confirmation"] and f.offers() == [("Create support ticket", "asked")]
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"] and api.confirmations[-1] == "p1" and f.offers() == [("Create support ticket", "done")]


async def test_a_declined_caller_confirmation_offer_is_not_reoffered_but_works_when_asked():
    api = FakeApi(outcomes={"create_ticket": [ASKS, ASKS]})
    f, node = confirm_call(api)
    await request_done(f, node)
    await call(node, "run_create_ticket", **TICKET)
    f.state.heard_turns += 2  # no, then something else
    assert f.offers() == [("Create support ticket", "declined")] and f.state.waiting is None
    again, _ = await call(node, "run_create_ticket", **TICKET)  # asked for by the caller
    assert again["needs_confirmation"] and f.offers() == [("Create support ticket", "declined")]
    f.state.heard_turns += 1
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"]


async def test_a_lookup_in_the_yes_turn_does_not_decline_the_offer():
    api = FakeApi()
    f, node = roles_call(api)
    await request_done(f, node)
    await call(node, "run_create_ticket", **TICKET)
    f.state.heard_turns += 1  # yes
    await call(node, "run_get_price", cylinder_size="19kg")
    await call(node, "run_create_order", **{**ORDER, "quantity": 5})  # another write: not proof of a no
    done, _ = await call(node, "run_create_ticket", **TICKET)
    assert done["ok"] and "create_ticket" in [c[0] for c in api.calls]


async def test_a_lookup_alone_does_not_open_the_door_to_offers():
    api = FakeApi()
    f, node = roles_call(api)
    await call(node, "run_get_price", cylinder_size="19kg")
    await call(node, "run_create_ticket", **TICKET)
    assert f.offers() == []
