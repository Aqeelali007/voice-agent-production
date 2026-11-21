import json

from tests.fakes import SPEC
from voice.context import TRUNCATION_MARKER, build_context, build_system_prompt, language_rules
from voice.pipeline import CONTEXT_BUDGET_CHARS
from voice.prompts import AI_DISCLOSURE_RULE, BUILT_IN_GUARDRAILS, NO_FACTS

BIG = 1_000_000
FACTS = [{"kind": "price", "subject": "19 kg commercial cylinder", "value": "Rs 1,850 including delivery"}]
SYSTEM = "## Rules\n- be kind"


def prompt(node="intent", collected=None, language="te-IN", spec=SPEC, facts=FACTS):
    return build_system_prompt(spec, facts, spec.node(node), collected or {}, language)


def user(text):
    return {"role": "user", "content": text}


def assistant(text, **extra):
    return {"role": "assistant", "content": text, **extra}


def context_size(messages):
    return sum(
        len(message.get("content") or "")
        + len(json.dumps(message["tool_calls"]))
        if message.get("tool_calls")
        else len(message.get("content") or "")
        for message in messages
    )


def test_system_prompt_sections_in_fixed_order():
    text = prompt(collected={"phone": "98480 12345"})
    parts = [
        BUILT_IN_GUARDRAILS[0],
        SPEC.guardrails[0],
        AI_DISCLOSURE_RULE,
        SPEC.agent.purpose,
        "spoken Telugu",
        "19 kg commercial cylinder: Rs 1,850 including delivery",
        "## When to hand over\n- Gas leak or safety risk: no one can take over now",
        "## A person\n",
        "## Now\n",
        "- phone: 98480 12345",
    ]
    positions = [text.index(p) for p in parts]
    assert positions == sorted(positions)


def test_the_step_task_follows_the_step():
    identify = prompt("identify")
    assert "Get these, one question at a time" in identify
    assert "- phone (phone, needed): Registered phone number" in identify
    assert "save_details" in identify

    status = prompt("fetch_status")
    assert "Call run_check_delivery_status now" in status

    intent = prompt("intent")
    assert "A delivery question, an order, a complaint or a general question" in intent
    assert "which of your functions fits" in intent

    assert "Answer only from the retrieved knowledge." in prompt("answer")


def test_without_facts_or_collected_details_it_says_so():
    text = prompt(facts=[])
    assert NO_FACTS in text
    assert "## The caller has given" not in text


def test_language_rules_follow_the_agent_policy():
    policy = SPEC.languages
    assert language_rules(SPEC, "te-IN") == [
        "If the caller starts in Indian English, call set_language first, then reply in it.",
        "If the caller switches to or asks for Indian English, call set_language first.",
        "Keep the English words callers use (brand names, numbers, technical terms) as they are.",
    ]
    fixed = SPEC.model_copy(
        update={
            "languages": policy.model_copy(
                update={"auto_detect": False, "allow_switching": False, "keep_english_terms": False}
            )
        }
    )
    assert language_rules(fixed, "te-IN") == [
        "Once the call has started, stay in Telugu even if the caller switches.",
        "Say things in Telugu even where callers would use an English word.",
    ]
    assert "spoken Indian English" in prompt(language="en-IN")


def test_history_kept_in_order_when_it_fits():
    history = [user("hi"), assistant("hello"), user("table for two")]
    assert build_context(SYSTEM, history, BIG)[1:] == history


def test_flows_own_system_and_developer_messages_are_dropped():
    history = [{"role": "developer", "content": "old task"}, user("hi"), {"role": "system", "content": "x"}]
    assert build_context(SYSTEM, history, BIG) == [{"role": "system", "content": SYSTEM}, user("hi")]


def test_trims_oldest_turns_but_keeps_system_and_latest_user_turn():
    history = [user("a" * 100), assistant("b" * 100), user("c" * 100), assistant("d" * 100), user("latest")]
    messages = build_context(SYSTEM, history, len(SYSTEM) + 210)
    assert messages[0]["role"] == "system"
    assert messages[1:] == history[2:]


