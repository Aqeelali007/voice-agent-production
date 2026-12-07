"""Agent spec v2: the contract with the dashboard. Mirrors packages/agent-config/spec.ts (zod);
tests/test_spec.py runs both against the same fixtures (packages/agent-config/fixtures/spec)."""

from typing import Annotated, Any, Literal

from annotated_types import Ge, Le, MaxLen, MinLen
from pydantic import (
    BaseModel,
    ConfigDict,
    StringConstraints,
    field_validator,
    model_serializer,
    model_validator,
)

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Key = Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]{0,63}$")]
Uuid = Annotated[
    str,
    StringConstraints(
        pattern=r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    ),
]
Language = Literal["te-IN", "hi-IN", "en-IN"]
NodeType = Literal[
    "call_start",
    "greeting",
    "customer_identification",
    "user_input",
    "intent_classification",
    "information_collection",
    "condition",
    "decision_branch",
    "knowledge_retrieval",
    "tool_execution",
    "api_request",
    "llm_response",
    "human_handoff",
    "confirmation",
    "error_handling",
    "retry",
    "call_ending",
    "post_call_action",
]


class _Strict(BaseModel):
    # Same as zod's strictObject with no coercion: unknown fields and wrong types are rejected.
    model_config = ConfigDict(extra="forbid", strict=True)


class ObjectSchema(BaseModel):
    """A JSON Schema describing an object (tool inputs, call outcome); other keys pass through."""

    model_config = ConfigDict(extra="allow", strict=True)
    type: Literal["object"]


class Field(_Strict):
    name: Key
    description: Text
    type: Literal["text", "number", "date", "time", "phone", "email"]
    required: bool


class Position(_Strict):
    x: float
    y: float


class WorkflowNode(_Strict):
    id: Key
    type: NodeType
    name: Text
    purpose: Text | None = None
    instructions: Text | None = None  # what the agent does here
    say: Text | None = None  # what the agent says
    expects: Text | None = None  # what the caller is expected to say
    fields: list[Field] | None = None
    tool: Key | None = None
    timeout_secs: Annotated[int, Ge(1), Le(600)] | None = None
    max_retries: Annotated[int, Ge(0), Le(5)] | None = None
    position: Position | None = None  # editor layout only


class WorkflowEdge(_Strict):
    id: Key
    source: Key
    target: Key
    kind: Literal["next", "branch", "fallback", "escalation"]
    condition: Text | None = None


_TOOL_METADATA_FIELDS = (
    "action_id",
    "connection_required",
    "trigger_guidance",
    "confirmation_mode",
    "idempotency_mode",
    "risk",
    "role",
)


def _omit_null_from_tool_metadata_schema(schema: dict[str, Any]) -> None:
    for field in _TOOL_METADATA_FIELDS:
        property_schema = schema["properties"][field]
        property_schema.pop("default", None)
        alternatives = property_schema.pop("anyOf")
        property_schema.update(next(value for value in alternatives if value.get("type") != "null"))


class Tool(_Strict):
    model_config = ConfigDict(
        extra="forbid",
        strict=True,
        json_schema_extra=_omit_null_from_tool_metadata_schema,
    )

    id: Key
    name: Text
    description: Text
    input_schema: ObjectSchema
    integration_id: Uuid | None  # None until the user connects an integration
    action_id: (
        Literal[
            "execute",
            "check_availability",
            "find_free_slots",
            "create_event",
            "list_events",
            "reschedule_event",
            "cancel_event",
            "append_lead",
            "update_lead",
            "create_lead",
            "send_template",
        ]
        | None
    ) = None
    connection_required: bool | None = None
    trigger_guidance: Text | None = None
    confirmation_mode: Literal["none", "caller_confirmation", "configured"] | None = None
    idempotency_mode: Literal["safe_read", "application_key", "method_dependent"] | None = None
    risk: Literal["low", "medium", "high"] | None = None
    # How open mode uses it: asked for ("request"), offered once after a request is done ("offer"), or left
    # to the web app after the call ("record"). Absent: by action (tool_role).
    role: Literal["request", "offer", "record"] | None = None

    @model_serializer(mode="wrap")
    def _omit_unset_metadata(self, handler: Any) -> Any:
        data = handler(self)
        for field in set(_TOOL_METADATA_FIELDS) - self.model_fields_set:
            data.pop(field, None)
        return data

    @field_validator(*_TOOL_METADATA_FIELDS, mode="before")
    @classmethod
    def _metadata_is_not_nullable_when_supplied(cls, value: Any) -> Any:
        if value is None:
            raise ValueError("Optional tool metadata must be omitted rather than null.")
        return value


