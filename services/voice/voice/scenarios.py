"""Scenario tests: an agent's test scenarios (spec.test_scenarios), each played as a text call against the
real call flow. The dashboard judges the results (apps/web/src/server/scenarios/).

A scenario runs like a test-console call in text mode: the same flow, context builder and LLM, no
speech-to-text, a silent TTS. A simulated caller, an LLM told who the caller is and what they want, answers
the agent until the call ends, the caller has nothing more to say, or MAX_CALLER_TURNS. Tools are simulated
too, by an LLM standing in for the business's system, so a test never books or changes anything real.
Knowledge search is the real one (the dashboard's, with local embeddings).

POST /scenarios/run {session, scenario} on the runner, from the dashboard: runs the session's version's
scenario at that index and returns its call events (voice/flow.py). It costs LLM credits: the agent, the
caller and the tools all run on Sarvam.
"""

import asyncio
import json
import os
import time
from typing import Any, Protocol

import aiohttp
from fastapi import FastAPI, HTTPException
from pipecat.flows import FlowManager
from pipecat.frames.frames import (
    ErrorFrame,
    FunctionCallCancelFrame,
    FunctionCallResultFrame,
    FunctionCallsStartedFrame,
    LLMContextFrame,
    LLMFullResponseEndFrame,
    LLMMessagesAppendFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.pipeline.worker import PipelineWorker
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.services.llm_service import LLMService
from pipecat.workers.runner import WorkerRunner
from pydantic import BaseModel

from voice.flow import CallFlow
from voice.pipeline import build_pipeline, make_llm
from voice.runtime_api import RuntimeApi, SessionError, read_session_token
from voice.spec import AgentSpec, TestScenario, Tool
from voice.tts import TextOnlyTTS

MAX_CALLER_TURNS = 10
TURN_TIMEOUT_SECS = 60  # for the agent's whole reply, tools included
SCENARIO_TIMEOUT_SECS = 240  # under the dashboard's 5-minute wait for an answer
QUIET_SECS = 0.5  # nothing moving this long, and no LLM run or function call in flight: the agent is done
SARVAM_URL = "https://api.sarvam.ai/v2/chat/completions"
END = "END"


class Simulator(Protocol):
    async def caller(self, scenario: TestScenario, turns: list[dict[str, str]]) -> str | None:
        """The caller's next words, or None when they're done."""

    async def tool(self, scenario: TestScenario, tool: Tool, tool_input: dict[str, Any]) -> dict[str, Any]:
        """What the business's system returns, as the runtime API does: {ok, result} or {ok: False, error}."""


class SarvamSimulator:
    """Plays the caller and the business's systems with Sarvam's chat API."""

    def __init__(self):
        self._key = os.environ["SARVAM_API_KEY"]
        self._model = os.getenv("SARVAM_LLM_MODEL", "gemma4")

    async def _ask(self, system: str, messages: list[dict[str, str]]) -> str:
        body = {"model": self._model, "max_tokens": 500, "messages": [{"role": "system", "content": system}]}
        body["messages"] += messages
        try:
            async with (
                aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=30)) as http,
                http.post(SARVAM_URL, json=body, headers={"api-subscription-key": self._key}) as response,
            ):
                if response.status != 200:
                    raise ScenarioError(f"The test's simulator (Sarvam) answered {response.status}.")
                answer = await response.json(content_type=None)
            return (answer["choices"][0]["message"].get("content") or "").strip()
        except (aiohttp.ClientError, TimeoutError) as error:
            raise ScenarioError("The test's simulator (Sarvam) couldn't be reached.") from error
        except (KeyError, IndexError, TypeError, AttributeError) as error:
            raise ScenarioError("The test's simulator (Sarvam) gave no answer.") from error

    async def caller(self, scenario: TestScenario, turns: list[dict[str, str]]) -> str | None:
        words = await self._ask(caller_prompt(scenario), caller_messages(turns))
        return None if words.strip(" .\"'").upper() in ("", END) else words

    async def tool(self, scenario: TestScenario, tool: Tool, tool_input: dict[str, Any]) -> dict[str, Any]:
        text = await self._ask(
            tool_prompt(scenario, tool), [{"role": "user", "content": json.dumps(tool_input)}]
        )
        return tool_outcome(text)


