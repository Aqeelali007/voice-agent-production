"""Context builder: the one place that assembles what the LLM sees, for the step the call is in.

The system prompt is rebuilt before every LLM call from the agent spec, the business facts, the current
step and what the caller has given so far. To fit a budget, older history goes first, then whole business
facts (the last first), then the latest turn is shortened; nothing else is cut. Pipecat Flows only
registers the step's functions and moves between steps (voice/flow.py); its own task messages aren't used.
"""

import json
from collections.abc import Sequence
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from itertools import accumulate
from typing import Any

from loguru import logger

from voice.handoff import zone
from voice.prompts import (
    AI_DISCLOSURE_RULE,
    ALTERNATIVES,
    APPROVAL_RULE,
    BUILT_IN_GUARDRAILS,
    CALL_ENDING_STEP,
    CALLBACK_RULE,
    CLARITY_RULES,
    DATE_RULE,
    DEFAULT_LINES,
    FACTS_LEFT_OUT,
    FILLERS,
    FORWARD_RULE,
    HANDOFF_ASKED,
    HANDOFF_OPEN,
    HANDOFF_STEP_FALLBACK,
    HANDOFF_STEP_OPEN,
    HANDOFF_UNAVAILABLE,
    HONORIFIC_RULE,
    LANGUAGE_NAMES,
    MUST_DO,
    MUST_DO_EMOTION,
    MUST_DO_LANGUAGE,
    NO_FACTS,
    NO_INVENTED_OUTCOME_RULE,
    NOTHING_DONE,
    OPEN_NOW,
    OPENINGS_RULE,
    PROMPT_RULES,
    RECOVERY_RULES,
    SPEAKING_STYLE,
    SPOKEN_EXAMPLES,
    STUCK_PLAIN,
    STUCK_RULE,
    STUCK_WAY_OUT,
    TEAM,
    TIME_WARNING_RULE,
    TOOL_MISSING_RULE,
    TOOL_OUTCOME_RULE,
    TOOL_PENDING_RULE,
    TOOL_READ_RULE,
    TOOLS_RULE,
    TRANSFER_FAILED,
    TRANSFER_FAILED_RULE,
    UNCLEAR_MARK,
    WAITING_FOR_YES,
)
from voice.spec import AgentSpec, WorkflowEdge, WorkflowNode, tool_role
from voice.vocabulary import english_terms_rule

Message = dict[str, Any]
Fact = dict[str, str]  # {kind, subject, value}

BRANCHING = {"intent_classification", "condition", "decision_branch"}
COLLECTS = {"customer_identification", "information_collection"}
USES_TOOL = {"tool_execution", "api_request"}
NOT_IN_NOTE = str.maketrans("", "", '“”"[]')  # dropped from the caller's words in a clarity note
TRUNCATION_MARKER = "[truncated]"
TRUNCATED_ARGUMENTS = json.dumps({"truncated": TRUNCATION_MARKER})  # still a JSON object


# The one conversation step of an open-mode call (voice/flow.py): code-built, not in the workflow.
OPEN_NODE = WorkflowNode(id="conversation", type="user_input", name="Conversation")

READ_ACTIONS = {"check_availability", "find_free_slots", "list_events"}


def is_read(tool) -> bool:
    """A tool that only looks things up, never books or changes anything: the spec marks it safe_read; the
    action list is the fallback for specs without that metadata."""
    return tool.idempotency_mode == "safe_read" or tool.action_id in READ_ACTIONS


RUNTIME_FIELDS = {"caller_confirmed", "proposal_id"}  # trusted code only (voice/flow.py)
NOT_ASKED = RUNTIME_FIELDS | {"timeZone", "calendarId"}  # required, but not said by the caller


def _near(spec: AgentSpec, integration_id) -> tuple[list[WorkflowNode], set[str]]:
    """The steps running a tool of this integration, and those plus the steps an edge joins to them."""
    users = [
        n
        for n in spec.workflow.nodes
        if n.type in USES_TOOL and n.tool and (t := spec.tool(n.tool)) and t.integration_id == integration_id
    ]
    ids = {n.id for n in users}
    near = ids | {e.target for e in spec.workflow.edges if e.source in ids}
    return users, near | {e.source for e in spec.workflow.edges if e.target in ids}


