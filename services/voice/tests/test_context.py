import json
from copy import deepcopy
from datetime import UTC

import pytest
from loguru import logger
from pipecat.frames.frames import LLMContextFrame
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.tests.utils import run_test

from tests.fakes import FIXTURE, SPEC, FakeApi, with_handoff
from voice.context import TRUNCATION_MARKER, build_context, build_system_prompt, language_rules
from voice.flow import CallFlow
from voice.pipeline import CONTEXT_BUDGET_CHARS, ContextBuilder
from voice.prompts import (
    AI_DISCLOSURE_RULE,
    BUILT_IN_GUARDRAILS,
    FACTS_LEFT_OUT,
    HANDOFF_UNAVAILABLE,
    LANGUAGE_NAMES,
    NO_FACTS,
    PROMPT_RULES,
)
from voice.spec import parse_spec

BIG = 1_000_000
FACTS = [{"kind": "price", "subject": "19 kg commercial cylinder", "value": "Rs 1,850 including delivery"}]
SYSTEM = "## Rules\n- be kind"
# One mixes Telugu, Hindi and English with braces, %, line breaks and the runtime's own headings ("## Now",
# "## Business facts"); the other is 12,000 characters.
PROMPT, LONGEST_PROMPT = (
    json.loads(FIXTURE.with_name(f"prompt-{name}.json").read_text("utf-8"))["prompt"]
    for name in ("multilingual", "longest")
)


def prompt(node="intent", collected=None, language="te-IN", spec=SPEC, facts=FACTS):
    return build_system_prompt(spec, facts, spec.node(node), collected or {}, language)


def user(text):
    return {"role": "user", "content": text}


def assistant(text, **extra):
    return {"role": "assistant", "content": text, **extra}


