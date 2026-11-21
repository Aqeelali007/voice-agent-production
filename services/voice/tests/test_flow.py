"""The call flow compiled from the gas-company spec, walked step by step with a simulated dashboard API."""

from types import SimpleNamespace

from tests.fakes import SPEC, FakeApi, with_handoff
from voice.flow import CallFlow

GREETING = SPEC.node("greet").say
SORRY = SPEC.node("tool_failed").say
THANKS = SPEC.node("closing").say


def flow(**api):
    return CallFlow(SPEC, [], FakeApi(**api))


def functions(node):
    return {f.name: f for f in node["functions"]}


async def call(node, name, **args):
    """Calls one of the node's functions the way Flows does: (result, next node)."""
    return await functions(node)[name].handler(args, SimpleNamespace())


def said(node):
    return [a["text"] for a in node["pre_actions"] if a["type"] == "tts_say"]


async def test_the_call_opens_with_the_greeting_then_waits_for_the_caller():
    first = flow().first_node()

    assert first["name"] == "intent"
    assert said(first) == [GREETING]
    assert first["respond_immediately"] is False
    assert first["task_messages"] == []  # the context builder writes the task
    assert {name: f.description for name, f in functions(first).items()} == {
        "branch_to_identify": "Call when: Caller asks about a delivery.",
        "branch_to_collect_order": "Call when: Caller wants to place an order.",
        "branch_to_complaint": "Call when: Caller has a complaint.",
        "branch_to_faq": "Call when: Anything else.",
    }


async def test_a_delivery_question_collects_the_phone_then_runs_the_status_tool():
    f = flow()
    result, identify = await call(f.first_node(), "branch_to_identify")
    assert result is None and identify["name"] == "identify" and identify["respond_immediately"]
    save = functions(identify)["save_details"]
    assert save.required == ["phone"]
    assert save.properties["phone"] == {"type": "string", "description": "Registered phone number (phone)"}

    result, fetch = await call(identify, "save_details", phone="98480 12345", order_id="")
    assert result == {"saved": ["phone"]}
    assert f.state.collected == {"phone": "98480 12345"}
    assert f.state.node == "fetch_status"
    tool = functions(fetch)["run_check_delivery_status"]
    assert tool.timeout_secs == 8 and tool.required == ["phone"]
    assert "fallback_to_tool_failed" in functions(fetch)

    result, tell = await call(fetch, "run_check_delivery_status", phone="98480 12345")
    assert result == {"result": '{"done": true}'}
    assert tell["name"] == "tell_status"
    assert f.api.calls == [("check_delivery_status", {"phone": "98480 12345"})]


async def test_a_failed_tool_says_sorry_and_ends_the_call():
    f = flow(outcomes={"check_delivery_status": [{"ok": False, "error": "timeout"}]})
    fetch = f.enter("fetch_status")

    result, nxt = await call(fetch, "run_check_delivery_status", phone="1")

    assert result == {"error": "timeout"}
    assert said(nxt) == [SORRY, THANKS]
    assert nxt["pre_actions"][-1] == {"type": "end_conversation"}
    assert f.state.outcome == "ended"


async def test_placing_an_order_retries_once_then_reaches_the_handoff_step_which_can_only_end():
    f = flow(outcomes={"create_order": [{"ok": False, "error": "busy"}, {"ok": False, "error": "busy"}]})
    place = f.enter("place_order")

    first, stay = await call(place, "run_create_order")
    assert first == {"error": "busy", "next": "Try once more."} and stay is None

    second, handoff = await call(place, "run_create_order")
    assert second == {"error": "busy"}
    # No handoff set up: nothing is said for it, the agent explains (voice/context.py) and can end the call.
    assert handoff["name"] == "handoff" and said(handoff) == [] and handoff["respond_immediately"]
    assert set(functions(handoff)) == {"end_call"} and f.state.outcome is None
    _, end = await call(handoff, "end_call")
    assert end["pre_actions"] == [{"type": "end_conversation"}] and f.state.outcome == "ended"


async def test_a_complaint_can_escalate_and_a_confirmation_can_go_back():
    f = CallFlow(with_handoff(), [], FakeApi())  # a person can take the call (else: test_handoff.py)
    complaint = f.enter("complaint")
    assert functions(complaint)["escalation_to_handoff"].description == "Call when Gas leak or safety risk."

    confirm = f.enter("confirm")
    assert set(functions(confirm)) == {"next_to_place_order", "fallback_to_collect_order"}
    assert (
        functions(confirm)["next_to_place_order"].description
        == "Call when the caller confirms everything is right."
    )
    _, back = await call(confirm, "fallback_to_collect_order")
    assert back["name"] == "collect_order"


async def test_a_step_with_max_retries_takes_its_way_out_once_they_run_out():
    nodes = [n.model_copy(update={"max_retries": 1}) if n.id == "confirm" else n for n in SPEC.workflow.nodes]
    spec = SPEC.model_copy(update={"workflow": SPEC.workflow.model_copy(update={"nodes": nodes})})
    f = CallFlow(spec, [], FakeApi())

    assert f.enter("confirm")["name"] == "confirm"
    assert f.enter("confirm")["name"] == "confirm"
    assert f.enter("confirm")["name"] == "collect_order"  # its fallback


