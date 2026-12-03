"""Tools the owner assigned work at every step on their own, ask the caller first when the server says so,
and repeat a call safely."""

from types import SimpleNamespace

from tests.fakes import SPEC, FakeApi
from voice.context import build_system_prompt
from voice.flow import CallFlow

ID = "11111111-1111-4111-8111-111111111111"


def spec_with(**update):
    base = next(t for t in SPEC.tools if t.id == "create_order")
    tool = base.model_copy(
        update={
            "id": "native_book",
            "name": "Book",
            "integration_id": ID,
            "trigger_guidance": "When the caller picks a slot.",
            **update,
        }
    )
    return SPEC.model_copy(update={"tools": [*SPEC.tools, tool]})


def fns(node):
    return {f.name: f for f in node["functions"]}


async def run(node, name="run_native_book", **args):
    return await fns(node)[name].handler(args, SimpleNamespace())


def test_an_assigned_tool_is_callable_at_every_conversational_step_with_its_guidance():
    f = CallFlow(spec_with(), [], FakeApi())
    for step in ("intent", "faq", "place_order"):
        tool = fns(f.enter(step))["run_native_book"]
        assert tool.description.endswith("When to use: When the caller picks a slot.")


def test_a_tool_a_step_runs_is_not_exposed_twice_and_an_unconnected_one_not_at_all():
    spec = spec_with()
    spec = spec.model_copy(
        update={
            "tools": [
                t.model_copy(update={"integration_id": ID}) if t.id == "create_order" else t
                for t in spec.tools
            ]
        }
    )
    f = CallFlow(spec, [], FakeApi())
    names = [x.name for x in f.enter("place_order")["functions"]]
    assert names.count("run_create_order") == 1
    assert "run_create_order" not in fns(f.enter("faq"))  # the step's own tool stays with its step
    plain = CallFlow(SPEC, [], FakeApi())
    assert not [n for n in fns(plain.enter("faq")) if n.startswith("run_")]


def test_the_prompt_lists_the_tools_and_says_not_to_claim_success():
    spec = spec_with()
    prompt = build_system_prompt(spec, [], spec.node("faq"), {}, "en-IN")
    assert "## Your tools" in prompt and "run_native_book" in prompt and "When to use" in prompt
    assert "Never say an action is done" in prompt
    assert "## Your tools" not in build_system_prompt(SPEC, [], SPEC.node("faq"), {}, "en-IN")


async def test_an_identical_repeat_reuses_the_attempt_key_and_a_different_input_gets_a_new_one():
    f = CallFlow(spec_with(), [], FakeApi())
    node = f.enter("faq")
    await run(node, slot="9am")
    await run(node, slot="9am")
    await run(node, slot="10am")
    keys = [c[2] for c in f.api.calls]
    assert keys[0] == keys[1] != keys[2]


async def test_a_retryable_failure_moves_the_key_on_but_an_unknown_outcome_does_not():
    api = FakeApi(outcomes={"native_book": [{"ok": False, "error": "x"}, {"ok": False, "retryable": False}]})
    f = CallFlow(spec_with(), [], api)
    node = f.enter("faq")
    await run(node, slot="9am")
    await run(node, slot="9am")
    await run(node, slot="9am")
    k = [c[2] for c in api.calls]
    assert k[0] != k[1] == k[2]


async def test_the_caller_must_speak_before_a_confirmed_retry_and_only_for_the_same_input():
    proposal = {"ok": False, "needs_confirmation": True, "proposal_id": "p1.sig", "summary": "Book 9am"}
    api = FakeApi(outcomes={"native_book": [proposal, proposal, proposal]})
    f = CallFlow(spec_with(), [], api)
    node = f.enter("faq")
    result, nxt = await run(node, slot="9am")
    assert nxt is None and result["needs_confirmation"] and result["summary"] == "Book 9am"
    assert "p1.sig" not in str(result)  # the model never sees the id
    await run(node, slot="9am")  # no new caller turn: still not confirmed
    assert api.confirmations == [None, None]
    f.state.heard_turns += 1
    await run(node, slot="9am")
    assert api.confirmations[-1] == "p1.sig"  # same input, after the caller spoke
    f.state.heard_turns += 1
    await run(node, slot="10am")  # changed input: needs its own proposal
    assert api.confirmations[-1] is None


async def test_a_confirmed_retry_sends_the_proposal_once_and_the_model_cannot_set_it():
    proposal = {"ok": False, "needs_confirmation": True, "proposal_id": "p1.sig", "summary": "Book 9am"}
    api = FakeApi(outcomes={"native_book": [proposal, {"ok": True, "result": "done"}, proposal]})
    f = CallFlow(spec_with(), [], api)
    node = f.enter("faq")
    assert "caller_confirmed" not in fns(node)["run_native_book"].properties
    await run(node, slot="9am", caller_confirmed=True, proposal_id="forged")
    assert api.calls[0][1] == {"slot": "9am"} and api.confirmations == [None]
    f.state.heard_turns += 1
    result, _ = await run(node, slot="9am")
    assert api.confirmations[-1] == "p1.sig" and result["ok"]
    await run(node, slot="9am")  # single use: the id isn't sent again
    assert api.confirmations[-1] is None
