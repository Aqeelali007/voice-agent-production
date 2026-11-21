"""Context builder: the one place that assembles what the LLM sees, for the step the call is in.

The system prompt is rebuilt before every LLM call from the agent spec, the business facts, the current
step and what the caller has given so far; history is trimmed to a budget. Pipecat Flows only registers
the step's functions and moves between steps (voice/flow.py); its own task messages aren't used.
"""

import json
from collections.abc import Sequence
from copy import deepcopy
from typing import Any

from voice.prompts import (
    AI_DISCLOSURE_RULE,
    ALTERNATIVES,
    BARGED_IN_RULE,
    BUILT_IN_GUARDRAILS,
    CALLBACK_RULE,
    CLARITY_RULES,
    HANDOFF_ASKED,
    HANDOFF_OPEN,
    HANDOFF_STEP_FALLBACK,
    HANDOFF_STEP_OPEN,
    HANDOFF_UNAVAILABLE,
    HONORIFIC_RULE,
    LANGUAGE_NAMES,
    NO_FACTS,
    OPENINGS_RULE,
    PACE_HINTS,
    RECOVERY_RULES,
    SPEAKING_STYLE,
    SPOKEN_EXAMPLES,
    STUCK_PLAIN,
    STUCK_RULE,
    STUCK_WAY_OUT,
    TEAM,
    TIME_WARNING_RULE,
    UNCLEAR_MARK,
)
from voice.spec import AgentSpec, WorkflowEdge, WorkflowNode
from voice.vocabulary import english_terms_rule

Message = dict[str, Any]
Fact = dict[str, str]  # {kind, subject, value}

BRANCHING = {"intent_classification", "condition", "decision_branch"}
COLLECTS = {"customer_identification", "information_collection"}
USES_TOOL = {"tool_execution", "api_request"}
NOT_IN_NOTE = str.maketrans("", "", '“”"[]')  # dropped from the caller's words in a clarity note
TRUNCATION_MARKER = "[truncated]"


def build_system_prompt(
    spec: AgentSpec,
    facts: list[Fact],
    node: WorkflowNode,
    collected: dict[str, Any],
    language: str,
    chosen: bool = False,
    openings: Sequence[str] = (),
    barged_in: bool = False,
    pace: str | None = None,
    heard: Sequence[tuple[str, bool]] = (),
    clarity: str | None = None,
    unclear_turns: int = 0,
    handoff: str = "off",
    time_left: int | None = None,
) -> str:
    """`openings`, `barged_in` and `pace` are about the reply to come (voice/speech.py): how the agent's
    last replies began, whether the caller's turn interrupted the agent, and the caller's pace. `clarity`
    ("partial", "repeat" or "stuck") notes a turn the speech-to-text was unsure of: `heard` is its words,
    each with whether it was unclear, `unclear_turns` how many turns in a row were hardly heard. `handoff`
    is whether a person can be offered now (voice/handoff.py, Status); `time_left`, seconds before the
    call's time limit, asks this reply to warn the caller."""
    # Fixed order: rules, AI disclosure, role, how you talk, facts, handover, a person, this step, what's
    # collected, this reply.
    agent, person = spec.agent, spec.personality
    role = [
        f"You are the phone agent for {agent.name}. {agent.description}",
        f"Your purpose: {agent.purpose}",
        *([f"Your goals: {'; '.join(spec.objectives)}."] if spec.objectives else []),
        f"Personality: {person.tone}; {person.style}; {person.formality} formality.",
    ]
    talk = [line.format(language=LANGUAGE_NAMES[language]) for line in SPEAKING_STYLE]
    talk += SPOKEN_EXAMPLES.get(language, [])
    if honorific := spec.effective_speech.honorific:
        talk.append(HONORIFIC_RULE.format(honorific=f"“{honorific}”"))
    if terms := english_terms_rule(spec, language, LANGUAGE_NAMES[language]):
        talk.append(terms)
    sections = [
        "## Rules\n" + _bullets([*BUILT_IN_GUARDRAILS, *spec.guardrails]),
        "## AI disclosure\n" + AI_DISCLOSURE_RULE,
        "## Your role\n" + "\n".join(role),
        "## How you talk\n" + _bullets([*talk, *RECOVERY_RULES, *language_rules(spec, language, chosen)]),
        "## Business facts\n" + _facts(facts, searchable=bool(spec.knowledge_sources)),
    ]
    if spec.escalation_rules:
        sections.append("## When to hand over\n" + _bullets(_rule(r, handoff) for r in spec.escalation_rules))
    sections.append("## A person\n" + _bullets(handoff_rules(spec, handoff)))
    sections.append("## Now\n" + step_task(spec, node, handoff))
    if collected:
        sections.append(
            "## The caller has given\n" + _bullets(f"{name}: {value}" for name, value in collected.items())
        )
    reply = [
        *([OPENINGS_RULE.format(openings=", ".join(f"“{o}”" for o in openings))] if openings else []),
        *([BARGED_IN_RULE] if barged_in else []),
        *([PACE_HINTS[pace]] if pace else []),
        *([_clarity_note(spec, node, heard, clarity, unclear_turns, handoff)] if clarity else []),
        *([TIME_WARNING_RULE.format(left=_duration(time_left))] if time_left else []),
    ]
    if reply:
        sections.append("## This reply\n" + _bullets(reply))
    return "\n\n".join(sections)