def caller_prompt(scenario: TestScenario) -> str:
    return f"""You are testing an AI phone agent by playing a caller. Stay in the role; never mention \
the test.

The test: {scenario.name}
The caller: {scenario.caller}

Talk like a real caller on the phone: short, natural spoken sentences, in the language the agent speaks (or \
the caller's own, if the test says so). Give the details the agent asks for (make up a plausible name, \
phone number or order number) unless the test says the caller doesn't have them. Reply with only the \
caller's next words. When the call is over (the agent said goodbye or is transferring you, or you have \
nothing more to say), reply with exactly: {END}"""


def caller_messages(turns: list[dict[str, str]]) -> list[dict[str, str]]:
    """The call so far from the caller's side: the agent's turns are the "user" messages it answers."""
    messages = [{"role": "user" if t["who"] == "agent" else "assistant", "content": t["text"]} for t in turns]
    if not messages or messages[0]["role"] == "assistant":
        messages.insert(0, {"role": "user", "content": "(The call connects.)"})
    if messages[-1]["role"] == "assistant":
        messages.append({"role": "user", "content": "(The agent says nothing.)"})
    return messages


def tool_prompt(scenario: TestScenario, tool: Tool) -> str:
    return f"""You stand in for a business's system during a test call of its AI phone agent.

The test: {scenario.name}
The caller: {scenario.caller}
The agent should: {scenario.expect}

The agent called the tool "{tool.name}" ({tool.description}); the user message is its input. Reply with \
only JSON: {{"ok": true, "result": <what the system returns, realistic and consistent with the test>}}, or \
{{"ok": false, "error": "<the error>"}} if this test is about this tool failing or the system being down."""


def tool_outcome(text: str) -> dict[str, Any]:
    """The simulated system's JSON as a tool outcome; text that isn't JSON is passed on as the result."""
    try:
        answer = json.loads(text.removeprefix("```json").strip("`\n "))
    except ValueError:
        return {"ok": True, "status": 200, "result": text}
    if isinstance(answer, dict) and answer.get("ok") is False:
        return {"ok": False, "error": str(answer.get("error") or "The system didn't answer.")}
    result = answer.get("result", answer) if isinstance(answer, dict) else answer
    return {"ok": True, "status": 200, "result": json.dumps(result, ensure_ascii=False)}


class ScenarioError(Exception):
    """Why a scenario couldn't be played to the end (not a judgement of the agent)."""


class ScenarioApi:
    """The call's runtime API during a test: knowledge search is the dashboard's; tools are simulated."""

    def __init__(self, spec: AgentSpec, api, simulator: Simulator, scenario: TestScenario):
        self._spec, self._api, self._simulator, self._scenario = spec, api, simulator, scenario
        self.error: str | None = None

    async def search(self, query: str) -> dict[str, Any]:
        return await self._api.search(query)

    async def run_tool(self, tool_id: str, tool_input: dict[str, Any]) -> dict[str, Any]:
        try:
            return await self._simulator.tool(self._scenario, self._spec.tool(tool_id), tool_input)
        except ScenarioError as error:
            self.error = str(error)  # stops the test: the agent's handling of this "failure" isn't real
            return {"ok": False, "error": "The test's simulated system failed."}


class TurnWatcher(BaseObserver):
    """Tells when the agent's turn is over: no LLM run or function call in flight, and no frame moving for
    QUIET_SECS (Flows queues the next step's LLM run within milliseconds of a function's result). Keeps the
    first pipeline error."""

    def __init__(self):
        super().__init__()
        self.runs = 0  # LLM runs asked for and not finished; every run ends with LLMFullResponseEndFrame
        self.calls: set[str] = set()  # function calls running
        self.moved = time.monotonic()
        self.error: str | None = None

    async def on_push_frame(self, data: FramePushed):
        frame = data.frame
        self.moved = time.monotonic()
        if isinstance(frame, LLMContextFrame) and isinstance(data.destination, LLMService):
            self.runs += 1
        elif isinstance(data.source, LLMService):
            if isinstance(frame, LLMFullResponseEndFrame):
                self.runs -= 1
            elif isinstance(frame, FunctionCallsStartedFrame):
                self.calls.update(call.tool_call_id for call in frame.function_calls)
            elif isinstance(frame, FunctionCallResultFrame | FunctionCallCancelFrame):
                self.calls.discard(frame.tool_call_id)
        if isinstance(frame, ErrorFrame) and not self.error:
            self.error = frame.error

    async def settled(self, call: asyncio.Task) -> None:
        """Returns once the agent is done or the call is over; TimeoutError after TURN_TIMEOUT_SECS."""
        deadline = time.monotonic() + TURN_TIMEOUT_SECS
        self.moved = time.monotonic()  # quiet counts from now: a frame just queued hasn't moved yet
        while not call.done() and not self.error:
            idle = self.runs <= 0 and not self.calls and time.monotonic() - self.moved >= QUIET_SECS
            if idle:
                return
            if time.monotonic() > deadline:
                raise TimeoutError
            await asyncio.sleep(0.05)


