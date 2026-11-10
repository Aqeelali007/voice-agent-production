"""Context builder: the one place that assembles what the LLM sees. Live calls and evals both use it."""

import json
from typing import Any

from voice.config import AgentConfig
from voice.prompts import (
    AI_DISCLOSURE_RULE,
    BUILT_IN_GUARDRAILS,
    LANGUAGE_NAMES,
    LANGUAGE_RULE,
    NO_KNOWLEDGE,
    SPEAKING_STYLE,
)

Message = dict[str, Any]


def build_system_prompt(config: AgentConfig) -> str:
    # Fixed order: guardrails -> AI disclosure -> agent prompt (role, how to talk) -> knowledge -> flow.
    guardrails = [*BUILT_IN_GUARDRAILS, *config.guardrails]
    style = "\n".join(f"- {line}" for line in [*SPEAKING_STYLE, LANGUAGE_RULE])
    sections = [
        "## Rules\n" + "\n".join(f"- {rule}" for rule in guardrails),
        "## AI disclosure\n" + AI_DISCLOSURE_RULE,
        "## Your role\n" + config.system_prompt,
        "## How you talk\n" + style.format(language=LANGUAGE_NAMES[config.language]),
        "## Knowledge\n" + (config.knowledge.strip() or NO_KNOWLEDGE),
    ]
    if config.flow:
        steps = "\n".join(f"{i}. {step.name}: {step.instruction}" for i, step in enumerate(config.flow, 1))
        sections.append(
            "## Call flow\nGet these done in order, one question at a time. Skip anything the caller has "
            "already told you, and keep it a conversation, not a form:\n" + steps
        )
    return "\n\n".join(sections)


def _size(message: Message) -> int:
    # shortcut: budget counts characters, not tokens; switch to the model's tokenizer if trimming is loose.
    calls = message.get("tool_calls")
    return len(message.get("content") or "") + (len(json.dumps(calls)) if calls else 0)


def _as_sent(message: Message) -> Message:
    # An interrupted assistant turn carries "spoken": the LLM only gets what the caller actually heard.
    if "spoken" not in message:
        return dict(message)
    return {"role": message["role"], "content": message["spoken"]}


def build_context(config: AgentConfig, history: list[Message], budget: int) -> list[Message]:
    """System prompt plus as much recent history as fits in `budget` characters.

    The system prompt and the latest user turn (and anything after it) are always kept, even over budget.
    Older turns are dropped oldest first, and kept history always starts at a user turn so a tool result
    is never separated from its tool call.
    """
    system = {"role": "system", "content": build_system_prompt(config)}
    messages = [_as_sent(m) for m in history]

    user_turns = [i for i, m in enumerate(messages) if m["role"] == "user"]
    latest_user = user_turns[-1] if user_turns else len(messages)

    start, used = latest_user, _size(system) + sum(_size(m) for m in messages[latest_user:])
    while start > 0 and used + _size(messages[start - 1]) <= budget:
        start -= 1
        used += _size(messages[start])
    while start < latest_user and messages[start]["role"] != "user":
        start += 1

    return [system, *messages[start:]]