def assigned_tools(spec: AgentSpec, node: WorkflowNode | None = None) -> list:
    """Tools the owner assigned that no workflow step runs (a step keeps its own tool function): connected
    to an integration. With `node`, only those that belong at that step: a step running a tool of the same
    integration (same integration_id: one connection per provider), or one connected to such a step by an
    edge. If no step uses that integration the tool would be unusable, so it stays offered everywhere."""
    stepped = {n.tool for n in spec.workflow.nodes if n.type in USES_TOOL and n.tool}
    loose = [t for t in spec.tools if t.integration_id and t.id not in stepped]
    if node is None:
        return loose
    scoped = []
    for tool in loose:
        users, near = _near(spec, tool.integration_id)
        if not users or node.id in near:
            scoped.append(tool)
    return scoped


def jump_name(step: WorkflowNode) -> str:
    return f"go_to_{step.id}"[:64]


def jump_steps(spec: AgentSpec, node: WorkflowNode) -> list[tuple[WorkflowNode, Any]]:
    """The write steps (an integration action that changes something) this step may jump straight to once
    the caller approved: those of an integration this step is in or next to. Never from a tool step."""
    if node.type in USES_TOOL | {"call_start", "call_ending", "human_handoff"}:
        return []
    found = []
    for step in spec.workflow.nodes:
        tool = spec.tool(step.tool) if step.type in USES_TOOL and step.tool else None
        if tool and tool.integration_id and not is_read(tool):
            if node.id in _near(spec, tool.integration_id)[1]:
                found.append((step, tool))
    return found


def _needs(tool) -> str:
    required = tool.input_schema.model_dump().get("required", [])
    return ", ".join(r for r in required if r not in NOT_ASKED) or "everything it needs"


def build_system_prompt(
    spec: AgentSpec,
    facts: list[Fact],
    node: WorkflowNode,
    collected: dict[str, Any],
    language: str,
    chosen: bool = False,
    openings: Sequence[str] = (),
    heard: Sequence[tuple[str, bool]] = (),
    clarity: str | None = None,
    unclear_turns: int = 0,
    handoff: str = "off",
    time_left: int | None = None,
    transfer_failed: bool = False,
    tool_outcome: bool = False,
    tool_read: bool = False,
    tool_pending: str | None = None,
    limit: int | None = None,
    now: datetime | None = None,
    actions: Sequence[tuple[str, bool]] = (),
    waiting: str | None = None,
    offers: Sequence[tuple[str, str]] = (),
    emotions: bool = False,
) -> str:
    """`openings` is about the reply to come: how the agent's last replies began. `clarity`
    ("partial", "repeat" or "stuck") notes a turn the speech-to-text was unsure of: `heard` is its words,
    each with whether it was unclear, `unclear_turns` how many turns in a row were hardly heard. `handoff`
    is whether a person can be offered now (voice/handoff.py, Status); `time_left`, seconds before the
    call's time limit, asks this reply to warn the caller; `actions` are the writes done this call (a line,
    whether it worked) and `waiting` the one asked of the caller but not yet done (the call record), `offers`
    the open-mode extras offered or done (name, status); `emotions`, whether the voice's provider turns our
    emotion markers into its own tags (voice/tts.py), so the Must do section asks for them;
    `tool_outcome`, to tell the caller what an action
    just did; `transfer_failed`, to tell the caller a transfer
    didn't go through (a phone call back from one, voice/flow.py resumed_node). To keep the prompt within
    `limit` characters, whole facts are left out, the last first; everything else is always there in full."""
    # Fixed order: rules, AI disclosure, role (or the saved prompt), how you talk, facts, handover, a person,
    # this step, what's collected, this reply, then Must do last, closest to generation.
    agent, person = spec.agent, spec.personality
    if spec.prompt:
        role = f"## Your role and instructions\n<instructions>\n{spec.prompt}\n</instructions>"
    else:
        lines = [
            f"You are the phone agent for {agent.name}. {agent.description}",
            f"Your purpose: {agent.purpose}",
            *([f"Your goals: {'; '.join(spec.objectives)}."] if spec.objectives else []),
            f"Personality: {person.tone}; {person.style}; {person.formality} formality.",
        ]
        role = "## Your role\n" + "\n".join(lines)
    talk = [line.format(language=LANGUAGE_NAMES[language]) for line in SPEAKING_STYLE]
    talk += SPOKEN_EXAMPLES.get(language, [])
    if honorific := spec.effective_speech.honorific:
        talk.append(HONORIFIC_RULE.format(honorific=f"“{honorific}”"))
    if terms := english_terms_rule(spec, language, LANGUAGE_NAMES[language]):
        talk.append(terms)
    rules = [*BUILT_IN_GUARDRAILS, *(PROMPT_RULES if spec.prompt else []), *spec.guardrails]
    before_facts = [
        "## Rules\n" + _bullets(rules),
        "## AI disclosure\n" + AI_DISCLOSURE_RULE,
        role,
        "## How you talk\n" + _bullets([*talk, *RECOVERY_RULES, *language_rules(spec, language, chosen)]),
        "## Business facts\n",
    ]
    sections = []
    if spec.escalation_rules:
        sections.append("## When to hand over\n" + _bullets(_rule(r, handoff) for r in spec.escalation_rules))
    sections.append("## A person\n" + _bullets(handoff_rules(spec, handoff)))
    open_ = node.id == OPEN_NODE.id
    tools = [
        t for t in assigned_tools(spec, None if open_ else node) if not open_ or tool_role(t) != "record"
    ]
    if tools:
        sections.append("## Your tools\n" + TOOLS_RULE + "\n" + _bullets(_tool_line(t) for t in tools))
    sections.append("## Date and time\n" + _date_line(spec, now))
    sections.append("## Now\n" + (OPEN_NOW if open_ else step_task(spec, node, handoff, language)))
    if open_:
        sections.append("## Tasks\n" + _bullets(open_tasks(spec, language)))
    sections.append("## This call so far\n" + _record(collected, actions, waiting, offers))
    reply = [
        *([OPENINGS_RULE.format(openings=", ".join(f"“{o}”" for o in openings))] if openings else []),
        *([_clarity_note(spec, node, heard, clarity, unclear_turns, handoff)] if clarity else []),
        *([TIME_WARNING_RULE.format(left=_duration(time_left))] if time_left else []),
        *([TOOL_READ_RULE if tool_read else TOOL_OUTCOME_RULE] if tool_outcome else []),
        *([_pending_rule(spec, tool_pending)] if tool_pending else []),
        *([TRANSFER_FAILED_RULE.format(line=transfer_failed_line(spec))] if transfer_failed else []),
    ]
    if reply:
        sections.append("## This reply\n" + _bullets(reply))
    sections.append("## Must do\n" + must_do(language, emotions))
    before, after = "\n\n".join(before_facts), "\n\n" + "\n\n".join(sections)
    facts_limit = None if limit is None else limit - len(before) - len(after)
    return before + _facts(facts, bool(spec.knowledge_sources), facts_limit) + after


