"""Runs an agent spec's call flow with Pipecat Flows.

Each step becomes a Flows node whose functions are its ways out: a collection step's save_details, a tool
step's run_<tool>, one function per branch, and its next, fallback and escalation connections. A step's
node is made when the call reaches it, so retries can be counted. The context builder (voice/context.py)
writes what the LLM sees at each step; Flows registers the step's functions and moves between steps.

- call_start passes straight on. greeting and error_handling (with a line) speak it word for word, then
  move on. call_ending is the agent's own turn: it asks if there's anything else, says its closing line in
  the call's language (the step's line is only the meaning), then calls end_call, which ends the call
  once that line has gone to the voice (the "ended" event comes after the "said" closing). After a tool
  step the next reply tells the caller the result first (`tool_outcome`).
- human_handoff (voice/handoff.py): while a person can be offered, the agent asks the caller and, if they
  agree, calls transfer_to_person; otherwise it offers the handoff's fallback. Either way it can end the call
  (end_call). Its line is said only after a transfer worked, so the caller is never told of one that didn't
  happen.
- end_call at every other step too (except a tool step whose tool hasn't run), for a caller who wants to
  finish before the flow's ending: one closing (the model's, or the default line if its reply said nothing),
  then the call ends with no outcome and no "ended" event, as the caller ending it. Refused while a write or a
  transfer is under way, and after a write until the caller speaks again.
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
  clarification {kind}               the agent was told to ask about an unclear turn: "partial" (only the
                                     unclear words) or "repeat" (all of it) (voice/pipeline.py)
  not_understood {turns}             that many turns in a row hardly heard (once, at the limit): the agent
                                     was told to stop asking and take the step's way out, or say it can't
                                     hear the caller
"""

import json
import time
import uuid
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
from voice.context import (
    BRANCHING,
    COLLECTS,
    OPEN_NODE,
    RUNTIME_FIELDS,  # set by trusted code only: not in a tool's function schema, dropped from its args
    USES_TOOL,
    alternative,
    assigned_tools,
    function_name,
    is_read,
    jump_name,
    jump_steps,
    transfer_failed_line,
    way_out,
)
from voice.prompts import (
    DEFAULT_LINES,
    END_CALL_DONE,
    END_CALL_OFFER_FIRST,
    END_CALL_REST,
    END_CALL_UNINTERESTED,
    EXTRA_NOTE,
    HELD_NEXT,
    HELD_NOTE,
    LANGUAGE_NAMES,
    LLM_FALLBACK,
    OFFER_NEXT,
)
from voice.spec import AgentSpec, WorkflowEdge, WorkflowNode, tool_role

SPOKEN = {"greeting", "error_handling"}  # their `say` is said word for word
LANGUAGES = {"te-IN": Language.TE_IN, "hi-IN": Language.HI_IN, "en-IN": Language.EN_IN}
NEXT_DESCRIPTIONS = {
    "confirmation": "Call when the caller confirms everything is right.",
    "knowledge_retrieval": "Call once you've answered from the knowledge search.",
}


