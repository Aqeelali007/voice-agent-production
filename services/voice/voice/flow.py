"""Runs an agent spec's call flow with Pipecat Flows.

Each step becomes a Flows node whose functions are its ways out: a collection step's save_details, a tool
step's run_<tool>, one function per branch, and its next, fallback and escalation connections. A step's
node is made when the call reaches it, so retries can be counted. The context builder (voice/context.py)
writes what the LLM sees at each step; Flows registers the step's functions and moves between steps.

- call_start passes straight on. greeting, error_handling (with a line) and call_ending speak their line
  word for word; greeting and error_handling then move on, call_ending ends the call.
- human_handoff (voice/handoff.py): while a person can be offered, the agent asks the caller and, if they
  agree, calls transfer_to_person; otherwise it offers the handoff's fallback. Either way it can end the call
  (end_call). Its line is said only after a transfer worked, so the caller is never told of one that didn't
  happen.
- transfer_to_person, at every step while handoff is enabled: stops the agent speaking, builds the summary
  from the call so far, and runs the transfer seam; outside the team's hours it attempts nothing.
- The call ends once (`end`): the first of the flow's ending, a transfer, the time limit (voice/ending.py)
  and the caller hanging up decides the outcome; later ones change nothing.
- A step with max_retries is entered at most 1 + max_retries times; after that the call takes its fallback
  (or escalation) connection. A tool step retries a failed tool that many times before its fallback.
- post_call_action steps don't run during the call.

Call events (`CallFlow.events`, sent live to the dashboard's test console by voice/bot.py):
  step       {id, name, kind}        the call entered a step
  collected  {fields}                what save_details stored
  tool       {tool, name, input, ok, result | error, ms}
  knowledge  {query, passages | error}
  language   {language, code, source}  a switch: "selected" (test console) or "detected" (set_language)
  language_error {language, error}   a language the agent doesn't speak (the call keeps its language), or
                                     speech-to-text couldn't switch (the rest did; choosing it again retries)
  ended      {outcome}               "ended", "handoff" or "time_limit" (once)
  handoff_requested {reason, summary} the caller agreed to a person; the summary the person gets
  handoff_succeeded {team}           the transfer seam reported success
  handoff_failed {reason}            it didn't: the agent says so and offers the fallback
  time_warning {seconds_left}        the caller was warned that the call's time limit is near
  backchannel {text, language}       a listening sound played while the caller spoke (voice/speech.py)
  clarification {kind}               the agent was told to ask about an unclear turn: "partial" (only the
                                     unclear words) or "repeat" (all of it) (voice/pipeline.py)
  not_understood {turns}             that many turns in a row hardly heard (once, at the limit): the agent
                                     was told to stop asking and take the step's way out, or say it can't
                                     hear the caller
"""

import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

from pipecat.flows import FlowManager, FlowsFunctionSchema, NodeConfig
from pipecat.frames.frames import InterruptionWorkerFrame
from pipecat.processors.frame_processor import FrameDirection
from pipecat.transcriptions.language import Language

from voice import handoff as handoffs
from voice.context import BRANCHING, COLLECTS, USES_TOOL, alternative, function_name, way_out
from voice.prompts import DEFAULT_LINES, LANGUAGE_NAMES
from voice.spec import AgentSpec, WorkflowEdge, WorkflowNode

SPOKEN = {"greeting", "error_handling", "call_ending"}  # their `say` is said word for word
LANGUAGES = {"te-IN": Language.TE_IN, "hi-IN": Language.HI_IN, "en-IN": Language.EN_IN}
NEXT_DESCRIPTIONS = {
    "confirmation": "Call when the caller confirms everything is right.",
    "knowledge_retrieval": "Call once you've answered from the knowledge search.",
}


class Api(Protocol):
    async def search(self, query: str) -> dict[str, Any]: ...
    async def run_tool(self, tool_id: str, tool_input: dict[str, Any]) -> dict[str, Any]: ...