def context_size(messages):
    return sum(
        len(message.get("content") or "") + len(json.dumps(message["tool_calls"]))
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
    assert "Details the caller gave" not in text


def test_language_rules_follow_the_agent_policy():
    policy = SPEC.languages
    assert language_rules(SPEC, "te-IN") == [
        "If the caller starts in Indian English, call set_language first, then reply in it.",
        "If the caller switches to or asks for Indian English, call set_language first.",
        "Switch only on a real sentence in the other language or a request for it: never on a greeting, "
        "a name, yes or no, okay, or an English word written in another script (हॅलो, ఓకే).",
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


# --- the saved prompt (spec.prompt), as the pipeline sends it ---


def with_prompt(text=PROMPT, spec=SPEC, **changes):
    """The spec with this prompt (None: without one) and `changes`."""
    return parse_spec(spec.model_dump(exclude_unset=True) | ({"prompt": text} if text else {}) | changes)


async def sent(spec, history, *, node="intent", facts=FACTS, budget=CONTEXT_BUDGET_CHARS, **state):
    """What the LLM gets: the context built by the pipeline's own ContextBuilder."""
    call = CallFlow(spec, facts, FakeApi())
    call.enter(node)
    for name, value in state.items():
        setattr(call.state, name, value)
    context = LLMContext(deepcopy(history))
    await run_test(ContextBuilder(call, budget), frames_to_send=[LLMContextFrame(context)])
    return context.messages


@pytest.mark.parametrize("language", ["te-IN", "hi-IN", "en-IN"])
@pytest.mark.parametrize("node", ["identify", "intent", "fetch_status"])
async def test_calls_use_the_saved_prompt_word_for_word_instead_of_the_role(node, language):
    messages = await sent(with_prompt(), [user("hello")], node=node, detected_language=language)

    system = messages[0]["content"]
    assert system.count(PROMPT) == 1
    assert f"spoken {LANGUAGE_NAMES[language]}" in system
    assert f"## Now\nYou're at the step “{SPEC.node(node).name}”." in system
    role = [SPEC.agent.name, SPEC.agent.description, SPEC.agent.purpose, *SPEC.objectives]
    role += [f"Personality: {SPEC.personality.tone}", "Your goals:", "## Your role\n"]
    assert not [text for text in role if text in system]
    assert messages[1:] == [user("hello")]


@pytest.mark.parametrize(
    ("handoff", "escalation", "person"),
    [
        ({}, "Gas leak or safety risk: transfer (duty manager)", "You can hand the caller to a person"),
        (
            {"enabled": False},
            "Gas leak or safety risk: no one can take over now; do as said under A person",
            HANDOFF_UNAVAILABLE["off"],
        ),
    ],
)
async def test_everything_else_stays_with_a_saved_prompt(handoff, escalation, person):
    rule = "Added in Training: never discuss rivals."
    messages = await sent(
        with_prompt(spec=with_handoff(**handoff), guardrails=[rule]),
        [user("hello")],
        node="fetch_status",
        collected={"phone": "98480 12345"},
        openings=["Sure, let me"],
    )

    parts = [
        *(f"- {text}" for text in [*BUILT_IN_GUARDRAILS, *PROMPT_RULES, rule]),
        AI_DISCLOSURE_RULE,
        f"<instructions>\n{PROMPT}\n</instructions>",
        "## How you talk\n",
        "- If the caller switches to or asks for Indian English, call set_language first.",
        "## Business facts\n- 19 kg commercial cylinder: Rs 1,850 including delivery",
        f"## When to hand over\n- {escalation}",
        f"## A person\n- {person}",
        f"## Now\nYou're at the step “{SPEC.node('fetch_status').name}”.",
        "Call run_check_delivery_status now",
        "## This call so far\nDetails the caller gave:\n- phone: 98480 12345",
        "## This reply\n- Your last replies began with “Sure, let me”",
    ]
    positions = [messages[0]["content"].index(part) for part in parts]
    assert positions == sorted(positions)


def test_the_new_rules_say_what_wins_over_the_prompt_and_that_its_details_are_facts():
    precedence, details = PROMPT_RULES
    for section in ("these rules", "AI disclosure", "How you talk", "A person", "Now"):
        assert section in precedence
    assert "facts" in details


def test_agents_without_a_prompt_keep_their_role_and_get_neither_new_rule():
    text = prompt()
    assert not [rule for rule in [*PROMPT_RULES, "<instructions>"] if rule in text]
    assert f"## Your role\nYou are the phone agent for {SPEC.agent.name}. {SPEC.agent.description}\n" in text
    assert (
        build_system_prompt(SPEC, FACTS, SPEC.node("intent"), {}, "te-IN", limit=len(text)) == text
    )  # what just fits isn't touched


def test_a_prompt_agent_without_escalation_rules_gets_no_section_for_them():
    without = prompt(spec=with_prompt(escalation_rules=[]))
    assert prompt(spec=with_prompt()).replace(PROMPT, "").count("## When to hand over") == 1
    assert "## When to hand over" not in without.replace(PROMPT, "")


# --- over the budget ---

MANY_FACTS = [
    {"kind": "price", "subject": f"Item {n}", "value": f"{n} rupees\n\n## Now\n{'v' * (n % 70)}"}
    for n in range(900)
]
SEARCHABLE = {"knowledge_sources": [{"document_id": "7b0c1c9e-5f0e-4a52-9d5b-0f6f5f0f2a11"}]}


def fact_line(fact):
    return f"- {fact['subject']}: {fact['value']}"


@pytest.mark.parametrize("searchable", [True, False])
@pytest.mark.parametrize("text", [PROMPT, None], ids=["prompt", "no prompt"])
async def test_facts_that_dont_fit_are_left_out_whole_from_the_end(text, searchable):
    spec = with_prompt(text, **(SEARCHABLE if searchable else {}))
    latest = user("how much is item 899?")
    collected, openings = {"phone": "98480 12345"}, ["Sure"]

    messages = await sent(
        spec,
        [user("old " * 100), assistant("reply"), latest],
        facts=MANY_FACTS,
        collected=collected,
        openings=openings,
    )

    uncut = build_system_prompt(spec, MANY_FACTS, spec.node("intent"), collected, "te-IN", openings=openings)
    before, after = uncut.split("\n".join(map(fact_line, MANY_FACTS)))
    assert after.startswith("\nFor anything else about the business, call search_know") == searchable
    system = messages[0]["content"]
    kept = next(n for n in range(len(MANY_FACTS), 0, -1) if fact_line(MANY_FACTS[n - 1]) in system)
    assert 0 < kept < len(MANY_FACTS)
    kept_facts = "\n".join(map(fact_line, MANY_FACTS[:kept]))
    assert system == f"{before}{kept_facts}\n{FACTS_LEFT_OUT[searchable]}{after}"

    spare = CONTEXT_BUDGET_CHARS - context_size(messages)
    assert 0 <= spare < len(fact_line(MANY_FACTS[kept]) + "\n")  # the next one wouldn't fit
    assert messages[1:] == [latest]  # older turns went first


def test_what_to_do_about_facts_left_out_depends_on_search():
    assert "call search_knowledge" in FACTS_LEFT_OUT[True]
    assert "search" not in FACTS_LEFT_OUT[False] and "never guess" in FACTS_LEFT_OUT[False]


async def test_older_history_goes_before_any_fact():
    history = [user("old " * CONTEXT_BUDGET_CHARS), assistant("old reply"), user("latest")]
    messages = await sent(with_prompt(), history)
    assert messages == [{"role": "system", "content": prompt(spec=with_prompt())}, user("latest")]


@pytest.mark.parametrize("turn", ["hi", "u" * 40_000], ids=["short turn", "large turn"])
@pytest.mark.parametrize("facts", [FACTS, MANY_FACTS], ids=["one fact", "many facts"])
async def test_headings_in_the_saved_prompt_dont_change_what_is_trimmed(facts, turn):
    plain = "x" * len(PROMPT)
    headings = await sent(with_prompt(), [user(turn)], facts=facts)
    without = await sent(with_prompt(plain), [user(turn)], facts=facts)
    assert headings[0]["content"] == without[0]["content"].replace(plain, PROMPT)
    assert headings[1:] == without[1:]


async def test_a_large_caller_turn_is_shortened_and_the_longest_prompt_is_kept_whole():
    spec = with_prompt(LONGEST_PROMPT)
    latest = "LATEST: " + "u" * 50_000
    system, turn = await sent(spec, [user("old"), user(latest)], node="fetch_status")

    uncut = build_system_prompt(  # a tool step before its tool has run
        spec, FACTS, spec.node("fetch_status"), {}, "te-IN", tool_pending="check_delivery_status"
    )
    assert LONGEST_PROMPT in uncut
    assert system["content"] == uncut.replace(fact_line(FACTS[0]), FACTS_LEFT_OUT[False])
    assert turn["content"].startswith("LATEST: uuu") and turn["content"].endswith(TRUNCATION_MARKER)
    assert context_size([system, turn]) == CONTEXT_BUDGET_CHARS  # all the room left is used


def tool_call(call_id, arguments="{}"):
    return {"id": call_id, "type": "function", "function": {"name": "lookup_order", "arguments": arguments}}


async def test_a_large_tool_result_is_shortened_and_every_call_keeps_its_result():
    history = [
        user("where are my orders?"),
        assistant(None, tool_calls=[tool_call("c1", '{"order":"one"}'), tool_call("c2", '{"order":"two"}')]),
        {"role": "tool", "tool_call_id": "c1", "content": '{"status":"late","log":"' + "x" * 50_000 + '"}'},
        {"role": "tool", "tool_call_id": "c2", "content": '{"status":"delivered"}'},
    ]
    messages = await sent(with_prompt(LONGEST_PROMPT), history)

    assert LONGEST_PROMPT in messages[0]["content"]
    assert messages[1]["content"].startswith("where")
    assert [call["id"] for call in messages[2]["tool_calls"]] == ["c1", "c2"]
    assert [m["tool_call_id"] for m in messages[3:]] == ["c1", "c2"]
    assert messages[3]["content"].startswith('{"status":"late"')  # the agent still gets what it can
    assert messages[3]["content"].endswith(TRUNCATION_MARKER)
    assert [*messages[1:3], messages[4]] == [*history[:2], history[3]]  # only the large one is cut
    assert context_size(messages) == CONTEXT_BUDGET_CHARS


@pytest.fixture
def warnings():
    logged = []
    handler = logger.add(lambda message: logged.append(str(message)), level="WARNING")
    yield logged
    logger.remove(handler)


@pytest.mark.parametrize("text", [PROMPT, None], ids=["prompt", "no prompt"])
async def test_protected_parts_over_the_budget_are_sent_whole_with_a_minimal_turn(text, warnings):
    rule = "SAFETY " + "r" * 40_000 + " END OF RULES"
    spec = with_prompt(text, guardrails=[rule])
    history = [
        user("old words"),
        user("my phone is 98480 12345"),
        assistant(None, tool_calls=[tool_call("c1", json.dumps({"note": "caller " * 5_000}))]),
        {"role": "tool", "tool_call_id": "c1", "content": '{"name":"Ravi"' + "x" * 50_000 + "}"},
    ]
    system, *turn = await sent(spec, history, facts=MANY_FACTS, collected={"name": "Ravi"})

    uncut = build_system_prompt(spec, MANY_FACTS, spec.node("intent"), {"name": "Ravi"}, "te-IN")
    assert rule in uncut and (PROMPT in uncut) == bool(text)
    all_facts = "\n".join(map(fact_line, MANY_FACTS))
    assert system == {"role": "system", "content": uncut.replace(all_facts, FACTS_LEFT_OUT[False])}

    assert turn[0] == history[1]  # the agent can still read the caller's few words
    call = turn[1]["tool_calls"][0]
    assert (call["id"], call["function"]["name"]) == ("c1", "lookup_order")
    assert json.loads(call["function"]["arguments"]) == {"truncated": TRUNCATION_MARKER}
    assert turn[2]["tool_call_id"] == "c1" and turn[2]["content"].endswith(TRUNCATION_MARKER)
    assert context_size(turn) <= CONTEXT_BUDGET_CHARS // 16

    [warning] = warnings
    assert f"{context_size([system, *turn])} characters" in warning
    private = ["98480", "Ravi", "caller ", "lookup_order", "SAFETY", "Sharma", "## ", "Item"]
    assert not [words for words in private if words in warning]


def test_no_budget_cuts_the_system_prompt_unpairs_a_call_or_raises(warnings):
    system = f"## Rules\n{'r' * 300}\n\n## Now\nAsk for the delivery address"
    history = [
        user("LATEST-TURN: " + "u" * 300),
        assistant("Checking.", tool_calls=[tool_call("c1", json.dumps({"order": "9" * 300}))]),
        {"role": "tool", "tool_call_id": "c1", "content": "IN_PROGRESS"},
        assistant("ok"),
    ]
    before = deepcopy(history)
    for budget in range(0, 1_300, 7):
        warnings.clear()
        messages = build_context(system, history, budget)
        assert history == before
        assert messages[0] == {"role": "system", "content": system}
        assert [m["role"] for m in messages[1:]] == ["user", "assistant", "tool", "assistant"]
        assert messages[2]["tool_calls"][0]["id"] == messages[3]["tool_call_id"] == "c1"
        assert isinstance(json.loads(messages[2]["tool_calls"][0]["function"]["arguments"]), dict)
        assert messages[3:] == [history[2], history[3]]  # too short to be worth cutting
        assert len(messages[1]["content"]) <= len(history[0]["content"])
        assert bool(warnings) == (context_size(messages) > budget)
    assert messages[1:] == history  # the largest budget fits it all


async def test_an_interrupted_reply_is_sent_and_counted_as_what_the_caller_heard():
    spec = with_prompt()
    system = {"role": "system", "content": prompt(spec=spec)}
    history = [user("hi"), assistant("Hello and " + "w" * 5_000, spoken="Hello and")]
    heard = [user("hi"), assistant("Hello and")]

    # In the latest turn, words no one heard don't push a fact out.
    assert await sent(spec, history, budget=context_size([system, *heard])) == [system, *heard]

    messages = [system, *heard, user("wait")]
    assert await sent(spec, [*history, user("wait")], budget=context_size(messages)) == messages


def test_the_prompt_says_today_in_the_business_time_zone_and_it_is_never_cut():
    from datetime import datetime

    now = datetime(2026, 12, 2, 20, 0, tzinfo=UTC)  # 01:30 on the 3rd in Kolkata
    text = build_system_prompt(
        SPEC, [], SPEC.node("intent"), {}, "te-IN", now=now, limit=len(SPEC.agent.purpose)
    )
    assert "Today is Thursday, 2026-12-03, and it is now 01:30 (Asia/Kolkata)" in text


def test_the_date_section_resolves_tomorrow_and_the_day_after_with_weekdays():
    from datetime import UTC, datetime

    from tests.fakes import SPEC
    from voice.context import _date_line

    line = _date_line(SPEC, datetime(2026, 12, 2, 6, 0, tzinfo=UTC))
    assert "Wednesday, 2026-12-02" in line
    assert "ఎల్లుండి" in line and "Friday, 2026-12-04" in line and "Thursday, 2026-12-03" in line
    assert "am or pm" in line and "2026-12-02T16:30:00+05:30" in line and "never as UTC" in line