class Agent(_Strict):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    type: Literal[
        "customer_support",
        "sales",
        "receptionist",
        "personal_assistant",
        "appointment_booking",
        "lead_generation",
        "technical_support",
        "order_management",
        "real_estate",
        "custom",
    ]
    description: Text
    purpose: Text


class Personality(_Strict):
    tone: Text
    style: Text
    formality: Literal["casual", "neutral", "formal"]


class Languages(_Strict):
    primary: Language
    secondary: list[Language]
    auto_detect: bool
    allow_switching: bool
    keep_english_terms: bool

    @model_validator(mode="after")
    def _primary_not_secondary(self):
        if self.primary in self.secondary:
            raise ValueError("The primary language can't also be a secondary language.")
        return self


class Ambience(_Strict):
    sound: Literal["call_center", "general_store", "hotel", "office", "quiet"]
    volume: Annotated[float, Ge(0), Le(1)]


class Voice(_Strict):
    provider: Literal["sarvam", "cartesia"]
    voice_id: Text
    speed: Annotated[float, Ge(0.5), Le(2)]
    pitch: Annotated[float, Ge(-0.75), Le(0.75)] | None = None  # Sarvam bulbul:v4-flash voices
    expressiveness: Annotated[float, Ge(0.01), Le(1)] | None = None  # Sarvam bulbul:v3 ("temperature")
    ambience: Ambience | None = None  # optional background sound under the voice
    polish: bool = False  # the "Voice filter" toggle (voice/polish.py)


class Backchannel(_Strict):
    enabled: bool
    min_speech_secs: Annotated[float, Ge(2), Le(10)]
    cooldown_secs: Annotated[float, Ge(4), Le(60)]


def _short_text(max_length: int):
    return Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=max_length)]


class Pronunciation(_Strict):
    word: _short_text(60)
    say_as: _short_text(120)


class Speech(_Strict):
    """How the agent delivers speech (voice/speech.py)."""

    backchannel: Backchannel
    match_caller_pace: bool  # speed up or slow down by up to 10% with the caller
    honorific: _short_text(40) | None = None  # how to address callers, e.g. "అండి", "जी"
    pronunciations: Annotated[list[Pronunciation], MaxLen(50)]


# A spec without `speech` (as DEFAULT_SPEECH in spec.ts).
DEFAULT_SPEECH = Speech(
    backchannel=Backchannel(enabled=False, min_speech_secs=3, cooldown_secs=8),
    match_caller_pace=True,
    pronunciations=[],
)


class CallLimit(_Strict):
    """How long a call may last (voice/ending.py): it ends at max_seconds, warning warn_seconds before."""

    max_seconds: Annotated[int, Ge(60), Le(7200)]
    warn_seconds: Annotated[int, Ge(0), Le(600)]  # 0: no warning

    @model_validator(mode="after")
    def _warning_first(self):
        if self.warn_seconds >= self.max_seconds:
            raise ValueError("The warning must come before the end of the call.")
        return self