@dataclass
class CallState:
    primary_language: str  # the business's: a call starts in it unless one was chosen
    selected_language: str | None = None  # chosen explicitly (test console): detection never overrides it
    detected_language: str | None = None  # the caller's language as the agent heard it (set_language)
    switches: int = 0  # one more per switch: the STT and TTS follow it (voice/pipeline.py, LanguageSync)
    node: str | None = None  # the step the call is in
    collected: dict[str, Any] = field(default_factory=dict)  # what the caller has given
    visits: Counter = field(default_factory=Counter)
    tool_attempts: Counter = field(default_factory=Counter)
    ended: bool = False  # the call's end is decided (CallFlow.end)
    outcome: str | None = None  # "ended", "handoff" or "time_limit"; None: the caller left
    handoff_failed: bool = False  # a transfer was tried on this call and didn't go through
    time_warning: int | None = None  # seconds left: the next reply warns the caller (voice/ending.py)
    # For the next reply's prompt (voice/speech.py, voice/context.py):
    openings: list[str] = field(default_factory=list)  # the first words of the agent's last replies
    barged_in: bool = False  # the caller's current turn began by interrupting the agent
    pace: str | None = None  # the caller's pace as a prompt hint (prompts.PACE_HINTS)
    # How clearly the caller was heard (voice/speech.py, heard_words; voice/pipeline.py, ContextBuilder):
    heard: list[tuple[str, float | None]] = field(default_factory=list)  # the turn's words and confidence
    heard_turns: int = 0  # caller turns heard so far
    clarity: str | None = None  # the reply's note: "partial", "repeat", "stuck" (stop asking) or none
    unclear_turns: int = 0  # caller turns in a row hardly heard ("repeat"); a clear one resets it

    @property
    def language(self) -> str:
        """The language the call is in: an explicit choice, else the detected one, else the primary."""
        return self.selected_language or self.detected_language or self.primary_language


