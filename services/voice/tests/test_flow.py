"""The call flow compiled from the gas-company spec, walked step by step with a simulated dashboard API."""

import uuid
from types import SimpleNamespace

from tests.fakes import SPEC, FakeApi, with_handoff
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.prompts import TOOL_MISSING_RULE, TOOL_OUTCOME_RULE, TOOL_PENDING_RULE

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
        "end_call": functions(first)["end_call"].description,  # tests/test_end_anytime.py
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
    [(tool_id, tool_input, attempt_key)] = f.api.calls
    assert (tool_id, tool_input) == ("check_delivery_status", {"phone": "98480 12345"})
    assert uuid.UUID(attempt_key)


async def test_a_tool_event_carries_the_execution_id_and_nothing_else_from_the_record():
    ok = {"ok": True, "result": "x", "execution_id": "e1", "idempotency_key": "k"}
    f = flow(outcomes={"check_delivery_status": [ok]})
    await call(f.enter("fetch_status"), "run_check_delivery_status", phone="1")

    [event] = [e for e in f.events if e["type"] == "tool"]
    assert event["execution"] == "e1" and "k" not in event.values() and "idempotency_key" not in event


async def test_a_failed_tool_says_sorry_then_the_ending_asks_if_there_is_more():
    f = flow(outcomes={"check_delivery_status": [{"ok": False, "error": "timeout"}]})
    fetch = f.enter("fetch_status")

    result, nxt = await call(fetch, "run_check_delivery_status", phone="1")

    assert result == {"error": "timeout"}  # never a "result": the model can't report success
    [event] = [e for e in f.events if e["type"] == "tool"]
    assert event["ok"] is False and event["error"] == "timeout" and "result" not in event
    assert said(nxt) == [SORRY] and nxt["respond_immediately"] and set(functions(nxt)) == {"end_call"}
    assert f.state.outcome is None  # not over until the caller is done
    _, end = await call(nxt, "end_call")
    assert end["pre_actions"] == [{"type": "end_conversation"}] and f.state.outcome == "ended"


async def test_placing_an_order_retries_once_then_reaches_the_handoff_step_which_can_only_end():
    f = flow(outcomes={"create_order": [{"ok": False, "error": "busy"}, {"ok": False, "error": "busy"}]})
    place = f.enter("place_order")

    first, stay = await call(place, "run_create_order")
    assert first == {"error": "busy", "next": "Try once more."} and stay is None
    first_attempt = f.api.calls[0][2]

    second, handoff = await call(place, "run_create_order")
    assert second == {"error": "busy"}
    assert f.api.calls[1][2] != first_attempt
    assert uuid.UUID(first_attempt) and uuid.UUID(f.api.calls[1][2])
    # No handoff set up: nothing is said for it, the agent explains (voice/context.py) and can end the call.
    assert handoff["name"] == "handoff" and said(handoff) == [] and handoff["respond_immediately"]
    assert set(functions(handoff)) == {"end_call"} and f.state.outcome is None
    _, end = await call(handoff, "end_call")
    assert end["pre_actions"] == [{"type": "end_conversation"}] and f.state.outcome == "ended"


async def test_a_tool_result_marked_not_retryable_goes_straight_to_fallback():
    f = flow(
        outcomes={
            "create_order": [
                {"ok": False, "error": "outcome unknown", "retryable": False}
            ]
        }
    )

    result, handoff = await call(f.enter("place_order"), "run_create_order")

    assert result == {"error": "outcome unknown"}
    assert handoff["name"] == "handoff"
    assert len(f.api.calls) == 1


async def test_a_native_application_key_write_does_not_retry_an_uncertain_failure():
    tools = [
        tool.model_copy(
            update={
                "connection_required": True,
                "confirmation_mode": "none",
                "idempotency_mode": "application_key",
            }
        )
        if tool.id == "create_order"
        else tool
        for tool in SPEC.tools
    ]
    spec = SPEC.model_copy(update={"tools": tools})
    f = CallFlow(
        spec,
        [],
        FakeApi(outcomes={"create_order": [{"ok": False, "error": "result unknown"}]}),
    )

    result, handoff = await call(f.enter("place_order"), "run_create_order")

    assert result == {"error": "result unknown"}
    assert handoff["name"] == "handoff"
    assert len(f.api.calls) == 1