def must_do(language: str, emotions: bool) -> str:
    """The numbered rules that close the system prompt (voice/prompts.py, MUST_DO)."""
    name = LANGUAGE_NAMES[language]
    fillers = FILLERS.get(language, FILLERS["other"])
    rules = [
        MUST_DO_LANGUAGE.get(language, MUST_DO_LANGUAGE["other"]),
        *MUST_DO,
        *([MUST_DO_EMOTION] if emotions else []),
    ]
    return "\n".join(
        f"{i}. {r.replace('{language}', name).replace('{fillers}', fillers)}" for i, r in enumerate(rules, 1)
    )


def _record(
    collected: dict[str, Any],
    actions: Sequence[tuple[str, bool]],
    waiting: str | None,
    offers: Sequence[tuple[str, str]] = (),
) -> str:
    """What the call has gathered and done, in every mode: the model never claims beyond it."""
    lines = []
    if collected:
        given = _bullets(f"{name}: {value}" for name, value in collected.items())
        lines += ["Details the caller gave:", given]
    if actions:
        lines += ["Actions done:", _bullets(f"{line} ({'ok' if ok else 'failed'})" for line, ok in actions)]
    if not any(ok for _, ok in actions):
        lines.append(NOTHING_DONE)
    lines += [f"Done: {n}" if st == "done" else f"Offered: {n} ({st})" for n, st in offers]
    if waiting:
        lines.append(WAITING_FOR_YES.format(action=waiting))
    return "\n".join(lines)


def open_tasks(spec: AgentSpec, language: str) -> list[str]:
    """Open mode: the workflow as guidance, a line a step. A tool step says what leads up to it and what it
    needs; the others, how they go."""
    tasks = []
    closing = False
    for node in spec.workflow.nodes:
        tool = spec.usable_tool(node.tool or "") if node.type in USES_TOOL else None
        if tool and tool_role(tool) == "record":
            continue  # the web app runs it after the call: never mentioned
        if tool:
            lead = " > ".join(_gist(step) for step in [*_leading(spec, node), node])
            tasks.append(f"{lead}: then {f'run_{tool.id}'[:64]}. Needs: {_needs(tool)}.")
        elif node.type in COLLECTS and node.fields:
            tasks.append(f"{_gist(node)}: get {', '.join(f.name for f in node.fields)}.")
        elif node.type == "knowledge_retrieval":
            tasks.append(f"{node.name}: call search_knowledge, then answer from it.")
        elif node.type == "human_handoff":
            tasks.append(f"{node.name}: offer a person as under A person.")
        elif node.type == "call_ending":
            closing = True
            tasks.append(_closing(node.name, node.say, language))
    return tasks if closing else [*tasks, _closing("Closing", None, language)]


