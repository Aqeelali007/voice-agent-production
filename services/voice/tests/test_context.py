import json
from pathlib import Path

from voice.config import AgentConfig
from voice.context import build_context
from voice.prompts import AI_DISCLOSURE_RULE, BUILT_IN_GUARDRAILS

FIXTURE = Path(__file__).parents[3] / "packages/agent-config/fixtures/valid/restaurant-booking-telugu.json"
CONFIG = AgentConfig.model_validate(json.loads(FIXTURE.read_text("utf-8")))
BIG = 1_000_000


def user(text):
    return {"role": "user", "content": text}


def assistant(text, **extra):
    return {"role": "assistant", "content": text, **extra}


def test_system_prompt_sections_in_fixed_order():
    system = build_context(CONFIG, [], BIG)[0]
    assert system["role"] == "system"
    parts = [
        BUILT_IN_GUARDRAILS[0],
        CONFIG.guardrails[0],
        AI_DISCLOSURE_RULE,
        CONFIG.system_prompt,
        CONFIG.knowledge,
        CONFIG.flow[0].instruction,
        CONFIG.flow[2].instruction,
    ]
    positions = [system["content"].index(p) for p in parts]
    assert positions == sorted(positions)


def test_system_prompt_names_the_agent_language():
    hindi = CONFIG.model_copy(update={"language": "hi-IN"})
    assert "spoken Telugu" in build_context(CONFIG, [], BIG)[0]["content"]
    assert "spoken Hindi" in build_context(hindi, [], BIG)[0]["content"]


def test_empty_knowledge_and_flow_are_stated_not_left_blank():
    config = CONFIG.model_copy(update={"knowledge": "", "flow": []})
    content = build_context(config, [], BIG)[0]["content"]
    assert "No company documents" in content
    assert "## Call flow" not in content


def test_history_kept_in_order_when_it_fits():
    history = [user("hi"), assistant("hello"), user("table for two")]
    assert build_context(CONFIG, history, BIG)[1:] == history


def test_trims_oldest_turns_but_keeps_system_and_latest_user_turn():
    history = [user("a" * 100), assistant("b" * 100), user("c" * 100), assistant("d" * 100), user("latest")]
    system_len = len(build_context(CONFIG, [], BIG)[0]["content"])
    messages = build_context(CONFIG, history, system_len + 210)
    assert messages[0]["role"] == "system"
    assert messages[1:] == history[2:]


def test_latest_user_turn_survives_even_over_budget():
    history = [user("old"), assistant("reply"), user("x" * 500)]
    messages = build_context(CONFIG, history, 10)
    assert messages[0]["role"] == "system"
    assert messages[1:] == [history[-1]]


def test_trimmed_history_never_starts_with_an_orphan_tool_result():
    call = {"id": "c1", "type": "function", "function": {"name": "set_language", "arguments": "{}"}}
    history = [
        user("x" * 300),
        assistant(None, tool_calls=[call]),
        {"role": "tool", "tool_call_id": "c1", "content": '{"language": "hindi"}'},
        assistant("y" * 50),
        user("latest"),
    ]
    system_len = len(build_context(CONFIG, [], BIG)[0]["content"])
    messages = build_context(CONFIG, history, system_len + 120)
    assert messages[1] == user("latest")


def test_interrupted_assistant_turn_keeps_only_spoken_text():
    history = [user("hi"), assistant("Hello and welcome to Spice Garden!", spoken="Hello and"), user("wait")]
    messages = build_context(CONFIG, history, BIG)
    assert messages[2] == {"role": "assistant", "content": "Hello and"}


def test_does_not_mutate_history():
    history = [assistant("full", spoken="fu"), user("hi")]
    build_context(CONFIG, history, BIG)
    assert history[0] == assistant("full", spoken="fu")