async def test_a_safe_read_keeps_its_existing_retry_behavior():
    tools = [
        tool.model_copy(
            update={"connection_required": True, "idempotency_mode": "safe_read"}
        )
        if tool.id == "create_order"
        else tool
        for tool in SPEC.tools
    ]
    spec = SPEC.model_copy(update={"tools": tools})
    f = CallFlow(
        spec,
        [],
        FakeApi(
            outcomes={
                "create_order": [
                    {"ok": False, "error": "timeout"},
                    {"ok": False, "error": "timeout"},
                ]
            }
        ),
    )
    place = f.enter("place_order")

    first, stay = await call(place, "run_create_order")
    second, handoff = await call(place, "run_create_order")

    assert first == {"error": "timeout", "next": "Try once more."} and stay is None
    assert second == {"error": "timeout"} and handoff["name"] == "handoff"
    assert len(f.api.calls) == 2


async def test_a_complaint_can_escalate_and_a_confirmation_can_go_back():
    f = CallFlow(with_handoff(), [], FakeApi())  # a person can take the call (else: test_handoff.py)
    complaint = f.enter("complaint")
    assert functions(complaint)["escalation_to_handoff"].description == "Call when Gas leak or safety risk."

    confirm = f.enter("confirm")
    assert set(functions(confirm)) == {"next_to_place_order", "fallback_to_collect_order", "end_call"}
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
        "end_call",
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
    ]
    assert seen[1]["error"] == "down"


async def test_a_tools_trigger_guidance_reaches_the_model_in_its_description():
    tools = [
        t.model_copy(update={"trigger_guidance": "After the caller confirms, send the message."})
        if t.id == "create_order"
        else t
        for t in SPEC.tools
    ]
    f = CallFlow(SPEC.model_copy(update={"tools": tools}), [], FakeApi())
    description = functions(f.enter("place_order"))["run_create_order"].description
    assert description.endswith("When to use: After the caller confirms, send the message.")


async def test_a_tool_that_raises_is_recorded_with_a_reason_and_no_message():
    class Boom(FakeApi):
        async def run_tool(self, *args, **kwargs):
            raise KeyError("secret-token")

    f = CallFlow(SPEC, [], Boom())
    result, _ = await call(f.enter("fetch_status"), "run_check_delivery_status", phone="1")

    [event] = [e for e in f.events if e["type"] == "tool"]
    assert event["ok"] is False and event["error"] == "The tool failed (KeyError)."
    assert "secret" not in str(event) and result == {"error": event["error"]}


async def test_a_next_function_says_when_to_call_it_from_the_connections_condition():
    edge = next(e for e in SPEC.workflow.edges if e.kind == "next" and e.source == "tell_status")
    edges = [
        e.model_copy(update={"condition": "caller picks a slot"}) if e is edge else e
        for e in SPEC.workflow.edges
    ]
    spec = SPEC.model_copy(update={"workflow": SPEC.workflow.model_copy(update={"edges": edges})})
    offered = functions(CallFlow(spec, [], FakeApi()).enter(edge.source))
    description = offered[f"next_to_{edge.target}"].description
    assert description == "Call when caller picks a slot."


# --- telling the caller the result, and closing in the call's language ---


def prompt_at(f, node_id, **kwargs):
    chosen = bool(f.state.selected_language)
    return build_system_prompt(f.spec, [], f.spec.node(node_id), {}, f.state.language, chosen, **kwargs)


async def test_the_result_is_told_to_the_caller_before_the_flow_moves_on():
    f = flow()
    _, tell = await call(f.enter("fetch_status"), "run_check_delivery_status", phone="1")
    assert tell["respond_immediately"] and f.state.tool_outcome  # the next reply speaks, with the rule
    assert TOOL_OUTCOME_RULE in prompt_at(f, "tell_status", tool_outcome=f.state.tool_outcome)
    assert TOOL_OUTCOME_RULE not in prompt_at(f, "tell_status")  # and only that one reply