class Api(Protocol):
    async def search(self, query: str) -> dict[str, Any]: ...
    async def run_tool(
        self,
        tool_id: str,
        tool_input: dict[str, Any],
        attempt_key: str,
        confirmation: str | None = None,
    ) -> dict[str, Any]: ...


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
    tool_outcome: bool = False  # a tool step just ran: the next reply tells the caller what it did first
    tool_read: bool = False  # that tool only looked something up (context.is_read): not a booking outcome
    tool_pending: str | None = None  # a tool step's tool, until it has run: nothing may be called done
    waiting: str | None = None  # an action asked of the caller (held or to confirm), not yet done: the record
    transfer_failed_note: bool = False  # the next reply says a transfer didn't go through (resumed_node)
    # For the next reply's prompt (voice/pipeline.py, CallReporter "said"; voice/context.py):
    openings: list[str] = field(default_factory=list)  # the first words of the agent's last replies
    # How clearly the caller was heard: kept by the "heard" CallReporter (voice/pipeline.py) with
    # voice/speech.py's heard_words, judged by the ContextBuilder:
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
        can_transfer: bool = True,  # False on a carrier with no transfer (VoiceLink): handoff counts as off
    ):
        self.spec = spec
        self.can_transfer = can_transfer
        self.facts = facts
        self.api = api
        self.transfer = transfer or handoffs.NoTelephony()
        self.now = now
        self.state = CallState(primary_language=spec.languages.primary)
        self._call_key = uuid.uuid4()  # namespace of this call's tool attempt keys
        self._failures: Counter = Counter()  # (tool, input) -> retryable failures so far
        self._proposals: dict[tuple[str, str], tuple[str, int]] = {}  # (tool, input) -> (id, heard_turns)
        self.events: list[dict[str, Any]] = []  # everything that happened, in order
        self.on_event: Callable[[dict[str, Any]], None] | None = None  # e.g. send it to the browser
        self.reply_spoke: Callable[[], bool] = lambda: False  # did this reply say words (voice/pipeline.py)
        self._acting = 0  # writes and transfers under way
        self._held: tuple[tuple[str, str], int] | None = None  # open mode: the held write, caller turns then
        self._offers: dict[str, str] = {}  # open mode, offer tool -> "asked", "declined", "done" or "failed"
        self._asked: dict[str, tuple[tuple[str, str], int]] = {}  # offer tool -> (call, caller turns then)
        self._request_ok = False  # a request write has succeeded this call: extras may be offered now
        self._wrote_at: int | None = None  # events so far when the last write returned
        self._hung_up: NodeConfig | None = None  # the end the caller asked for: nothing moves on from it

    def emit(self, event_type: str, /, **data: Any) -> None:
        event = {"type": event_type, **data}
        self.events.append(event)
        if self.on_event:
            self.on_event(event)

    def node(self) -> WorkflowNode:
        """The step the call is in (open mode's conversation isn't one of the workflow's)."""
        return OPEN_NODE if self.state.node == OPEN_NODE.id else self.spec.node(self.state.node)

    def actions(self) -> list[tuple[str, bool]]:
        """The writes this call has run, as short lines with whether they worked (the call record)."""
        done = []
        for e in self.events:
            tool = self.spec.tool(e["tool"]) if e["type"] == "tool" else None
            if tool and not is_read(tool) and not e.get("needs_confirmation"):
                outcome = e.get("result") if e["ok"] else e.get("error")
                done.append((f"{e['name']}: {str(outcome)[:80]}", bool(e["ok"])))
        return done

    def offers(self) -> list[tuple[str, str]]:
        """The extras offered this call and how it went (the call record)."""
        self._settle(None)
        return [(self.spec.tool(i).name, st) for i, st in self._offers.items() if st != "failed"]

    def _settle(self, current: tuple[str, str] | None) -> None:
        """An offer is declined when a caller turn passed after the one that answers it (the turn after the
        offer) without the same call coming back: its hold or proposal is dropped, it is never offered again.
        The answer's own turn settles nothing (a lookup or other call may come first)."""
        for tid, (ident, turn) in list(self._asked.items()):
            if ident != current and self.state.heard_turns > turn + 1:
                self._offers[tid] = "declined"
                del self._asked[tid]
                if self._held and self._held[0] == ident:
                    self._held = None
                self._proposals.pop(ident, None)
                if (self.state.waiting or "").startswith(self.spec.tool(tid).name + ":"):
                    self.state.waiting = None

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
        if not handoff or not handoff.enabled or not self.can_transfer:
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

    def resumed_node(self) -> NodeConfig:
        """A phone call back with the agent after its transfer failed (voice/bot.py: the session's
        `resume`). It's a new session of the same call, so the greeting isn't said again: the call goes on at
        the step after it, no person is offered any more (handoff status "failed"), and the agent's first
        reply tells the caller the transfer didn't go through and offers the fallback. The dashboard already
        recorded the failure."""
        self.state.handoff_failed = True
        self.state.transfer_failed_note = True
        node = next(n for n in self.spec.workflow.nodes if n.type == "call_start")
        while node.type in ("call_start", "greeting") and (nxt := self._edge(node, "next")):
            node = self.spec.node(nxt.target)
        return self.enter(node.id)

    def enter(self, node_id: str, said: tuple[str, ...] = (), respond: bool = True) -> NodeConfig:
        """The Flows node for a step, with any lines still to be said first."""
        if self._hung_up:  # another function of the same reply must not replace the hang-up
            return self._hung_up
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
        if node.type == "call_ending":  # asks if there's more, closes, end_call
            return self._node(node, [self._end_call_function()], self._speak(said), respond=True)
        if node.type == "human_handoff":  # the agent asks first, or offers the fallback (context.step_task)
            return self._node(node, [self._end_call_function()], self._speak(said), respond=True)
        if node.type in SPOKEN and node.say and nxt:
            # Said as written, then on to the next step; after a greeting the caller speaks first.
            return self.enter(nxt.target, (*said, node.say), respond=respond and node.type != "greeting")

        if self.spec.open_mode:  # every step after the greeting is this one conversation
            return self._open_node(said, respond)
        return self._node(node, self._functions(node), self._speak(said), respond=respond)

    def _open_node(self, said: tuple[str, ...], respond: bool) -> NodeConfig:
        """Open mode: one node where every function stays on offer and none moves the call on."""
        node = OPEN_NODE
        self.state.node, self.state.tool_pending = node.id, None
        self.state.visits[node.id] += 1
        self.emit("step", id=node.id, name=node.name, kind=node.type)
        return self._config(node, self._open_functions(), self._speak(said), respond)

    def _open_functions(self) -> list[FlowsFunctionSchema]:
        fields = {f.name: f for n in self.spec.workflow.nodes if n.type in COLLECTS for f in n.fields or []}
        nodes = [n for n in self.spec.workflow.nodes if n.type in USES_TOOL and n.tool]
        stepped = [self.spec.usable_tool(n.tool) for n in nodes]
        tools = {t.id: t for t in [*stepped, *assigned_tools(self.spec)] if t and tool_role(t) != "record"}
        functions = [self._open_save_function(list(fields.values()))] if fields else []
        functions += [self._assigned_function(t, hold=True) for t in tools.values()]
        return _unique_names([*functions, self._hang_up_function()])

    def _open_save_function(self, fields) -> FlowsFunctionSchema:
        """save_details over every collection step's fields, all optional; later values overwrite."""

        async def handler(args, flow_manager):
            given = {k: v for k, v in args.items() if k in {f.name for f in fields} and v not in (None, "")}
            self.state.collected.update(given)
            self.emit("collected", fields=given)
            return {"saved": sorted(given)}, None

        return FlowsFunctionSchema(
            name="save_details",
            description="Call whenever the caller gives or corrects any of: "
            f"{', '.join(f.name for f in fields)}. Pass only what they said.",
            properties={
                f.name: {
                    "type": "number" if f.type == "number" else "string",
                    "description": f"{f.description} ({f.type})",
                }
                for f in fields
            },
            required=[],
            handler=handler,
        )

    @staticmethod
    def _pends(node: WorkflowNode):
        """A tool step must run its tool before anything is said as done; one that asks the caller itself
        (`expects`) is left free to talk first."""
        return node.type in USES_TOOL and node.tool and not node.expects

    def _node(
        self, node: WorkflowNode, functions: list, pre_actions: list[dict], respond: bool
    ) -> NodeConfig:
        self.state.node = node.id
        pending = self._pends(node)  # a tool the spec lacks can't run: recorded as failed
        self.state.tool_pending = node.tool if pending else None
        if pending and not self.spec.usable_tool(node.tool):
            error = "The tool isn't set up."
            self.emit("tool", tool=node.tool, name=node.tool, input={}, ok=False, error=error, ms=0)
        self.emit("step", id=node.id, name=node.name, kind=node.type)
        return self._config(node, functions, pre_actions, respond)

    def _stay(self, node: WorkflowNode) -> NodeConfig | None:
        """A pending tool step whose tool ran but didn't move on: the caller speaks next, so the same step
        again, now with end_call. Not an entry: no event, no visit."""
        if not self._pends(node):
            return None
        return self._config(node, self._functions(node, ran=True), [], True)

    @staticmethod
    def _config(node: WorkflowNode, functions: list, pre_actions: list[dict], respond: bool) -> NodeConfig:
        return {
            "name": node.id,
            "task_messages": [],  # the context builder writes the step's task (voice/context.py)
            "functions": functions,
            "pre_actions": pre_actions,
            "respond_immediately": respond,
        }

    def _final(self, lines, outcome: str | None) -> NodeConfig:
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

    def _functions(self, node: WorkflowNode, ran: bool = False) -> list[FlowsFunctionSchema]:
        """`ran`: a tool step's tool has run, so it's no longer pending."""
        edges = self.spec.edges_from(node.id)
        nxt = self._edge(node, "next")
        functions = []
        if node.type in USES_TOOL and node.tool and (tool := self.spec.usable_tool(node.tool)):
            functions.append(self._tool_function(node, tool, nxt))
        elif node.type in COLLECTS and node.fields:
            functions.append(self._collect_function(node, nxt))
        elif node.type in BRANCHING:
            functions += [self._go(e, f"Call when: {e.condition}.") for e in edges if e.kind == "branch"]
        elif nxt:
            description = NEXT_DESCRIPTIONS.get(
                node.type,
                f"Call when {nxt.condition}."
                if nxt.condition
                else f"Call when this step (“{node.name}”) is done.",
            )
            functions.append(self._go(nxt, description))
        for e in edges:
            if e.kind == "fallback":
                functions.append(self._go(e, f"Call when {e.condition or 'this step can’t be completed'}."))
            elif e.kind == "escalation":
                functions.append(self._go(e, self._escalation_description(e)))
        if node.type not in ("call_start", "call_ending", "human_handoff"):
            functions += [self._assigned_function(t) for t in assigned_tools(self.spec, node)]
            functions += [self._jump(step) for step, _ in jump_steps(self.spec, node)]
        if ran or not (self._pends(node) and self.spec.usable_tool(node.tool)):
            functions.append(self._hang_up_function())
        return _unique_names(functions)

    def _jump(self, step: WorkflowNode) -> FlowsFunctionSchema:
        """Straight to a write step once the caller approved the read-back. It only moves: the step's
        tool_pending makes the next output the tool call, and nothing is recorded or claimed here."""

        async def handler(args, flow_manager):
            return None, self.enter(step.id)

        return FlowsFunctionSchema(
            name=jump_name(step),
            description=f"Call only right after the caller clearly said yes to your read-back of all the "
            f"details for “{step.name}”.",
            properties={},
            required=[],
            handler=handler,
        )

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
        async def handler(args, flow_manager):
            exit_edge = self._way_out(node)
            self.state.tool_pending = None
            outcome = await self._run(tool, args)
            if outcome.get("needs_confirmation"):
                return self._ask(outcome), self._stay(node)
            self.state.tool_attempts[node.id] += 1
            self.state.tool_read = is_read(tool)
            if outcome.get("ok"):
                self.state.tool_outcome = True  # the next reply tells the caller the result first
                after = self.enter(nxt.target) if nxt else self._stay(node)
                return {"result": outcome.get("result")}, after
            failure = {"error": outcome.get("error") or "The tool didn't work."}
            if (
                outcome.get("retryable") is not False
                and tool.idempotency_mode != "application_key"
                and self.state.tool_attempts[node.id] <= (node.max_retries or 0)
            ):
                return {**failure, "next": "Try once more."}, None
            self.state.tool_outcome = True
            if outcome.get("code") == "slot_unavailable":
                return failure, self._stay(node)  # offer the open times it lists; a yes books again here
            return failure, (self.enter(exit_edge.target) if exit_edge else self._stay(node))

        return self._tool_schema(tool, handler, node.timeout_secs)

    def _assigned_function(self, tool, hold: bool = False) -> FlowsFunctionSchema:
        """A tool the owner assigned (Tools page), callable at every step: the call stays in the step.
        `hold` (open mode): a write is held until the caller says yes."""

        async def handler(args, flow_manager):
            outcome = await self._run(tool, args, hold)
            if outcome.get("held"):
                return outcome, None
            if outcome.get("needs_confirmation"):
                return self._ask(outcome), None
            if hold:  # the next reply tells the caller what it did first
                self.state.tool_outcome, self.state.tool_read = True, is_read(tool)
            if outcome.get("ok"):
                return {"ok": True, "result": outcome.get("result")}, None
            return {"ok": False, "error": outcome.get("error") or "The tool didn't work."}, None

        return self._tool_schema(tool, handler, None, hold)

    def _tool_schema(self, tool, handler, timeout_secs, open_: bool = False) -> FlowsFunctionSchema:
        schema = tool.input_schema.model_dump()
        properties = {k: v for k, v in schema.get("properties", {}).items() if k not in RUNTIME_FIELDS}
        description = (
            f"{tool.description} When to use: {tool.trigger_guidance}"
            if tool.trigger_guidance
            else tool.description
        )
        if open_ and tool_role(tool) == "offer":
            description += EXTRA_NOTE
        # Dates and times are the business's, resolved from today's date in the prompt.
        if "timeZone" in properties:
            zone = self.spec.handoff.timezone if self.spec.handoff else "Asia/Kolkata"
            description += (
                f" Times are in the {zone} time zone: pass timeZone {zone} and startAt/endAt as local time in"
                f" {zone} without Z or offset; dates start from today's date."
            )
        return FlowsFunctionSchema(
            name=f"run_{tool.id}"[:64],
            description=description,
            properties=properties,
            required=[r for r in schema.get("required", []) if r not in RUNTIME_FIELDS],
            handler=handler,
            timeout_secs=timeout_secs,
        )

    # Idempotency across model retries: the attempt key is derived from (call, tool, canonical input), so the
    # same call with the same input returns the stored result instead of writing twice. Only a failure the
    # server says is retryable moves the key on, so a retry after one is a new attempt.
    # Caller consent (caller_confirmation tools; the server enforces it, see integrations/confirmation.ts):
    # the first call returns needs_confirmation and a proposal id, which only this trusted code keeps. It
    # sends caller_confirmed + that id on a retry of the SAME input once a NEW caller turn was heard since
    # the proposal came back. The model never sees the id and has no field to set the flag.
    # Open mode holds every other write in code (`hold`): the first call only returns the details; the same
    # tool and input again after a new caller turn runs it, any other input is a new hold.
    async def _run(self, tool, args: dict[str, Any], hold: bool = False) -> dict[str, Any]:
        args = {k: v for k, v in args.items() if k not in RUNTIME_FIELDS}
        ident = (tool.id, json.dumps(args, sort_keys=True, separators=(",", ":"), default=str))
        if hold:
            self._settle(ident)
        offer = hold and tool_role(tool) == "offer"
        if offer and not is_read(tool):
            if self._request_ok and not self._held and tool.id not in self._offers:
                self._offers[tool.id] = "asked"  # a proactive extra, not one the caller asked for
            if self._offers.get(tool.id) == "asked" and self._asked.get(tool.id, (None,))[0] != ident:
                self._asked[tool.id] = (ident, self.state.heard_turns)
        asked = self._asked.get(tool.id)
        yes = bool(offer and asked and asked[0] == ident and self.state.heard_turns > asked[1])
        if yes and self._held and self._held[0] == ident:
            self._held = None  # an offer's own yes needs no hold (another write may have taken the slot)
        if hold and not yes and not is_read(tool) and tool.confirmation_mode != "caller_confirmation":
            if not self._held or self._held[0] != ident:
                self._held = (ident, self.state.heard_turns)
            if self.state.heard_turns <= self._held[1]:
                summary = f"{tool.name}: " + ", ".join(f"{k}: {v}" for k, v in args.items())
                self.state.waiting = summary
                self.emit(
                    "tool", tool=tool.id, name=tool.name, input=args, ok=False, error=HELD_NOTE, ms=0,
                    needs_confirmation=True,
                )  # fmt: skip
                return {"held": True, "summary": summary, "next": OFFER_NEXT if offer else HELD_NEXT}
            self._held = None
        confirmation = None
        proposal = self._proposals.pop(ident, None)
        if proposal and self.state.heard_turns > proposal[1]:
            confirmation = proposal[0]
        attempt = uuid.uuid5(self._call_key, "|".join((*ident, str(self._failures[ident]))))
        started = time.monotonic()
        write = not is_read(tool)
        self._acting += write
        try:
            outcome = await self.api.run_tool(tool.id, args, str(attempt), confirmation)
        except Exception as error:  # recorded with its kind only (never the message: it could hold a request)
            outcome = {"ok": False, "retryable": False, "error": f"The tool failed ({type(error).__name__})."}
        finally:
            self._acting -= write
        if outcome.get("needs_confirmation"):
            self.state.waiting = f"{tool.name}: {outcome.get('summary') or args}"
        elif write:
            self.state.waiting = None
        if outcome.get("needs_confirmation") and outcome.get("proposal_id"):
            self._proposals[ident] = (outcome["proposal_id"], self.state.heard_turns)
        elif not outcome.get("ok") and outcome.get("retryable") is not False:
            self._failures[ident] += 1
        self.emit(
            "tool",
            tool=tool.id,
            name=tool.name,
            input=args,
            ok=bool(outcome.get("ok")),
            **({"result": outcome.get("result")} if outcome.get("ok") else {"error": outcome.get("error")}),
            ms=round((time.monotonic() - started) * 1000),
            **({"execution": outcome["execution_id"]} if outcome.get("execution_id") else {}),
            **({"needs_confirmation": True} if outcome.get("needs_confirmation") else {}),
            **({"caller_confirmed": True} if confirmation else {}),
        )
        if write and not outcome.get("needs_confirmation"):
            self._wrote_at = len(self.events)
        if hold and not outcome.get("needs_confirmation"):
            if self._offers.get(tool.id) == "asked":
                self._offers[tool.id] = "done" if outcome.get("ok") else "failed"
                self._asked.pop(tool.id, None)
            self._request_ok |= bool(outcome.get("ok")) and tool_role(tool) == "request" and write
        return outcome

    @staticmethod
    def _ask(outcome: dict[str, Any]) -> dict[str, Any]:
        """What the model gets when the caller must agree first: the summary, never the proposal id."""
        return {
            "ok": False,
            "needs_confirmation": True,
            "summary": outcome.get("summary"),
            "next": "Nothing has been done yet. Tell the caller this summary, ask for a clear yes, and "
            "only after they answer call this function again with exactly the same details.",
        }

    def _end_call_function(self) -> FlowsFunctionSchema:
        async def handler(args, flow_manager):
            return None, self._final([], "ended")

        return FlowsFunctionSchema(
            name="end_call",
            description="Call once you've said your closing line and the caller has nothing more.",
            properties={},
            required=[],
            handler=handler,
        )

    def _hang_up_function(self) -> FlowsFunctionSchema:
        """end_call before the flow's ending: the caller wants to finish. No outcome: the flow's end wasn't
        reached."""

        async def handler(args, flow_manager):
            unheard = self._wrote_at is not None and not any(
                e["type"] == "heard" for e in self.events[self._wrote_at :]
            )
            if self._acting or unheard:
                return {"ended": False, "next": "Tell the caller the action's result first."}, None
            silent = not (self.state.ended or self.reply_spoke())
            line = [DEFAULT_LINES["call_ending"][self.state.language]] if silent else []
            self._hung_up = self._final(line, "ended" if self.spec.open_mode else None)
            return None, self._hung_up

        return FlowsFunctionSchema(
            name="end_call",
            description=END_CALL_DONE
            + (END_CALL_UNINTERESTED if self.spec.end_uninterested else "")
            + END_CALL_REST
            + ("" if self.spec.end_uninterested else END_CALL_OFFER_FIRST),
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
        self._acting += 1
        try:
            result = await handoffs.run_transfer(self.transfer, handoff, summary, transcript)
        finally:
            self._acting -= 1
        if result.ok and self.state.ended:  # the call ended (the limit, a hang-up) while the seam waited
            result = handoffs.TransferResult(False, "The call ended before the transfer went through.")
        if not result.ok:
            self.state.handoff_failed = True
            self.emit("handoff_failed", reason=result.reason)
            return {"transferred": False, "say": transfer_failed_line(self.spec)}, None
        self.emit("handoff_succeeded", team=handoff.team)
        node = self.node() if self.state.node else None
        line = node.say if node and node.type == "human_handoff" else None
        return {"transferred": True}, self._final(
            [line or DEFAULT_LINES["human_handoff"][self.state.language]], "handoff"
        )

    # --- functions at every step ---

    def global_functions(self) -> list[FlowsFunctionSchema]:
        functions = []
        if self.spec.handoff and self.spec.handoff.enabled and self.can_transfer:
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

    def llm_failed(self, reason: str) -> str:
        """The model failed or said nothing (voice/llm.py): recorded, and the line to say instead."""
        self.emit("llm_error", error=reason)
        return LLM_FALLBACK[self.handoff_status() == "open"][self.state.language]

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