Weekday = Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
Time = Annotated[str, StringConstraints(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
# IANA names (spec.ts checks them against the time zone database; this side can't on Windows, see handoff.py).
Timezone = Annotated[str, StringConstraints(pattern=r"^(UTC|[A-Za-z_]+(/[A-Za-z0-9_+-]+)+)$", max_length=64)]


class HandoffHours(_Strict):
    days: Annotated[list[Weekday], MinLen(1), MaxLen(7)]
    opens: Time
    closes: Time  # before `opens`: overnight, closing the next day

    @model_validator(mode="after")
    def _check(self):
        if self.opens == self.closes:
            raise ValueError("Opening and closing times must differ.")
        if len(set(self.days)) != len(self.days):
            raise ValueError("A day is listed twice.")
        return self


class Handoff(_Strict):
    """Handing a caller to a person (voice/handoff.py): the settings every transfer runs with."""

    enabled: bool
    team: _short_text(80) | None = None
    destination: _short_text(200) | None = None  # never in the prompt
    hours: Annotated[list[HandoffHours], MaxLen(14)]  # none: any time
    timezone: Timezone
    max_wait_secs: Annotated[int, Ge(10), Le(600)]
    fallback: Literal["callback", "message", "end"]
    callback_allowed: bool

    @model_validator(mode="after")
    def _check(self):
        if self.enabled and not self.destination:
            raise ValueError("Say where transfers go.")
        if self.fallback == "callback" and not self.callback_allowed:
            raise ValueError("A call back can't be the fallback unless call backs are allowed.")
        return self


class Workflow(_Strict):
    nodes: Annotated[list[WorkflowNode], MinLen(1)]
    edges: list[WorkflowEdge]


class KnowledgeSource(_Strict):
    document_id: Uuid


class EscalationRule(_Strict):
    when: Text
    action: Literal["transfer", "callback", "ticket"]
    target: Text | None = None


class PostCallAction(_Strict):
    type: Literal["summary", "webhook", "tool"]
    description: Text
    tool: Key | None = None


class TestScenario(_Strict):
    __test__ = False  # not a pytest class
    name: Text
    caller: Text
    expect: Text


class Conversation(_Strict):
    """How the call runs (voice/flow.py): "guided" walks the workflow; "open" talks freely with every tool."""

    mode: Literal["guided", "open"]
    end_uninterested: bool  # end the call for a caller with no interest in anything offered


class AgentSpec(_Strict):
    spec_version: Literal[2]
    agent: Agent
    personality: Personality
    prompt: _short_text(12_000) | None = None  # said to the LLM word for word (voice/context.py)
    languages: Languages
    voice: Voice
    speech: Speech | None = None
    call_limit: CallLimit | None = None
    handoff: Handoff | None = None
    conversation: Conversation | None = None  # absent: guided, calls aren't ended for no interest
    objectives: list[Text]
    workflow: Workflow
    knowledge_sources: list[KnowledgeSource]
    tools: list[Tool]
    guardrails: list[Text]
    escalation_rules: list[EscalationRule]
    post_call_actions: list[PostCallAction]
    outcome_schema: ObjectSchema
    test_scenarios: list[TestScenario]

    @property
    def effective_speech(self) -> Speech:
        """The speech settings in effect: the spec's, or the defaults when it has none."""
        return self.speech or DEFAULT_SPEECH

    @property
    def open_mode(self) -> bool:
        return bool(self.conversation and self.conversation.mode == "open")

    @property
    def end_uninterested(self) -> bool:
        return bool(self.conversation and self.conversation.end_uninterested)

    def node(self, node_id: str) -> WorkflowNode:
        return next(n for n in self.workflow.nodes if n.id == node_id)

    def tool(self, tool_id: str) -> Tool | None:
        return next((t for t in self.tools if t.id == tool_id), None)

    def usable_tool(self, tool_id: str) -> Tool | None:
        """The tool if it is connected to an integration; one that isn't can't run (the web app refuses)."""
        tool = self.tool(tool_id)
        return tool if tool and tool.integration_id else None

    def edges_from(self, node_id: str) -> list[WorkflowEdge]:
        return [e for e in self.workflow.edges if e.source == node_id]


def parse_spec(data: Any) -> AgentSpec:
    return AgentSpec.model_validate(data)


def tool_role(tool: Tool) -> str:
    """The tool's role in open mode: its own, else by action (same defaults as the web app)."""
    if tool.role:
        return tool.role
    if tool.action_id == "send_template":
        return "offer"
    return "record" if tool.action_id in ("append_lead", "update_lead", "create_lead") else "request"