def _closing(name: str, say: str | None, language: str) -> str:
    line = say or DEFAULT_LINES["call_ending"][language]
    return (
        f"{name}: once the caller is done, say your closing in {LANGUAGE_NAMES[language]}"
        f" (like “{line}”), then call end_call."
    )


def _gist(node: WorkflowNode) -> str:
    text = node.instructions or node.purpose
    return f"{node.name} ({text[:100]})" if text else node.name


def _leading(spec: AgentSpec, node: WorkflowNode) -> list[WorkflowNode]:
    """Up to three steps leading to `node` (the first way in each time), the greeting and start excluded."""
    chain, seen = [], {node.id}
    while len(chain) < 3 and (
        edge := next(
            (
                e
                for e in spec.workflow.edges
                if e.target == node.id and e.kind in ("next", "branch") and e.source not in seen
            ),
            None,
        )
    ):
        node = spec.node(edge.source)
        seen.add(node.id)
        if node.type in ("call_start", "greeting"):
            break
        if node.type != "confirmation":  # open mode confirms once, by code (voice/flow.py _run)
            chain.insert(0, node)
    return chain


def _date_line(spec: AgentSpec, now: datetime | None) -> str:
    """Today's date and time in the business time zone (the handoff's, else India's), in every prompt."""
    name = spec.handoff.timezone if spec.handoff else "Asia/Kolkata"
    local = (now or datetime.now(UTC)).astimezone(zone(name) or zone("Asia/Kolkata"))
    offset = f"{local:%z}"[:3] + ":" + f"{local:%z}"[3:]

    def day(days: int) -> str:
        return (local + timedelta(days=days)).strftime("%A, %Y-%m-%d")

    return DATE_RULE.format(
        today=day(0),
        tomorrow=day(1),
        after=day(2),
        clock=local.strftime("%H:%M"),
        offset=offset,
        example=f"{local:%Y-%m-%d}T16:30:00{offset}",
        zone=name,
    )


def _pending_rule(spec: AgentSpec, tool_id: str) -> str:
    if not spec.usable_tool(tool_id):
        return TOOL_MISSING_RULE
    return TOOL_PENDING_RULE.format(function=f"run_{tool_id}"[:64])


def _tool_line(tool) -> str:
    when = f" When to use: {tool.trigger_guidance}" if tool.trigger_guidance else ""
    return f"run_{tool.id}"[:64] + f": {tool.description}{when}"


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


def transfer_failed_line(spec: AgentSpec) -> str:
    """What the agent does when a transfer didn't go through: say so, and offer the handoff's fallback."""
    return TRANSFER_FAILED.format(then=alternative(spec))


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
    if others and (policy.auto_detect or policy.allow_switching):
        # A real call (2026-12-07): "हॅलो." (hello, in Hindi script) switched an English call to Hindi.
        rules.append(
            "Switch only on a real sentence in the other language or a request for it: never on a greeting, "
            "a name, yes or no, okay, or an English word written in another script (हॅलो, ఓకే)."
        )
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


def step_task(spec: AgentSpec, node: WorkflowNode, handoff: str = "off", language: str = "en-IN") -> str:
    """What to do in this step, in the words the spec gives, and how to leave it."""
    lines = [f"You're at the step “{node.name}”."]
    lines += [text for text in (node.purpose, node.instructions) if text]
    if node.type == "human_handoff":  # its line is said only once a transfer worked (voice/flow.py)
        if handoff == "open":
            lines.append(HANDOFF_STEP_OPEN.format(team=_team(spec)))
        else:
            lines.append(HANDOFF_STEP_FALLBACK.format(then=alternative(spec)))
        return "\n".join(lines)
    if node.type == "call_ending":  # the closing is the agent's own, in the call's language (voice/flow.py)
        line = node.say or DEFAULT_LINES["call_ending"][language]
        lines.append(CALL_ENDING_STEP.format(language=LANGUAGE_NAMES[language], line=line))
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
    if node.type in USES_TOOL and (tool := spec.usable_tool(node.tool or "")):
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
    if node.type not in USES_TOOL:  # a tool step is held to its tool by TOOL_PENDING_RULE instead
        if jumps := jump_steps(spec, node):
            lines += [
                APPROVAL_RULE.format(step=step.name, fields=_needs(tool), function=jump_name(step))
                for step, tool in jumps
            ]
        elif spec.edges_from(node.id):
            lines.append(FORWARD_RULE)
        lines.append(NO_INVENTED_OUTCOME_RULE)
    return "\n".join(lines)