def test_latest_user_turn_survives_even_over_budget():
    history = [user("old"), assistant("reply"), user("x" * 500)]
    messages = build_context(SYSTEM, history, 100)

    assert context_size(messages) <= 100
    assert messages[-1]["role"] == "user"
    assert TRUNCATION_MARKER in messages[-1]["content"]


def test_trimmed_history_never_starts_with_an_orphan_tool_result():
    call = {"id": "c1", "type": "function", "function": {"name": "set_language", "arguments": "{}"}}
    history = [
        user("x" * 300),
        assistant(None, tool_calls=[call]),
        {"role": "tool", "tool_call_id": "c1", "content": '{"language": "Hindi"}'},
        assistant("y" * 50),
        user("latest"),
    ]
    assert build_context(SYSTEM, history, len(SYSTEM) + 120)[1] == user("latest")


def test_interrupted_assistant_turn_keeps_only_spoken_text():
    history = [user("hi"), assistant("Hello and welcome to Lakshmi Gas!", spoken="Hello and"), user("wait")]
    assert build_context(SYSTEM, history, BIG)[2] == {"role": "assistant", "content": "Hello and"}


def test_does_not_mutate_history():
    history = [assistant("full", spoken="fu"), user("hi")]
    build_context(SYSTEM, history, BIG)
    assert history[0] == assistant("full", spoken="fu")


def test_runtime_context_budget_is_bounded_without_trimming_required_current_content():
    latest = user("the latest caller words must survive")
    system = build_system_prompt(
        SPEC,
        FACTS,
        SPEC.node("fetch_status"),
        {"phone": "98480 12345"},
        "te-IN",
    )
    history = [user("old " * CONTEXT_BUDGET_CHARS), assistant("old reply"), latest]

    messages = build_context(system, history, CONTEXT_BUDGET_CHARS)

    assert CONTEXT_BUDGET_CHARS <= 32_000
    assert messages[0] == {"role": "system", "content": system}
    assert "Call run_check_delivery_status now" in messages[0]["content"]
    assert messages[-1] == latest
    assert context_size(messages) <= CONTEXT_BUDGET_CHARS


def test_oversized_system_and_latest_user_are_truncated_inside_the_hard_budget():
    budget = 160
    current_node = "CURRENT-NODE: ask for the delivery address"
    system = f"rules {'r' * 300}\n\n## Now\n{current_node}\n\n## This reply\n{'q' * 300}"
    latest = user("LATEST-TURN: " + "u" * 300)

    messages = build_context(system, [user("old"), latest], budget)

    assert context_size(messages) <= budget
    assert messages[0]["role"] == "system"
    assert current_node in messages[0]["content"]
    assert TRUNCATION_MARKER in messages[0]["content"]
    assert messages[-1]["content"].startswith("LATEST-TURN:")
    assert TRUNCATION_MARKER in messages[-1]["content"]


def test_oversized_tool_messages_are_safely_truncated_without_orphaning_the_result():
    budget = 190
    call = {
        "id": "call-1",
        "type": "function",
        "function": {"name": "lookup_order", "arguments": '{"order_id":"' + "9" * 500 + '"}'},
    }
    history = [
        user("check my delivery"),
        assistant(None, tool_calls=[call]),
        {"role": "tool", "tool_call_id": "call-1", "content": '{"status":"' + "pending" * 100 + '"}'},
    ]

    messages = build_context(SYSTEM, history, budget)

    assert context_size(messages) <= budget
    assert messages[2]["role"] == "assistant"
    assert messages[2]["tool_calls"][0]["id"] == "call-1"
    assert messages[3]["role"] == "tool"
    assert messages[3]["tool_call_id"] == "call-1"
    assert TRUNCATION_MARKER in messages[2]["tool_calls"][0]["function"]["arguments"]
    assert TRUNCATION_MARKER in messages[3]["content"]