async def test_every_step_offers_language_switching_but_search_only_with_documents():
    assert [g.name for g in flow().global_functions()] == ["set_language"]
    with_docs = SPEC.model_copy(
        update={"knowledge_sources": [{"document_id": "6f1c1d1e-0000-4000-8000-000000000001"}]}
    )
    f = CallFlow(with_docs, [], FakeApi(passages=[{"text": "Rs 1850"}]))
    search = next(g for g in f.global_functions() if g.name == "search_knowledge")
    assert await search.handler({"query": "price of 19 kg"}, SimpleNamespace()) == {
        "passages": [{"text": "Rs 1850"}]
    }


async def test_set_language_switches_the_call_as_detected():
    # The STT and TTS follow the call's state (voice/pipeline.py, LanguageSync; tests/test_language.py).
    f = flow()
    set_language = next(g for g in f.global_functions() if g.name == "set_language")
    assert set_language.properties["language"]["enum"] == ["Telugu", "Indian English"]

    assert await set_language.handler({"language": "Indian English"}, SimpleNamespace()) == {
        "language": "Indian English"
    }
    assert (f.state.language, f.state.detected_language, f.state.switches) == ("en-IN", "en-IN", 1)
    assert f.events[-1] == {
        "type": "language",
        "language": "Indian English",
        "code": "en-IN",
        "source": "detected",
    }

    # not one of this agent's
    assert "error" in await set_language.handler({"language": "Hindi"}, SimpleNamespace())
    assert f.state.language == "en-IN"


class RecordingWorker:
    """Stands in for the PipelineWorker: Flows queues frames on it; here they're kept to inspect, and the
    frames Flows watches for are reported as having reached the end of the pipeline at once."""

    def __init__(self):
        self.frames = []
        self.watched = ()
        self.reached = None

    def set_reached_downstream_filter(self, types):
        self.watched = types

    def event_handler(self, name):
        def register(handler):
            self.reached = handler
            return handler

        return register

    async def queue_frame(self, frame):
        self.frames.append(frame)
        if isinstance(frame, self.watched) and self.reached:
            await self.reached(self, frame)

    async def queue_frames(self, frames):
        for frame in frames:
            await self.queue_frame(frame)


async def test_pipecat_flows_accepts_the_compiled_nodes():
    from pipecat.flows import FlowManager
    from pipecat.frames.frames import LLMRunFrame, LLMSetToolsFrame, TTSSpeakFrame

    from tests.fakes import FakeLLM, FakeSTT, FakeTransport, FakeTTS
    from voice.pipeline import build_pipeline

    f = flow()
    built = build_pipeline(f, FakeTransport(), stt=FakeSTT(), llm=FakeLLM("ok"), tts=FakeTTS())
    worker = RecordingWorker()
    manager = FlowManager(
        llm=built.llm,
        context_aggregator=built.aggregators,
        worker=worker,
        global_functions=f.global_functions(),
    )

    await manager.initialize(f.first_node())

    assert manager.current_node == "intent"
    spoken = [frame.text for frame in worker.frames if isinstance(frame, TTSSpeakFrame)]
    assert spoken == [GREETING]
    tools = next(frame for frame in worker.frames if isinstance(frame, LLMSetToolsFrame)).tools
    assert sorted(t.name for t in tools.standard_tools) == [
        "branch_to_collect_order",
        "branch_to_complaint",
        "branch_to_faq",
        "branch_to_identify",
        "set_language",
    ]
    assert not any(isinstance(frame, LLMRunFrame) for frame in worker.frames)  # waits for the caller

    await manager.set_node_from_config(f.enter("identify"))
    assert manager.current_node == "identify"
    assert any(isinstance(frame, LLMRunFrame) for frame in worker.frames)  # asks for the details right away


async def test_the_call_reports_what_happens_as_it_happens():
    f = flow(
        outcomes={
            "check_delivery_status": [
                {"ok": True, "result": '{"done": true}'},
                {"ok": False, "error": "down"},
            ]
        }
    )
    seen = []
    f.on_event = seen.append

    _, identify = await call(f.first_node(), "branch_to_identify")
    _, fetch = await call(identify, "save_details", phone="98480 12345")
    await call(fetch, "run_check_delivery_status", phone="98480 12345")

    assert [(e["type"], e.get("id")) for e in seen] == [
        ("step", "intent"),
        ("step", "identify"),
        ("collected", None),
        ("step", "fetch_status"),
        ("tool", None),
        ("step", "tell_status"),
    ]
    assert seen[1] == {
        "type": "step",
        "id": "identify",
        "name": "Identify the customer",
        "kind": "customer_identification",
    }
    assert seen[2] == {"type": "collected", "fields": {"phone": "98480 12345"}}
    tool = seen[4]
    assert {k: v for k, v in tool.items() if k != "ms"} == {
        "type": "tool",
        "tool": "check_delivery_status",
        "name": "Check delivery status",
        "input": {"phone": "98480 12345"},
        "ok": True,
        "result": '{"done": true}',
    }
    assert isinstance(tool["ms"], int)
    assert f.events == seen

    seen.clear()
    await call(
        f.enter("fetch_status"), "run_check_delivery_status", phone="1"
    )  # fails: sorry, then the ending
    assert [(e["type"], e.get("id")) for e in seen] == [
        ("step", "fetch_status"),
        ("tool", None),
        ("step", "closing"),
        ("ended", None),
    ]
    assert seen[1]["error"] == "down" and seen[-1] == {"type": "ended", "outcome": "ended"}