class CallFlow:
    def __init__(
        self,
        spec: AgentSpec,
        facts: list[dict[str, str]],
        api: Api,
        transfer: handoffs.Transfer | None = None,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ):
        self.spec = spec
        self.facts = facts
        self.api = api
        self.transfer = transfer or handoffs.NoTelephony()
        self.now = now
        self.state = CallState(primary_language=spec.languages.primary)
        self.events: list[dict[str, Any]] = []  # everything that happened, in order
        self.on_event: Callable[[dict[str, Any]], None] | None = None  # e.g. send it to the browser

    def emit(self, event_type: str, /, **data: Any) -> None:
        event = {"type": event_type, **data}
        self.events.append(event)
        if self.on_event:
            self.on_event(event)

    def end(self, outcome: str | None) -> bool:
        """Decides how the call ends, once: the first caller wins and gets True; later ones change nothing.
        `outcome` None: the caller left. Stopping the pipeline is the caller's job (voice/ending.py)."""
        if self.state.ended:
            return False
        self.state.ended, self.state.outcome = True, outcome
        if outcome:
            self.emit("ended", outcome=outcome)
        return True

    def handoff_status(self) -> handoffs.Status:
        """Whether a person can be offered now: "open"; "closed" outside the team's hours; "failed" after a
        transfer on this call didn't go through; "off" when handoff isn't set up or is switched off."""
        handoff = self.spec.handoff
        if not handoff or not handoff.enabled:
            return "off"
        if self.state.handoff_failed:
            return "failed"
        return "open" if handoffs.in_hours(handoff, self.now()) else "closed"

    def _way_out(self, node: WorkflowNode) -> WorkflowEdge | None:
        return way_out(self.spec, node, human=self.handoff_status() == "open")

    # --- entering steps ---

    def first_node(self) -> NodeConfig:
        start = next(n for n in self.spec.workflow.nodes if n.type == "call_start")
        return self.enter(start.id, respond=False)

    def enter(self, node_id: str, said: tuple[str, ...] = (), respond: bool = True) -> NodeConfig:
        """The Flows node for a step, with any lines still to be said first."""
        node = self.spec.node(node_id)
        out_of_tries = (
            node.max_retries is not None
            and node.type not in USES_TOOL
            and self.state.visits[node.id] >= 1 + node.max_retries
        )
        if out_of_tries and (exit_edge := self._way_out(node)):
            return self.enter(exit_edge.target, said, respond)
        self.state.visits[node.id] += 1

        nxt = self._edge(node, "next")
        if node.type == "call_start" and nxt:
            return self.enter(nxt.target, said, respond)
        if node.type == "call_ending":
            line = node.say or DEFAULT_LINES[node.type][self.state.language]
            config = self._node(
                node, [], [*self._speak([*said, line]), {"type": "end_conversation"}], respond=False
            )
            self.end("ended")
            return config
        if node.type == "human_handoff":  # the agent asks first, or offers the fallback (context.step_task)
            return self._node(node, [self._end_call_function()], self._speak(said), respond=True)
        if node.type in SPOKEN and node.say and nxt:
            # Said as written, then on to the next step; after a greeting the caller speaks first.
            return self.enter(nxt.target, (*said, node.say), respond=respond and node.type != "greeting")

        return self._node(node, self._functions(node), self._speak(said), respond=respond)

    def _node(
        self, node: WorkflowNode, functions: list, pre_actions: list[dict], respond: bool
    ) -> NodeConfig:
        self.state.node = node.id
        self.emit("step", id=node.id, name=node.name, kind=node.type)
        return {
            "name": node.id,
            "task_messages": [],  # the context builder writes the step's task (voice/context.py)
            "functions": functions,
            "pre_actions": pre_actions,
            "respond_immediately": respond,
        }

    def _final(self, lines, outcome: str) -> NodeConfig:
        """Says the lines, then ends the call with `outcome` (unless its end was already decided)."""
        self.end(outcome)
        return {
            "name": "end",
            "task_messages": [],
            "functions": [],
            "pre_actions": [*self._speak(lines), {"type": "end_conversation"}],
            "respond_immediately": False,
        }

    @staticmethod
    def _speak(lines) -> list[dict]:
        return [{"type": "tts_say", "text": line} for line in lines]

    def _edge(self, node: WorkflowNode, kind: str) -> WorkflowEdge | None:
        return next((e for e in self.spec.edges_from(node.id) if e.kind == kind), None)

    # --- a step's functions ---

    def _functions(self, node: WorkflowNode) -> list[FlowsFunctionSchema]:
        edges = self.spec.edges_from(node.id)
        nxt = self._edge(node, "next")
        functions = []
        if node.type in USES_TOOL and node.tool and (tool := self.spec.tool(node.tool)):
            functions.append(self._tool_function(node, tool, nxt))
        elif node.type in COLLECTS and node.fields:
            functions.append(self._collect_function(node, nxt))
        elif node.type in BRANCHING:
            functions += [self._go(e, f"Call when: {e.condition}.") for e in edges if e.kind == "branch"]
        elif nxt:
            description = NEXT_DESCRIPTIONS.get(node.type, f"Call when this step (“{node.name}”) is done.")
            functions.append(self._go(nxt, description))
        for e in edges:
            if e.kind == "fallback":
                functions.append(self._go(e, f"Call when {e.condition or 'this step can’t be completed'}."))
            elif e.kind == "escalation":
                functions.append(self._go(e, self._escalation_description(e)))
        return _unique_names(functions)

    def _escalation_description(self, edge: WorkflowEdge) -> str:
        if self.handoff_status() != "open":  # the step it leads to offers the fallback (voice/context.py)
            return (
                "Call when the caller asks for a person; no one can take over, so you'll offer what's "
                "possible."
            )
        return f"Call when {edge.condition or 'the caller needs a person'}."

    def _go(self, edge: WorkflowEdge, description: str) -> FlowsFunctionSchema:
        async def handler(args, flow_manager):
            return None, self.enter(edge.target)

        name = function_name(edge)
        return FlowsFunctionSchema(
            name=name, description=description, properties={}, required=[], handler=handler
        )

    def _collect_function(self, node: WorkflowNode, nxt: WorkflowEdge | None) -> FlowsFunctionSchema:
        fields = node.fields or []

        async def handler(args, flow_manager):
            given = {k: v for k, v in args.items() if v not in (None, "")}
            self.state.collected.update(given)
            self.emit("collected", fields=given)
            return {"saved": sorted(given)}, (self.enter(nxt.target) if nxt else None)

        return FlowsFunctionSchema(
            name="save_details",
            description=f"Call once the caller has given: {', '.join(f.name for f in fields)}.",
            properties={
                f.name: {
                    "type": "number" if f.type == "number" else "string",
                    "description": f"{f.description} ({f.type})",
                }
                for f in fields
            },
            required=[f.name for f in fields if f.required],
            handler=handler,
        )

    def _tool_function(self, node: WorkflowNode, tool, nxt: WorkflowEdge | None) -> FlowsFunctionSchema:
        schema = tool.input_schema.model_dump()

        async def handler(args, flow_manager):
            exit_edge = self._way_out(node)
            self.state.tool_attempts[node.id] += 1
            started = time.monotonic()
            outcome = await self.api.run_tool(tool.id, args)
            self.emit(
                "tool",
                tool=tool.id,
                name=tool.name,
                input=args,
                ok=bool(outcome.get("ok")),
                **(
                    {"result": outcome.get("result")}
                    if outcome.get("ok")
                    else {"error": outcome.get("error")}
                ),
                ms=round((time.monotonic() - started) * 1000),
            )
            if outcome.get("ok"):
                return {"result": outcome.get("result")}, (self.enter(nxt.target) if nxt else None)
            failure = {"error": outcome.get("error") or "The tool didn't work."}
            if self.state.tool_attempts[node.id] <= (node.max_retries or 0):
                return {**failure, "next": "Try once more."}, None
            return failure, (self.enter(exit_edge.target) if exit_edge else None)

        return FlowsFunctionSchema(
            name=f"run_{tool.id}"[:64],
            description=tool.description,
            properties=schema.get("properties", {}),
            required=schema.get("required", []),
            handler=handler,
            timeout_secs=node.timeout_secs,
        )

    def _end_call_function(self) -> FlowsFunctionSchema:
        async def handler(args, flow_manager):
            return None, self._final([], "ended")

        return FlowsFunctionSchema(
            name="end_call",
            description="Call once you've said goodbye and the caller has nothing more.",
            properties={},
            required=[],
            handler=handler,
        )

    # --- handing over to a person (voice/handoff.py) ---

    async def _transfer(self, args, flow_manager):
        # Outside hours, after a failed one, or once the call is ending: nothing is attempted.
        if self.handoff_status() != "open" or self.state.ended:
            say = "No one is available right now" + alternative(self.spec)
            return {"transferred": False, "say": say}, None
        handoff = self.spec.handoff
        worker = getattr(flow_manager, "worker", None)
        if worker:  # stop whatever the agent is saying: the call is about to change hands
            await worker.queue_frame(InterruptionWorkerFrame(), FrameDirection.UPSTREAM)
        reason = str(args.get("reason") or "The caller asked for a person.")[:300]
        summary = handoffs.summary(
            handoff, reason, LANGUAGE_NAMES[self.state.language], self.state.collected, self.events
        )
        self.emit("handoff_requested", reason=reason, summary=summary)
        transcript = [
            {"who": "caller" if e["type"] == "heard" else "agent", "text": e["text"]}
            for e in self.events
            if e["type"] in ("heard", "said")
        ]
        # shortcut: the wait is capped by max_wait_secs only; once telephony exists, cap it at the call's time
        # left too, so the provider isn't left connecting a call the limit has ended.
        result = await handoffs.run_transfer(self.transfer, handoff, summary, transcript)
        if result.ok and self.state.ended:  # the call ended (the limit, a hang-up) while the seam waited
            result = handoffs.TransferResult(False, "The call ended before the transfer went through.")
        if not result.ok:
            self.state.handoff_failed = True
            self.emit("handoff_failed", reason=result.reason)
            return {
                "transferred": False,
                "say": "Tell the caller the transfer didn't go through" + alternative(self.spec),
            }, None
        self.emit("handoff_succeeded", team=handoff.team)
        node = self.spec.node(self.state.node) if self.state.node else None
        line = node.say if node and node.type == "human_handoff" else None
        return {"transferred": True}, self._final(
            [line or DEFAULT_LINES["human_handoff"][self.state.language]], "handoff"
        )

    # --- functions at every step ---

    def global_functions(self) -> list[FlowsFunctionSchema]:
        functions = []
        if self.spec.handoff and self.spec.handoff.enabled:
            functions.append(
                FlowsFunctionSchema(
                    name="transfer_to_person",
                    description="Hand the caller to a person, once they've agreed. You'll be told whether "
                    "it worked.",
                    properties={
                        "reason": {"type": "string", "description": "Why they need a person, in English"}
                    },
                    required=["reason"],
                    handler=self._transfer,
                )
            )
        if self.spec.knowledge_sources:
            functions.append(
                FlowsFunctionSchema(
                    name="search_knowledge",
                    description="Search the business's documents. Write the query in English, even when "
                    "the caller speaks Telugu or Hindi.",
                    properties={
                        "query": {"type": "string", "description": "The caller's question, in English"}
                    },
                    required=["query"],
                    handler=self._search,
                )
            )
        policy = self.spec.languages
        languages = [policy.primary, *policy.secondary]
        if len(languages) > 1 and (policy.allow_switching or policy.auto_detect):
            functions.append(
                FlowsFunctionSchema(
                    name="set_language",
                    description="Switch the language the caller is heard and answered in.",
                    properties={
                        "language": {"type": "string", "enum": [LANGUAGE_NAMES[lang] for lang in languages]}
                    },
                    required=["language"],
                    handler=self._set_language,
                )
            )
        return functions

    async def _search(self, args, flow_manager):
        query = str(args.get("query", ""))
        found = await self.api.search(query)
        self.emit("knowledge", query=query, **found)
        return found

    def languages(self) -> list[str]:
        return [self.spec.languages.primary, *self.spec.languages.secondary]

    def select_language(self, code: Any) -> bool:
        """An explicit choice (the test console): the call switches to it, and detection can't change it."""
        if code not in self.languages():
            self.emit(
                "language_error", language=str(code)[:20], error="This agent doesn't speak that language."
            )
            return False
        self._switch(code, "selected")
        self.state.selected_language = code
        return True

    def language_failed(self, error: str) -> None:
        """Speech-to-text couldn't switch to the call's language (voice/pipeline.py). The prompt and the voice
        did, so the call is in the new language but may not hear it; choosing it again retries."""
        self.emit("language_error", language=LANGUAGE_NAMES[self.state.language], error=error)

    def _switch(self, code: str, source: str) -> None:
        """Call before setting the state. The STT and TTS switch before the next frame reaches them; if
        already in `code`, they're sent it again, which retries a switch that failed."""
        self.state.switches += 1
        if code != self.state.language:
            self.emit("language", language=LANGUAGE_NAMES[code], code=code, source=source)

    async def _set_language(self, args, flow_manager: FlowManager):
        allowed = {LANGUAGE_NAMES[lang]: lang for lang in self.languages()}
        language = allowed.get(args.get("language"))
        if language is None:
            return {"error": f"language must be one of {list(allowed)}"}
        if chosen := self.state.selected_language:  # an explicit choice wins over what the agent hears
            if chosen != language:
                return {"error": f"The caller chose {LANGUAGE_NAMES[chosen]}: keep answering in it."}
            return {"language": args["language"]}
        if language != self.state.language:
            self._switch(language, "detected")
        self.state.detected_language = language
        return {"language": args["language"]}


def choose_language(call: CallFlow, data: Any) -> None:
    """The test console's choice, from the start request's body or its `set-language` message:
    {"language": code}. Without one nothing changes; a code the agent doesn't speak is a language_error
    event."""
    if isinstance(data, dict) and "language" in data:
        call.select_language(data["language"])


def _unique_names(functions: list[FlowsFunctionSchema]) -> list[FlowsFunctionSchema]:
    seen: Counter = Counter()
    for f in functions:
        seen[f.name] += 1
        if seen[f.name] > 1:
            f.name = f"{f.name[:60]}_{seen[f.name]}"
    return functions