class _NoTransport:
    """A text call with nobody on the line: the simulated caller's words go straight into the context."""

    def input(self):
        return IdentityFilter()

    def output(self):
        return IdentityFilter()


def conversation(events: list[dict[str, Any]]) -> list[dict[str, str]]:
    """The call's lines, from its heard and said events; one side's consecutive sentences are one turn."""
    turns: list[dict[str, str]] = []
    for event in events:
        if event["type"] in ("heard", "said"):
            who = "caller" if event["type"] == "heard" else "agent"
            if turns and turns[-1]["who"] == who:
                turns[-1]["text"] += " " + event["text"]
            else:
                turns.append({"who": who, "text": event["text"]})
    return turns


async def run_scenario(
    spec: AgentSpec,
    facts: list[dict[str, str]],
    api,
    scenario: TestScenario,
    simulator: Simulator,
    llm: LLMService | None = None,
) -> dict[str, Any]:
    """{name, events, ended_by: "agent" | "caller" | "turn_limit"} or, if it couldn't be played, {name,
    events, error}."""
    tools = ScenarioApi(spec, api, simulator, scenario)
    call = CallFlow(spec, facts, tools)
    built = build_pipeline(
        call, _NoTransport(), stt=IdentityFilter(), llm=llm or make_llm(), tts=TextOnlyTTS()
    )
    watcher = TurnWatcher()
    worker = PipelineWorker(built.pipeline, observers=[watcher], enable_rtvi=False, idle_timeout_secs=None)
    flow = FlowManager(
        llm=built.llm,
        context_aggregator=built.aggregators,
        worker=worker,
        global_functions=call.global_functions(),
    )
    started = asyncio.Event()

    @worker.event_handler("on_pipeline_started")
    async def on_pipeline_started(worker, frame):
        started.set()

    running = asyncio.create_task(WorkerRunner(handle_sigint=False).run(worker))
    result: dict[str, Any] = {"name": scenario.name, "events": call.events}
    try:
        async with asyncio.timeout(SCENARIO_TIMEOUT_SECS):
            await asyncio.wait_for(started.wait(), 10)
            await flow.initialize(call.first_node())
            turns = 0
            while True:
                try:
                    await watcher.settled(running)
                except TimeoutError:
                    raise ScenarioError(
                        f"The agent didn't finish its reply within {TURN_TIMEOUT_SECS} s."
                    ) from None
                if failure := watcher.error or tools.error:
                    raise ScenarioError(failure)
                if call.state.outcome or running.done():  # the agent ended the call (or handed it over)
                    result["ended_by"] = "agent"
                    break
                if turns == MAX_CALLER_TURNS:
                    result["ended_by"] = "turn_limit"
                    break
                words = await simulator.caller(scenario, conversation(call.events))
                if words is None:
                    result["ended_by"] = "caller"
                    break
                turns += 1
                call.emit("heard", text=words)
                await worker.queue_frame(
                    LLMMessagesAppendFrame([{"role": "user", "content": words}], run_llm=True)
                )
    except TimeoutError:
        result["error"] = f"The test took longer than {SCENARIO_TIMEOUT_SECS // 60} minutes."
    except ScenarioError as error:
        result["error"] = str(error)
    finally:
        if not running.done():
            await worker.cancel()
        await asyncio.wait([running], timeout=10)
    return result


class ScenarioRequest(BaseModel):
    session: str
    scenario: int


def add_scenario_route(app: FastAPI) -> None:
    @app.post("/scenarios/run")
    async def run(request: ScenarioRequest) -> dict[str, Any]:
        if not read_session_token(request.session):
            raise HTTPException(401, "This test's session isn't valid. Start it again from the dashboard.")
        if not os.getenv("SARVAM_API_KEY"):
            raise HTTPException(400, "Scenario tests need SARVAM_API_KEY in the repo's .env.")
        api = RuntimeApi(request.session)
        try:
            spec, facts = await api.session()
        except SessionError as error:
            raise HTTPException(400, str(error)) from error
        if not 0 <= request.scenario < len(spec.test_scenarios):
            raise HTTPException(404, "This agent has no such test scenario.")
        scenario = spec.test_scenarios[request.scenario]
        return await run_scenario(spec, facts, api, scenario, SarvamSimulator())