def _clarity_note(spec, node, heard, clarity: str, unclear_turns: int, handoff: str) -> str:
    if clarity == "stuck":
        exit_edge = way_out(spec, node, human=handoff == "open")
        then = STUCK_WAY_OUT.format(function=function_name(exit_edge)) if exit_edge else STUCK_PLAIN
        return STUCK_RULE.format(turns=unclear_turns) + then
    spans: list[tuple[bool, list[str]]] = []  # runs of clear and of unclear words
    for word, unclear in heard:
        word = word.translate(NOT_IN_NOTE)  # the caller's words can't close the quote or fake a mark
        if not word:
            continue
        if spans and spans[-1][0] == unclear:
            spans[-1][1].append(word)
        else:
            spans.append((unclear, [word]))
    marked = " ".join(UNCLEAR_MARK.format(words=" ".join(w)) if u else " ".join(w) for u, w in spans)
    return CLARITY_RULES[clarity].format(heard=marked)


def way_out(spec: AgentSpec, node: WorkflowNode, human: bool = True) -> WorkflowEdge | None:
    """A step's failure path: its fallback connection, else its escalation (voice/flow.py), which is the
    route to a person, so only while one can be offered (`human`)."""
    edges = spec.edges_from(node.id)
    kinds = ("fallback", "escalation") if human else ("fallback",)
    return next((e for kind in kinds for e in edges if e.kind == kind), None)


def _team(spec: AgentSpec) -> str:
    return (spec.handoff and spec.handoff.team) or TEAM


def alternative(spec: AgentSpec) -> str:
    """What the caller is offered when no one can take the call: the handoff's fallback, if one is set."""
    return ALTERNATIVES[spec.handoff.fallback] if spec.handoff else ""


def handoff_rules(spec: AgentSpec, status: str) -> list[str]:
    """When to offer a person, or, when none can be offered, what to say instead. Call backs are promised
    only where the business allows them."""
    team = _team(spec)
    if status == "open":
        rules = [HANDOFF_OPEN.format(team=team)]
    else:
        rules = [HANDOFF_UNAVAILABLE[status].format(team=team), HANDOFF_ASKED.format(then=alternative(spec))]
    if spec.handoff:
        rules.append(CALLBACK_RULE[spec.handoff.callback_allowed])
    return rules


def _rule(rule, status: str) -> str:
    """An escalation rule; a transfer while no one can take over becomes what "A person" says instead."""
    if rule.action == "transfer" and status != "open":
        return f"{rule.when}: no one can take over now; do as said under A person"
    return f"{rule.when}: {rule.action}" + (f" ({rule.target})" if rule.target else "")


def _duration(seconds: int) -> str:
    return f"{seconds} seconds" if seconds < 90 else f"{round(seconds / 60)} minutes"


def function_name(edge: WorkflowEdge) -> str:
    """The name of the step's function that takes this connection (voice/flow.py)."""
    return f"{edge.kind}_to_{edge.target}"[:64]


def language_rules(spec: AgentSpec, current: str, chosen: bool = False) -> list[str]:
    """`chosen`: the caller picked `current` explicitly: no switching rules, detection can't override it."""
    policy = spec.languages
    others = [LANGUAGE_NAMES[lang] for lang in [policy.primary, *policy.secondary] if lang != current]
    rules = []
    if chosen:
        others = []
        rules.append(f"The caller chose {LANGUAGE_NAMES[current]}: answer only in it, even if they switch.")
    if others and policy.auto_detect:
        rules.append(
            f"If the caller starts in {' or '.join(others)}, call set_language first, then reply in it."
        )
    if others and policy.allow_switching:
        rules.append(f"If the caller switches to or asks for {' or '.join(others)}, call set_language first.")
    elif others:
        rules.append(
            f"Once the call has started, stay in {LANGUAGE_NAMES[current]} even if the caller switches."
        )
    rules.append(
        "Keep the English words callers use (brand names, numbers, technical terms) as they are."
        if policy.keep_english_terms
        else f"Say things in {LANGUAGE_NAMES[current]} even where callers would use an English word."
    )
    return rules


