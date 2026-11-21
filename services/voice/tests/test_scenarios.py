"""Scenario tests run the real flow and pipeline in text mode; the agent's LLM, the caller and the business's
systems are scripted, so nothing here calls an API."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.fakes import SPEC, FakeApi, FakeSimulator, ScriptedLLM
from voice import scenarios
from voice.scenarios import (
    ScenarioError,
    add_scenario_route,
    caller_messages,
    conversation,
    run_scenario,
    tool_outcome,
)

GREETING = SPEC.node("greet").say
SORRY = SPEC.node("tool_failed").say
THANKS = SPEC.node("closing").say
DELIVERY = SPEC.test_scenarios[0]


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(scenarios, "QUIET_SECS", 0.2)


def talk(result):
    return [(e["type"], e["text"]) for e in result["events"] if e["type"] in ("heard", "said")]


async def test_a_scenario_plays_the_real_flow_until_the_agent_ends_the_call():
    llm = ScriptedLLM(
        ("call", "branch_to_identify", {}),
        "Your registered phone number, please?",
        ("call", "save_details", {"phone": "98480 12345"}),
        ("call", "run_check_delivery_status", {"phone": "98480 12345"}),
    )
    caller = FakeSimulator(
        ["My cylinder hasn't come.", "98480 12345"], tool_outcome={"ok": False, "error": "down"}
    )

    result = await run_scenario(SPEC, [], FakeApi(), DELIVERY, caller, llm)

    assert "error" not in result and result["ended_by"] == "agent"
    assert talk(result) == [
        ("said", GREETING),
        ("heard", "My cylinder hasn't come."),
        ("said", "Your registered phone number, please?"),
        ("heard", "98480 12345"),
        ("said", SORRY),
        ("said", THANKS),
    ]
    steps = [e["id"] for e in result["events"] if e["type"] == "step"]
    assert steps == ["intent", "identify", "fetch_status", "closing"]
    tool = next(e for e in result["events"] if e["type"] == "tool")
    assert tool["ok"] is False and tool["error"] == "down"
    # Tools are simulated: the scenario's own system answered, nothing reached the dashboard's tool runner.
    assert caller.tools == [("check_delivery_status", {"phone": "98480 12345"})]
    # The caller heard the agent before each of its turns, and every LLM run had its step's prompt.
    assert caller.seen[0] == [{"who": "agent", "text": GREETING}]
    assert "You're at the step “Identify the customer”." in llm.contexts[1][0]["content"]


async def test_the_scenario_stops_when_the_caller_is_done():
    caller = FakeSimulator(["Hello?"])
    result = await run_scenario(SPEC, [], FakeApi(), DELIVERY, caller, ScriptedLLM("Hello! How can I help?"))
    assert result["ended_by"] == "caller"
    assert conversation(result["events"])[-1] == {"who": "agent", "text": "Hello! How can I help?"}
    assert caller.seen[-1][-1] == {"who": "agent", "text": "Hello! How can I help?"}


async def test_an_llm_error_stops_the_scenario_with_the_reason():
    result = await run_scenario(
        SPEC, [], FakeApi(), DELIVERY, FakeSimulator(["Hi"]), ScriptedLLM(RuntimeError("402"))
    )
    assert "402" in result["error"] and "ended_by" not in result


async def test_a_simulator_failure_stops_the_scenario_rather_than_passing_as_a_tool_failure():
    llm = ScriptedLLM(
        ("call", "branch_to_identify", {}),
        ("call", "save_details", {"phone": "98480 12345"}),
        ("call", "run_check_delivery_status", {"phone": "98480 12345"}),
    )
    caller = FakeSimulator(["Where is my cylinder?"], tool_outcome=ScenarioError("Sarvam answered 429."))
    result = await run_scenario(SPEC, [], FakeApi(), DELIVERY, caller, llm)
    assert result["error"] == "Sarvam answered 429."


def test_the_caller_answers_the_agent():
    assert caller_messages([]) == [{"role": "user", "content": "(The call connects.)"}]
    assert caller_messages(
        [{"who": "caller", "text": "Hello?"}, {"who": "agent", "text": "Hi, gas agency."}]
    ) == [
        {"role": "user", "content": "(The call connects.)"},
        {"role": "assistant", "content": "Hello?"},
        {"role": "user", "content": "Hi, gas agency."},
    ]
    assert caller_messages([{"who": "agent", "text": "Hi"}, {"who": "caller", "text": "Hello?"}])[-1] == {
        "role": "user",
        "content": "(The agent says nothing.)",
    }


def test_the_simulated_system_answers_like_the_runtime_api():
    assert tool_outcome('{"ok": true, "result": {"status": "out"}}') == {
        "ok": True,
        "status": 200,
        "result": '{"status": "out"}',
    }
    assert tool_outcome('```json\n{"ok": false, "error": "timeout"}\n```') == {
        "ok": False,
        "error": "timeout",
    }
    assert tool_outcome("Delivered today") == {"ok": True, "status": 200, "result": "Delivered today"}


def test_the_route_refuses_an_unsigned_session(monkeypatch):
    monkeypatch.setenv("RUNTIME_SECRET", "x" * 32)
    app = FastAPI()
    add_scenario_route(app)
    response = TestClient(app).post("/scenarios/run", json={"session": "forged.token", "scenario": 0})
    assert response.status_code == 401