async def test_a_tool_that_leads_to_the_ending_never_skips_to_goodbye():
    f = flow(outcomes={"check_delivery_status": [{"ok": True, "result": "booked"}]})

    def to_closing(e):
        hit = (e.source, e.kind) == ("fetch_status", "next")
        return e.model_copy(update={"target": "closing"}) if hit else e

    edges = [to_closing(e) for e in f.spec.workflow.edges]
    f.spec = f.spec.model_copy(update={"workflow": f.spec.workflow.model_copy(update={"edges": edges})})
    _, nxt = await call(f.enter("fetch_status"), "run_check_delivery_status", phone="1")
    assert nxt["name"] == "closing" and nxt["respond_immediately"]
    assert not [a for a in nxt["pre_actions"] if a["type"] == "end_conversation"]
    assert f.state.outcome is None and not [e for e in f.events if e["type"] == "ended"]
    task = prompt_at(f, "closing")
    assert "anything else" in task and "end_call" in task


async def test_the_closing_is_asked_for_in_the_active_language_not_the_stored_english():
    f = flow()
    f.state.detected_language = "hi-IN"
    task = prompt_at(f, "closing")
    assert "Hindi" in task and THANKS in task  # the stored line is only the meaning
    assert "never in another language than Hindi" in task


async def test_the_call_ends_only_after_the_closing_was_said_then_the_hang_up_is_queued_last():
    f = flow()
    closing = f.enter("closing")
    assert said(closing) == [] and not f.state.ended  # nothing is cut off: the agent speaks its own closing
    f.emit("said", text="Thank you!")  # the closing reaches the voice first
    _, end = await call(closing, "end_call")
    assert [e["type"] for e in f.events][-2:] == ["said", "ended"]
    assert end["pre_actions"] == [{"type": "end_conversation"}]  # no further speech after it


async def test_a_timed_tool_is_told_to_send_local_time_without_z_or_offset():
    properties = {"startAt": {}, "timeZone": {}}
    schema = SimpleNamespace(model_dump=lambda: {"properties": properties, "required": []})
    tool = SimpleNamespace(id="cal", description="Books.", trigger_guidance=None, input_schema=schema)
    description = flow()._tool_schema(tool, None, None).description
    assert "pass timeZone Asia/Kolkata and startAt/endAt as local time in Asia/Kolkata" in description
    assert "without Z or offset" in description


# --- a tool step never lets the model claim success before its tool has run ---


async def test_a_tool_step_is_pending_until_its_tool_ran_exactly_once_then_the_outcome_is_spoken():
    f = flow()
    identify = f.enter("identify")
    assert f.state.tool_pending is None  # a collecting step is free to talk
    _, fetch = await call(identify, "save_details", phone="98480 12345")  # straight into the tool step
    assert f.state.node == "fetch_status" and f.state.tool_pending == "check_delivery_status"
    assert f.api.calls == []  # the model's turn comes first; it can only call the tool
    assert TOOL_PENDING_RULE.format(function="run_check_delivery_status") in prompt_at(
        f, "fetch_status", tool_pending=f.state.tool_pending
    )
    _, tell = await call(fetch, "run_check_delivery_status", phone="98480 12345")
    assert len(f.api.calls) == 1 and f.state.tool_pending is None
    assert tell["name"] == "tell_status" and f.state.tool_outcome  # the result is told first, then on


async def test_a_failed_tool_clears_the_pending_state_and_is_told_not_hidden():
    f = flow(outcomes={"check_delivery_status": [{"ok": False, "retryable": False, "error": "down"}]})
    _, nxt = await call(f.enter("fetch_status"), "run_check_delivery_status", phone="1")
    assert f.state.tool_pending is None and f.state.tool_outcome and nxt["name"] != "fetch_status"
    assert [e["ok"] for e in f.events if e["type"] == "tool"] == [False]


async def test_a_tool_the_spec_lacks_is_a_failed_event_and_the_prompt_forbids_claiming_it_worked():
    f = flow()
    f.spec = f.spec.model_copy(update={"tools": [t for t in f.spec.tools if t.id != "check_delivery_status"]})
    f.enter("fetch_status")
    [event] = [e for e in f.events if e["type"] == "tool"]
    assert event["ok"] is False and event["error"]
    assert TOOL_MISSING_RULE in prompt_at(f, "fetch_status", tool_pending=f.state.tool_pending)
