"""end_call at every step the caller can speak in: they can ask to hang up before the flow's ending. LLM,
voice and carriers are simulated."""

import asyncio
from types import SimpleNamespace

import pytest
from pipecat.frames.frames import LLMRunFrame
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.services.sarvam.llm import SarvamLLMService

from tests import test_voicelink
from tests.fakes import SPEC, FakeApi, FakeTransfer, with_handoff
from tests.test_flow import call, functions, said
from tests.test_scoped_tools import spec_with
from tests.test_vobiz import PhoneTTS, until
from voice import bot as bot_module
from voice.flow import CallFlow
from voice.llm import GemmaLLMService
from voice.pipeline import build_pipeline
from voice.prompts import DEFAULT_LINES

BYE = DEFAULT_LINES["call_ending"]["te-IN"]
link = test_voicelink.link  # the fixture


def flow(spec=SPEC, **api):
    return CallFlow(spec, [], FakeApi(**api))


def without_ending():
    nodes = [n for n in SPEC.workflow.nodes if n.type != "call_ending"]
    ids = {n.id for n in nodes}
    edges = [e for e in SPEC.workflow.edges if e.source in ids and e.target in ids]
    workflow = SPEC.workflow.model_copy(update={"nodes": nodes, "edges": edges})
    return SPEC.model_copy(update={"workflow": workflow})


@pytest.mark.parametrize("spec", [SPEC, without_ending()])
def test_every_step_the_caller_speaks_in_can_end_the_call(spec):
    for step in ("intent", "identify", "collect_order", "confirm", "faq", "tell_status", "complaint"):
        end = functions(flow(spec).enter(step))["end_call"]
        assert "wants to finish" in end.description and "“no”" in end.description


@pytest.mark.parametrize("step", ["fetch_status", "place_order"])
def test_a_step_whose_tool_is_still_pending_cannot_end_the_call(step):
    f = flow()
    assert "end_call" not in functions(f.enter(step)) and f.state.tool_pending


async def test_ending_from_the_intent_step_says_one_closing_then_ends_without_claiming_completion():
    f = flow()
    result, end = await call(f.first_node(), "end_call")

    assert result is None and said(end) == [BYE]  # the model said nothing: the goodbye is said for it
    assert end["pre_actions"][-1] == {"type": "end_conversation"} and end["functions"] == []
    assert f.state.ended and f.state.outcome is None  # the flow's end wasn't reached
    assert f.end("time_limit") is False and not [e for e in f.events if e["type"] == "ended"]


async def test_a_reply_that_already_said_goodbye_gets_no_second_one():
    f = flow()
    f.reply_spoke = lambda: True
    _, end = await call(f.enter("intent"), "end_call")
    assert end["pre_actions"] == [{"type": "end_conversation"}]


async def test_another_move_in_the_same_reply_cannot_undo_the_hang_up():
    f = flow()
    intent = f.enter("intent")
    _, end = await call(intent, "end_call")
    _, after = await call(intent, "branch_to_faq")
    assert after is end


async def test_no_hang_up_between_a_write_and_the_caller_hearing_its_result():
    f = flow(spec_with())
    node = f.enter("confirm")
    f.api.run_tool = slow = SlowTool()
    write = next(t for t in f.spec.tools if t.id == "create_order")
    running = asyncio.create_task(f._run(write, {}))
    await slow.started.wait()

    refused, stay = await call(node, "end_call")  # while it runs
    assert stay is None and refused["ended"] is False and not f.state.ended
    slow.release.set()
    await running
    refused, stay = await call(f.enter("tell_status"), "end_call")  # in the reply that tells the result
    assert stay is None and refused["ended"] is False and not f.state.ended

    f.emit("heard", text="cut the call")
    _, end = await call(f.enter("tell_status"), "end_call")
    assert f.state.ended and end["functions"] == []


class SlowTool:
    def __init__(self):
        self.started, self.release = asyncio.Event(), asyncio.Event()

    async def __call__(self, *args):
        self.started.set()
        await self.release.wait()
        return {"ok": True, "result": "booked"}


async def test_a_lookup_or_an_unconfirmed_write_does_not_block_hanging_up():
    proposal = {"ok": False, "needs_confirmation": True, "proposal_id": "p", "summary": "Order one"}
    f = flow(outcomes={"create_order": [proposal]})
    result, stay = await call(f.enter("place_order"), "run_create_order")

    assert result["needs_confirmation"] and f.state.tool_pending is None
    assert stay["name"] == "place_order" and stay["respond_immediately"]  # same step, now able to end
    _, end = await call(stay, "end_call")
    assert f.state.ended and end["functions"] == []


async def test_a_taken_slot_leaves_the_step_able_to_end_once_the_caller_answers():
    taken = {"ok": False, "retryable": False, "code": "slot_unavailable", "error": "Offer 5pm."}
    f = flow(outcomes={"create_order": [taken]})
    _, stay = await call(f.enter("place_order"), "run_create_order")
    assert {"run_create_order", "end_call"} <= set(functions(stay))
    assert (await call(stay, "end_call"))[0]["ended"] is False  # not before the caller heard the times
    f.emit("heard", text="no, cut the call")
    await call(stay, "end_call")
    assert f.state.ended


async def test_no_hang_up_while_a_transfer_is_under_way():
    transfer = FakeTransfer(delay=0.05)
    f = CallFlow(with_handoff(), [], FakeApi(), transfer)
    node = f.enter("intent")
    running = asyncio.create_task(f._transfer({"reason": "asked"}, SimpleNamespace()))
    await until(lambda: transfer.calls)
    refused, stay = await call(node, "end_call")
    assert stay is None and refused["ended"] is False
    await running
    assert f.state.outcome == "handoff"


@pytest.mark.parametrize("text", ["సరే అండి, ఉంటాను. ", ""])
async def test_on_voicelink_the_closing_is_played_once_then_the_socket_closes(link, monkeypatch, text):
    async def reply(self, context):
        await self._push_llm_text(text + "<|tool_call>call:end_call{}<tool_call|>")

    monkeypatch.setattr(SarvamLLMService, "_process_context", reply)

    def build(c, transport, **services):
        return build_pipeline(
            c, transport, stt=IdentityFilter(), llm=GemmaLLMService(api_key="test"), tts=PhoneTTS()
        )

    monkeypatch.setattr(bot_module, "build_pipeline", build)
    running, socket, dashboard, runs, _ = await link()
    await until(lambda: socket.events("media") and runs[0].flow.current_node)  # its functions are set
    await runs[0].worker.queue_frames([LLMRunFrame()])  # the caller asked to cut the call
    await asyncio.wait_for(running, 10)  # the agent's own end: the caller never hangs up

    spoken = [e["text"] for e in runs[0].call.events if e["type"] == "said"]
    assert spoken[1:] == [text.strip() or BYE]  # after the greeting: exactly one closing
    assert socket.closed is not None
    record = dashboard.ending()
    assert record["status"] == "ended" and record["outcome"] is None
    assert len([m for m, _ in dashboard.records if m == "PATCH"]) == 1
