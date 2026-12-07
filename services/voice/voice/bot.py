"""Voice bot: one call per browser connection (SmallWebRTC) or per Vobiz phone stream (a WebSocket).

Flow: the agent's Test page in the dashboard asks for a session token, then connects to the runner's /start
with {session, mode}; the runner hands that body to bot() as runner_args.body. bot() checks the token,
fetches the agent version's spec and business facts from the dashboard (voice/runtime_api.py), compiles the
call flow (voice/flow.py) and runs it with Pipecat Flows.
Phone calls: Vobiz opens wss://<runtime>/vobiz/ws?token=<session token> (the dashboard's answer XML says so)
and phone_call() runs the same call (CallRun) over it, with voice/vobiz.py's serializer and transfer. A call
back from a failed transfer is a second stream for the same call, whose token says `resume`.

Modes: "voice" (mic, speech-to-text and TTS) and "text" (typed messages over RTVI send-text; no
speech-to-text, and a silent TTS, so only the LLM is paid for). Both run the same flow. The call's events
(voice/flow.py) and each turn's latency go to the browser as RTVI server messages, in order, and to the
dashboard's call history when the call ends.
Ending: the spec's time limit runs from the call's start, in this process (voice/ending.py); every end goes
through the same hang-up seam, and how the call ended is decided once (CallFlow.end).
Run: uv run python -m voice.bot -t webrtc
"""

import asyncio
import json
import logging
import re
import time
from contextlib import asynccontextmanager
from time import monotonic

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket
from loguru import logger
from pipecat.flows import FlowManager
from pipecat.frames.frames import LLMRunFrame
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport
from pipecat.workers.runner import WorkerRunner

from voice import voicelink
from voice.ambience import make_ambience_mixer
from voice.ending import PipelineHangup, enforce_call_limit
from voice.flow import CallFlow, choose_language
from voice.handoff import Transfer
from voice.pipeline import build_pipeline, make_latency_observer
from voice.runtime_api import RuntimeApi, SessionError, described, read_session_token, voicelink_connect
from voice.tts import SAMPLE_RATE, TextOnlyTTS
from voice.vobiz import VobizFrameSerializer, VobizTransfer, read_start
from voice.voicelink import VoiceLinkFrameSerializer

load_dotenv(override=True)

QUERY = re.compile(r"(/[^\s?\"]*)\?[^\s\"]*")
LIVE_PHONE_CALLS: dict[str, WebSocket] = {}  # each call's open Vobiz stream in this process