def _facts(facts: list[Fact], searchable: bool, limit: int | None) -> str:
    lines = [_bullets([f"{f['subject']}: {f['value']}"]) for f in facts]
    search = "For anything else about the business, call search_knowledge (write the query in English)."
    end = [search] if searchable else []
    text = "\n".join([*(lines or [NO_FACTS]), *end])
    if limit is None or not lines or len(text) <= limit:
        return text
    end = [FACTS_LEFT_OUT[searchable], *end]
    room = limit - len("\n".join(end))
    kept = sum(used <= room for used in accumulate(len(line) + 1 for line in lines))
    return "\n".join([*lines[:kept], *end])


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


def _truncate_message(message: Message, limit: int) -> Message:
    """`message` cut to `limit` characters, or as close as it gets: call ids and names always stay, so calls
    keep their results, and so does text no longer than the marker."""
    result = deepcopy(message)
    if _size(result) <= limit:
        return result

    for key in ("tool_calls", "function_call"):
        calls = result.get(key) or []
        for call in calls if isinstance(calls, list) else [calls]:
            function = call.get("function", call)
            arguments = json.dumps(function.get("arguments"))
            if len(arguments) > len(json.dumps(TRUNCATED_ARGUMENTS)):  # as _size counts them
                function["arguments"] = TRUNCATED_ARGUMENTS

    content = result.get("content") or ""
    room = limit - (_size(result) - len(content))
    if isinstance(content, str) and len(content) > max(room, len(TRUNCATION_MARKER)):
        result["content"] = content[: max(room - len(TRUNCATION_MARKER), 0)] + TRUNCATION_MARKER
    return result


def _truncate_turn(messages: list[Message], room: int) -> list[Message]:
    """The latest turn in `room` characters, or as close as it gets. Every message stays."""
    fitted = [_truncate_message(message, 0) for message in messages]
    spare = room - sum(map(_size, fitted))
    # Smallest first, each with an equal share of what's left: only the large ones are cut.
    smallest_first = sorted(range(len(messages)), key=lambda i: _size(messages[i]))
    for done, index in enumerate(smallest_first):
        least = _size(fitted[index])
        share = max(spare, 0) // (len(messages) - done)
        fitted[index] = _truncate_message(messages[index], least + share)
        spare -= _size(fitted[index]) - least
    return fitted


def _sent_history(history: list[Message]) -> tuple[list[Message], list[int]]:
    """The history as the LLM gets it, and where its user turns start."""
    messages = [_as_sent(m) for m in history if m.get("role") not in ("system", "developer")]
    return messages, [i for i, m in enumerate(messages) if m["role"] == "user"]


def latest_turn_size(history: list[Message]) -> int:
    """The characters of the latest user turn and anything after it, before any is cut (build_context)."""
    messages, user_turns = _sent_history(history)
    return sum(map(_size, messages[user_turns[-1] :])) if user_turns else 0


def build_context(system_prompt: str, history: list[Message], budget: int) -> list[Message]:
    """The system prompt plus as much recent history as fits in `budget` characters.

    System and developer messages in the history (Flows' own) are dropped: the system prompt says it all.
    The system prompt is never cut (build_system_prompt's `limit` leaves out facts). The latest user turn
    (and anything after it) is required; if it doesn't fit, its messages are shortened. It always gets a
    sixteenth of the budget, so the agent can still follow the caller when the system prompt takes it all:
    the context then goes over the budget, with a warning. Older turns are dropped oldest first, and kept
    history always starts at a user turn so a tool result is never separated from its tool call.
    """
    if budget < 0:
        raise ValueError("context budget must be non-negative")
    system = {"role": "system", "content": system_prompt}
    messages, user_turns = _sent_history(history)
    latest_user = user_turns[-1] if user_turns else len(messages)
    required = [system, *messages[latest_user:]]
    if sum(_size(message) for message in required) > budget:
        room = max(budget - len(system_prompt), budget // 16)
        fitted = [system, *_truncate_turn(messages[latest_user:], room)]
        if (total := sum(map(_size, fitted))) > budget:  # sizes only: no caller's words, no prompt text
            logger.warning(
                f"The context is {total} characters, over its {budget} budget: "
                f"the system prompt takes {len(system_prompt)}."
            )
        return fitted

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