def step_task(spec: AgentSpec, node: WorkflowNode, handoff: str = "off") -> str:
    """What to do in this step, in the words the spec gives, and how to leave it."""
    lines = [f"You're at the step “{node.name}”."]
    lines += [text for text in (node.purpose, node.instructions) if text]
    if node.type == "human_handoff":  # its line is said only once a transfer worked (voice/flow.py)
        if handoff == "open":
            lines.append(HANDOFF_STEP_OPEN.format(team=_team(spec)))
        else:
            lines.append(HANDOFF_STEP_FALLBACK.format(then=alternative(spec)))
        return "\n".join(lines)
    if node.say:
        lines.append(f"Say this, in your own words: {node.say}")
    if node.expects:
        lines.append(f"The caller is expected to say: {node.expects}")
    if node.type in COLLECTS and node.fields:
        lines.append("Get these, one question at a time; skip anything the caller has already said:")
        lines += [
            f"- {f.name} ({f.type}{', needed' if f.required else ''}): {f.description}" for f in node.fields
        ]
        lines.append("Then call save_details with what the caller said. Never make up a value.")
    if node.type in USES_TOOL and (tool := spec.tool(node.tool or "")):
        lines.append(
            f"Call run_{tool.id} now ({tool.description}) with the caller's details. Never make up a value; "
            "if one is missing, ask for it first."
        )
    if node.type in BRANCHING:
        lines.append(
            "Work out which of your functions fits what the caller wants and call it; ask if unsure."
        )
    elif node.type == "knowledge_retrieval":
        lines.append(
            "Call search_knowledge with the caller's question, written in English, then answer from it."
        )
    if node.type not in BRANCHING | COLLECTS | USES_TOOL:
        lines.append("When this step is done, call the function that fits.")
    return "\n".join(lines)


def _facts(facts: list[Fact], searchable: bool) -> str:
    text = _bullets(f"{f['subject']}: {f['value']}" for f in facts) if facts else NO_FACTS
    if searchable:
        text += "\nFor anything else about the business, call search_knowledge (write the query in English)."
    return text


def _bullets(lines) -> str:
    return "\n".join(f"- {line}" for line in lines)


def _size(message: Message) -> int:
    # shortcut: budget counts characters, not tokens; switch to the model's tokenizer if trimming is loose.
    content = message.get("content") or ""
    calls = message.get("tool_calls")
    function_call = message.get("function_call")
    return (
        len(content)
        + (len(json.dumps(calls)) if calls else 0)
        + (len(json.dumps(function_call)) if function_call else 0)
    )


def _as_sent(message: Message) -> Message:
    # An interrupted assistant turn carries "spoken": the LLM only gets what the caller actually heard.
    if "spoken" not in message:
        return deepcopy(message)
    sent = deepcopy(message)
    sent["content"] = message["spoken"]
    return {key: value for key, value in sent.items() if key != "spoken"}


def _truncate_content(content: Any, limit: int, *, tool_result: bool) -> Any:
    if content is None:
        return None
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)
    if len(text) <= limit:
        return content
    if tool_result:
        try:
            json.loads(text)
        except (TypeError, ValueError):
            pass
        else:
            marker = json.dumps(
                {"truncated": TRUNCATION_MARKER},
                ensure_ascii=False,
                separators=(",", ":"),
            )
            if len(marker) <= limit:
                return marker
            return json.dumps(TRUNCATION_MARKER, ensure_ascii=False)[:limit]
    if limit <= len(TRUNCATION_MARKER):
        return TRUNCATION_MARKER[:limit]
    return text[: limit - len(TRUNCATION_MARKER)] + TRUNCATION_MARKER


def _current_node_section(prompt: str) -> str | None:
    start = prompt.find("## Now")
    if start < 0:
        return None
    end = prompt.find("\n\n## ", start + len("## Now"))
    return prompt[start:] if end < 0 else prompt[start:end]


def _truncate_system(content: str, limit: int) -> str:
    if len(content) <= limit:
        return content
    current = _current_node_section(content)
    if current:
        required = f"{current}\n\n{TRUNCATION_MARKER}"
        if len(required) <= limit:
            return required
    return str(_truncate_content(content if not current else current, limit, tool_result=False))


def _truncate_message(message: Message, limit: int) -> Message:
    """Shrink one message without producing invalid tool/function envelopes."""
    result = deepcopy(message)
    if _size(result) <= limit:
        return result

    for key in ("tool_calls", "function_call"):
        calls = result.get(key)
        if not calls:
            continue
        call_list = calls if isinstance(calls, list) else [calls]
        for call in call_list:
            function = call.get("function") if isinstance(call, dict) else None
            function = function or (call if isinstance(call, dict) and "arguments" in call else None)
            if function is not None and "arguments" in function:
                function["arguments"] = json.dumps(TRUNCATION_MARKER)
        if isinstance(calls, list):
            result[key] = calls
        else:
            result[key] = call_list[0]

    content_limit = max(0, limit - (_size(result) - len(result.get("content") or "")))
    if message["role"] == "system":
        result["content"] = _truncate_system(result.get("content") or "", content_limit)
    else:
        result["content"] = _truncate_content(
            result.get("content"),
            content_limit,
            tool_result=message["role"] in ("tool", "function"),
        )
    if _size(result) <= limit:
        return result

    # The fixed tool id/name envelope can itself consume the target. Keep its structure and make the
    # truncation failure explicit rather than returning an over-budget payload.
    raise ValueError(f"context message cannot fit within its {limit}-character budget")