class HideQueryStrings(logging.Filter):
    """Uvicorn logs each request's and WebSocket's path with its query string; a phone call's session token
    is in /vobiz/ws?token=…, so the query is cut from those lines (the path stays)."""

    def filter(self, record: logging.LogRecord) -> bool:
        # Each string is cleaned where it is, so the args keep their shape: uvicorn's access formatter unpacks
        # five of them (client, method, path, HTTP version, status).
        def clean(value):
            return QUERY.sub(r"\1", value) if isinstance(value, str) and "?" in value else value

        record.msg = clean(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(clean(arg) for arg in record.args)
        elif isinstance(record.args, dict):
            record.args = {key: clean(value) for key, value in record.args.items()}
        return True


def hide_query_strings() -> None:
    """On the loggers uvicorn writes paths to (access lines, and WebSocket accepts/refusals on uvicorn.error).
    Logger filters outlive uvicorn's own logging setup, which only replaces handlers."""
    for name in ("uvicorn.access", "uvicorn.error", "uvicorn"):
        logger_ = logging.getLogger(name)
        if not any(isinstance(f, HideQueryStrings) for f in logger_.filters):
            logger_.addFilter(HideQueryStrings())


LIVE_RUNS: set["CallRun"] = set()  # calls running in this process, ended and reported when it stops
SAVE_EVERY_SECS = 5  # the call so far is saved at most this often while it changes
STOPPED = "voice service stopped"
SHUTDOWN_SECS = 10  # how long a stopping service waits for its calls' reports


class CallRun:
    """One call's pipeline, flow, time limit and call record, the same for a browser or a phone call; the
    transport's own events are wired by bot() and phone_call()."""

    def __init__(
        self,
        api,
        spec,
        facts,
        transport,
        *,
        transfer: Transfer | None = None,
        rtvi=True,
        call_id: str | None = None,  # for the log
        can_transfer: bool = True,
        max_seconds: int
        | None = None,  # a phone token's cap on the call (credit left), under the spec's limit
        **services,
    ):
        self.api, self.call_id, self.max_seconds = api, call_id, max_seconds
        self.call = CallFlow(spec, facts, api, transfer, can_transfer=can_transfer)
        built = build_pipeline(self.call, transport, **services)
        # latency.turns keeps every turn's old figures plus an additive, content-free stage trace.
        self.latency = make_latency_observer()
        self.worker = PipelineWorker(
            built.pipeline,
            # The caller's audio comes in at 16 kHz for speech-to-text (a phone stream is brought to it by
            # its serializer); the voice goes out at the TTS rate, as on a phone.
            params=PipelineParams(
                enable_metrics=True, audio_in_sample_rate=16000, audio_out_sample_rate=SAMPLE_RATE
            ),
            observers=[self.latency],
            enable_rtvi=rtvi,  # RTVI is the browser's; a phone has no client to talk to
        )
        self.flow = FlowManager(
            llm=built.llm,
            context_aggregator=built.aggregators,
            worker=self.worker,
            global_functions=self.call.global_functions(),
        )
        self.hangup = PipelineHangup(self.worker)
        self.tasks: list[asyncio.Task] = []  # the time limit and the like: cancelled when the call ends
        self.started: list[asyncio.Task] = []  # the call's start, reported when the caller connects
        self.over = asyncio.Event()  # the call has ended: no more attempts to report its start
        self.phone = False
        self.stopped: str | None = None  # why the service ended this call, for its failure reason
        self.reported = asyncio.Event()  # the end report was sent (or given up on)
        self.save_now = asyncio.Event()  # the caller left: save the call so far at once
        # When the transport connected, and when the connection ended, whichever says so first: the caller's
        # side closing it, the pipeline finishing (our stop is sent and the socket closed, before any clearing
        # up), or the run ending.
        self.connected_at: float | None = None
        self.disconnected_at: float | None = None

        @self.worker.event_handler("on_pipeline_finished")
        async def on_pipeline_finished(worker, frame):
            self._disconnected()

    def connected(self, mode: str, channel: str | None = None) -> None:
        """Call history (the dashboard's /api/runtime/call) and the time limit start with the connection,
        not when the client says it's ready: a client that never does is still timed. Once per call."""
        if self.started:
            return
        self.phone = channel == "phone"
        self.connected_at = monotonic()
        start = self.api.start_call(mode, *([channel] if channel else []), stop=self.over)
        self.started.append(asyncio.create_task(start))
        self.tasks.append(asyncio.create_task(self._time_call(time.time())))
        self.tasks.append(asyncio.create_task(self._save_progress()))

    def _snapshot(self) -> dict:
        state = self.call.state
        return {"language": state.language, "collected": state.collected, "events": self.call.events}

    async def _save_progress(self) -> None:
        """While the call runs, saves what happened so far (PUT /api/runtime/call, which never ends the call)
        when it changed, at most every SAVE_EVERY_SECS and at once when the caller leaves, so a crash or a
        killed service still leaves the transcript. The end report replaces it. Best effort."""
        await asyncio.wait(self.started)  # the dashboard has the call's row only after its start
        saved = None
        while True:
            try:
                await asyncio.wait_for(self.save_now.wait(), SAVE_EVERY_SECS)
            except TimeoutError:
                pass
            self.save_now.clear()
            try:
                snapshot = self._snapshot()
                key = json.dumps(snapshot, sort_keys=True, default=str)
                if key != saved:
                    await self.api.report_call("PUT", snapshot)
                    saved = key
            except Exception as error:  # a value JSON can't hold: the end report will say
                logger.warning(f"call progress not saved: {type(error).__name__}")

    def _disconnected(self) -> None:
        if self.disconnected_at is None:
            self.disconnected_at = monotonic()

    async def _time_call(self, connected: float):
        async def remind():
            await self.worker.queue_frames([LLMRunFrame()])

        def time_from(started_at: float) -> asyncio.Task:
            limit = enforce_call_limit(
                self.call, self.hangup, remind, started_at=started_at, cap=self.max_seconds
            )
            self.tasks.append(task := asyncio.create_task(limit))
            return task

        # From the connection at once: the start report can take seconds. If the dashboard then says the call
        # started earlier (a reconnect keeps the first start), from then: the time left only gets shorter, so
        # the warning is never said twice. Awaiting the report itself would cancel it along with this task.
        limit = time_from(connected)
        await asyncio.wait(self.started)
        started_at = self.started[0].result()
        if started_at and started_at < connected:
            limit.cancel()
            time_from(started_at)

    async def left(self) -> None:
        self._disconnected()
        self.save_now.set()
        self.call.end(None)  # the caller left, unless the call's end was already decided
        logger.info(f"client disconnected, outcome: {self.call.state.outcome or 'hung up'}")
        await self.hangup.cancel()

    async def run(self, handle_sigint: bool = False, before_report=None) -> None:
        """Runs the call, then reports how it ended. `before_report`: what must happen first (a phone call's
        hang-up safeguard: the dashboard accepts it only while the call is still in progress). A phone call's
        report says how long it was connected, so it can be charged if its start report was lost. An attempt
        at that still in flight finishes first (within seconds), so it doesn't arrive after the end."""
        failure = None
        LIVE_RUNS.add(self)
        try:
            await WorkerRunner(handle_sigint=handle_sigint).run(self.worker)
        except Exception as error:
            failure = str(error)
            raise
        finally:
            if asyncio.current_task().cancelling():  # cancelled, even if the runner swallowed it
                self.stopped = self.stopped or STOPPED
            LIVE_RUNS.discard(self)
            self._disconnected()
            self.over.set()
            for task in self.tasks:
                task.cancel()
            try:
                # shielded: a second cancel (the loop closing) doesn't drop the report
                await asyncio.shield(asyncio.ensure_future(self._report(failure, before_report)))
            finally:
                self.reported.set()

    async def _report(self, failure: str | None, before_report) -> None:
        """The end report. Every step is guarded: whatever fails, the report is still tried."""
        try:
            if before_report:
                await before_report()
        except Exception as error:
            logger.warning(f"call {self.call_id}: before the end report: {type(error).__name__}")
        if not self.started:  # the call never connected: nothing was started, so nothing to end
            return
        try:
            await asyncio.wait(self.started)
            call = self.call
            record = {
                "status": "failed" if failure else "ended",
                "language": call.state.language,
                "outcome": call.state.outcome,
                "collected": call.state.collected,
                "events": call.events,
                "latency": self.latency.turns,
                "failure_reason": failure or self.stopped,
            }
            if self.phone:
                # never negative, even if the connection's event came after the end's: it would be refused
                seconds = max(0.0, (self.disconnected_at or 0.0) - (self.connected_at or 0.0))
                record["connected_seconds"] = round(seconds, 3)
            saved = await self.api.report_call("PATCH", record)
            if self.phone and saved is None and self.started[0].result() is None:
                logger.warning(
                    f"call {self.call_id}: neither its start nor its end could be reported, "
                    "so it may not be charged"
                )
        except Exception as error:
            logger.warning(f"call {self.call_id}: end report failed: {type(error).__name__}")


async def stop_calls(wait: float = SHUTDOWN_SECS) -> None:
    """The service is stopping: ends every running call with a clear reason and waits (up to `wait`) for
    their end reports, so none vanishes. Run from the server's shutdown."""
    runs = list(LIVE_RUNS)
    for run in runs:
        run.stopped = run.stopped or STOPPED
    await asyncio.gather(*(run.hangup.cancel() for run in runs), return_exceptions=True)
    if runs:
        await asyncio.wait([asyncio.ensure_future(r.reported.wait()) for r in runs], timeout=wait)


def add_shutdown_hook(app: FastAPI) -> None:
    """Runs stop_calls when the server stops, around whatever lifespan the app has (this FastAPI has no
    on_event/add_event_handler; Pipecat's runner adds its own lifespans around this one)."""
    inner = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(app):
        async with inner(app):
            try:
                yield
            finally:
                await stop_calls()

    app.router.lifespan_context = lifespan


async def bot(runner_args: RunnerArguments):
    body = getattr(runner_args, "body", None) or {}
    token = body.get("session")
    session = read_session_token(token)
    if not session or session.get("channel") == "phone":  # a phone call's token is for its Vobiz stream only
        logger.warning("call refused: no valid session token")
        return
    api = RuntimeApi(token)
    try:
        spec, facts = await api.session()
    except SessionError as error:
        logger.warning(f"call refused: {error}")
        return
    text_mode = body.get("mode") == "text"

    transport = await create_transport(
        runner_args,
        {
            "webrtc": lambda: TransportParams(
                audio_in_enabled=True,
                audio_out_enabled=True,
                audio_out_mixer=make_ambience_mixer(spec.voice.ambience),
            )
        },
    )
    run = CallRun(
        api, spec, facts, transport, **({"stt": IdentityFilter(), "tts": TextOnlyTTS()} if text_mode else {})
    )
    call, worker = run.call, run.worker

    # Events are queued as they happen and sent one by one, so the browser sees them in order.
    outbox: asyncio.Queue = asyncio.Queue()
    call.on_event = outbox.put_nowait

    async def send_events():
        while True:
            event = await outbox.get()
            await worker.queue_frames([RTVIServerMessageFrame(data={"event": event})])

    @run.latency.event_handler("on_turn_latency")
    async def on_turn_latency(observer, figures):
        await worker.queue_frames([RTVIServerMessageFrame(data={"latency": figures})])

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        mode = "text" if text_mode else "voice"
        logger.info(f"client connected, agent: {spec.agent.name}, mode: {mode}")
        run.connected(mode)

    # The conversation starts once the browser is ready for messages: text sent before that never shows (a
    # fast TTS, like text mode's, would otherwise lose the greeting).
    @worker.rtvi.event_handler("on_client_ready")
    async def on_client_ready(rtvi):
        # The test console's language, kept across reconnects; now, so a language_error reaches the browser.
        choose_language(call, body)
        await run.flow.initialize(call.first_node())  # says the greeting, then waits for the caller

    @worker.rtvi.event_handler("on_client_message")
    async def on_client_message(rtvi, message):
        # The test console's language selector: the STT, TTS and prompt switch before the next turn.
        if message.type == "set-language":
            choose_language(call, message.data)

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        await run.left()

    run.tasks.append(asyncio.create_task(send_events()))
    await run.run(runner_args.handle_sigint)


async def phone_call(websocket: WebSocket, carrier: str = "vobiz") -> None:
    """A Vobiz (or, carrier "voicelink", a VoiceLink: voice/voicelink.py) media stream, accepted: the token
    (?token=, the dashboard's signed session) is checked like a browser's, then the stream's start event is
    read and the call runs. The greeting plays as the stream starts;
    the caller hanging up closes the socket and ends the call (outcome None, as a browser leaving).
    The socket closing while a transfer is in progress is Vobiz moving the caller to the person: this session
    ends as a handoff. A session whose token says `resume: "transfer_failed"` is the call back from a transfer
    that failed: no greeting, the agent says so and offers the fallback (voice/flow.py resumed_node).
    When the call ends here (our "stop": the agent, the time limit), the dashboard is also asked to hang it
    up on Vobiz (contract C4); not when the caller or a transfer closed the socket, nor once a person has it.
    The token is never logged (uvicorn's lines lose their query: hide_query_strings). It's a phone token only,
    and one stream per call at a time in this process: a second socket for a call that has one is refused.
    A token's `carrier` (absent: Vobiz) must be the route's."""
    token = websocket.query_params.get("token")
    session = read_session_token(token)
    if not session or session.get("channel") != "phone" or (session.get("carrier") or "vobiz") != carrier:
        logger.warning("phone call refused: no valid session token")
        await websocket.close(code=1008)
        return
    await _live_phone_call(websocket, token, session, carrier)


async def voicelink_call(websocket: WebSocket) -> None:
    """A VoiceLink media stream, accepted. The URL holds only a short ticket (?t= an outbound call's, ?w= a
    workspace's, for inbound), as VoiceLink caps the URL at 255 characters. The start is read first, then
    the dashboard swaps ticket and numbers for the signed session token, checked here like Vobiz's. Any
    refusal closes the socket (1008) and logs no ticket, token or number (hide_query_strings)."""
    ticket, workspace = websocket.query_params.get("t"), websocket.query_params.get("w")
    if bool(ticket) == bool(workspace):  # exactly one
        logger.warning("voicelink call refused: no valid ticket")
        await websocket.close(code=1008)
        return
    try:
        stream = await voicelink.read_start(websocket)
    except Exception as error:
        why = error if isinstance(error, ValueError) else described(error)
        logger.warning(f"phone call refused: {why}")
        await websocket.close(code=1011)
        return
    body = {"ticket": ticket} if ticket else {"workspace": workspace}
    body |= {
        k: v for k, v in {"to": stream.to, "from": stream.caller, "callSid": stream.call_id}.items() if v
    }
    token = await voicelink_connect(body)
    session = read_session_token(token)
    if not session or session.get("channel") != "phone" or session.get("carrier") != "voicelink":
        logger.warning("voicelink call refused: no valid session token")
        await websocket.close(code=1008)
        return
    await _live_phone_call(websocket, token, session, "voicelink", stream)


async def _live_phone_call(websocket, token: str, session: dict, carrier: str, stream=None) -> None:
    call_id = str(session.get("call") or session.get("sid"))
    if call_id in LIVE_PHONE_CALLS:
        logger.warning("phone call refused: the call already has a stream")
        await websocket.close(code=1008)
        return
    LIVE_PHONE_CALLS[call_id] = websocket

    def release():  # the socket is gone: a new stream for the call (back from a transfer) may connect
        if LIVE_PHONE_CALLS.get(call_id) is websocket:
            del LIVE_PHONE_CALLS[call_id]

    try:
        await _phone_call(websocket, token, session, release, carrier, stream)
    finally:
        release()


def call_cap(session: dict) -> int | None:
    """The token's optional `max_seconds` (credit left): a positive integer, else no cap."""
    cap = session.get("max_seconds")
    return cap if isinstance(cap, int) and not isinstance(cap, bool) and cap > 0 else None


async def _phone_call(
    websocket: WebSocket, token: str, session: dict, release, carrier: str = "vobiz", stream=None
) -> None:
    api = RuntimeApi(token)
    link = carrier == "voicelink"
    try:
        spec, facts = await api.session()
        stream = stream or await (voicelink.read_start if link else read_start)(websocket)
    except Exception as error:  # the dashboard refused, or Vobiz sent no usable start
        why = error if isinstance(error, SessionError | ValueError) else described(error)  # never a repr
        logger.warning(f"phone call refused: {why}")
        await websocket.close(code=1011)
        return
    serializer = VoiceLinkFrameSerializer(stream) if link else VobizFrameSerializer(stream)
    transport = FastAPIWebsocketTransport(
        websocket,
        FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_out_enabled=True,
            serializer=serializer,
            audio_out_mixer=make_ambience_mixer(spec.voice.ambience),
        ),
    )
    transfer = None if link else VobizTransfer(api)  # VoiceLink can't transfer: the flow offers no person
    call_id = str(session.get("call") or session.get("sid"))
    run = CallRun(
        api,
        spec,
        facts,
        transport,
        transfer=transfer,
        rtvi=False,
        call_id=call_id,
        can_transfer=not link,
        max_seconds=call_cap(session),
    )
    resume = not link and session.get("resume") == "transfer_failed"
    caller_left = False

    def on_event(event):
        if event["type"] == "handoff_succeeded":  # Vobiz has bridged the caller: ending ours mustn't hang up
            serializer.hang_up = False

    run.call.on_event = on_event

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info(f"phone call connected, agent: {spec.agent.name}, stream: {stream.stream_id}")
        run.connected("voice", "phone")
        # Says the greeting (or, back from a failed transfer, the agent's reply about it), then waits for the
        # caller. Not awaited here: initialize waits until it's said, and the transport's cleanup waits for
        # this handler, so a caller hanging up meanwhile would leave the call hanging.
        node = run.call.resumed_node() if resume else run.call.first_node()
        run.tasks.append(asyncio.create_task(run.flow.initialize(node)))

    async def caller_gone():
        nonlocal caller_left
        release()
        caller_left = (
            link or not serializer.stopped
        )  # Vobiz closed it first: the caller hung up, or a transfer
        if (
            transfer and transfer.in_progress
        ):  # Vobiz moved the caller to the person being dialled: not the caller leaving
            run.call.end("handoff")
        await run.left()

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        await caller_gone()

    if link:  # VoiceLink's `stop` is the caller hanging up: recorded as the socket closing is
        serializer.on_stop = caller_gone

    async def hang_up():  # our "stop" ended the call: make sure Vobiz has (contract C4)
        if not link and serializer.stopped and not caller_left:
            await api.hangup()

    await run.run(before_report=hang_up)


def add_voicelink_route(app: FastAPI) -> None:
    hide_query_strings()

    @app.websocket("/voicelink/ws")
    async def voicelink_ws(websocket: WebSocket):
        await websocket.accept()
        await voicelink_call(websocket)


def add_vobiz_route(app: FastAPI) -> None:
    hide_query_strings()

    @app.websocket("/vobiz/ws")
    async def vobiz(websocket: WebSocket):
        await websocket.accept()
        await phone_call(websocket)


if __name__ == "__main__":
    from pipecat.runner.run import app, main

    from voice.health import add_health_route
    from voice.talk_page import add_talk_page

    add_talk_page(app)  # before main(), so our /client mount comes ahead of the runner's prebuilt one
    add_shutdown_hook(app)  # in-flight calls end and report (voice service stopped)
    add_health_route(app)  # the dashboard's readiness check when it approves a version (voice/health.py)
    add_vobiz_route(app)  # phone calls: Vobiz's media stream (voice/vobiz.py)
    add_voicelink_route(app)  # phone calls: VoiceLink's media stream (voice/voicelink.py)
    main()