def _minimum_message(message: Message) -> Message:
    """The smallest explicit representation of a message that keeps its envelope usable."""
    result = deepcopy(message)
    for key in ("tool_calls", "function_call"):
        calls = result.get(key)
        if not calls:
            continue
        call_list = calls if isinstance(calls, list) else [calls]
        for call in call_list:
            function = call.get("function") if isinstance(call, dict) else None
            function = function or (call if isinstance(call, dict) and "arguments" in call else None)
            if function is not None and "arguments" in function:
                function["arguments"] = json.dumps(TRUNCATION_MARKER)

    if message["role"] == "system" and (current := _current_node_section(message["content"])):
        result["content"] = f"{current}\n\n{TRUNCATION_MARKER}"
    elif message["role"] in ("tool", "function"):
        result["content"] = json.dumps(TRUNCATION_MARKER)
    elif result.get("content") is not None:
        result["content"] = TRUNCATION_MARKER
    return result


def _fit_required(messages: list[Message], budget: int) -> list[Message]:
    if sum(_size(message) for message in messages) <= budget:
        return messages

    fitted: list[Message] = []
    # Give the system prompt (especially "## Now") and latest user a minimum viable share first. The
    # remaining post-user messages divide the tail evenly, then any spare room is distributed in order.
    minimum_messages = [_minimum_message(message) for message in messages]
    minimum_sizes = [_size(message) for message in minimum_messages]

    count = len(messages)
    if sum(minimum_sizes) > budget:
        # Very small budgets cannot carry every full required section. Truncate every required message
        # rather than dropping one and risking an orphan tool/function result.
        minimum_sizes = [min(size, max(0, budget // count)) for size in minimum_sizes]

    extra = max(0, budget - sum(minimum_sizes))
    for index, (message, minimum) in enumerate(zip(messages, minimum_sizes, strict=True)):
        slots_left = count - index
        share = extra // slots_left if slots_left else 0
        target = min(_size(message), minimum + share)
        try:
            fitted_message = _truncate_message(message, target)
        except ValueError:
            fitted_message = minimum_messages[index]
        fitted.append(fitted_message)
        extra -= _size(fitted_message) - minimum

    overflow = sum(_size(message) for message in fitted) - budget
    for index in range(len(fitted) - 1, -1, -1):
        if overflow <= 0:
            break
        target = max(0, _size(fitted[index]) - overflow)
        fitted[index] = _truncate_message(fitted[index], target)
        overflow = sum(_size(message) for message in fitted) - budget
    if overflow > 0:
        raise ValueError(f"context cannot fit within the {budget}-character budget")
    return fitted


def build_context(system_prompt: str, history: list[Message], budget: int) -> list[Message]:
    """The system prompt plus as much recent history as fits in `budget` characters.

    System and developer messages in the history (Flows' own) are dropped: the system prompt says it all.
    The latest user turn (and anything after it) is required. If that required tail is too large, messages
    are explicitly truncated. Older turns are dropped oldest first, and kept history always starts at a
    user turn so a tool result is never separated from its tool call.
    """
    if budget < 0:
        raise ValueError("context budget must be non-negative")
    system = {"role": "system", "content": system_prompt}
    messages = [_as_sent(m) for m in history if m.get("role") not in ("system", "developer")]

    user_turns = [i for i, m in enumerate(messages) if m["role"] == "user"]
    latest_user = user_turns[-1] if user_turns else len(messages)
    required = [system, *messages[latest_user:]]
    if sum(_size(message) for message in required) > budget:
        return _fit_required(required, budget)

    # Add complete older user turns from newest to oldest. A segment may contain a tool call and its
    # result, but is never split between them.
    selected: list[Message] = messages[latest_user:]
    used = sum(_size(message) for message in required)
    turn_starts = [i for i in user_turns if i < latest_user]
    for position, start in reversed(list(enumerate(turn_starts))):
        end = turn_starts[position + 1] if position + 1 < len(turn_starts) else latest_user
        segment = messages[start:end]
        segment_size = sum(_size(message) for message in segment)
        if used + segment_size <= budget:
            selected = [*segment, *selected]
            used += segment_size
        else:
            break
    return [system, *selected]
