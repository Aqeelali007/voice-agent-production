"""Voice bot: one call per browser connection, over SmallWebRTC.

Flow: the agent's Test page in the dashboard asks for a session token, then connects to the runner's /start
with {session, mode}; the runner hands that body to bot() as runner_args.body. bot() checks the token,
fetches the agent version's spec and business facts from the dashboard (voice/runtime_api.py), compiles the
call flow (voice/flow.py) and runs it with Pipecat Flows.

Modes: "voice" (mic, speech-to-text and TTS) and "text" (typed messages over RTVI send-text; no
speech-to-text, and a silent TTS, so only the LLM is paid for). Both run the same flow. The call's events
(voice/flow.py) and each turn's latency go to the browser as RTVI server messages, in order, and to the
dashboard's call history when the call ends.
Ending: the spec's time limit runs from the call's start, in this process (voice/ending.py); every end goes
through the same hang-up seam, and how the call ended is decided once (CallFlow.end).
Run: uv run python -m voice.bot -t webrtc
"""

import asyncio

from dotenv import load_dotenv
from loguru import logger
from pipecat.flows import FlowManager
from pipecat.frames.frames import LLMRunFrame
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.transports.base_transport import TransportParams
from pipecat.workers.runner import WorkerRunner

from voice.ending import PipelineHangup, enforce_call_limit
from voice.flow import CallFlow, choose_language
from voice.pipeline import build_pipeline, make_latency_observer
from voice.runtime_api import RuntimeApi, SessionError, read_session_token
from voice.tts import SAMPLE_RATE, TextOnlyTTS

load_dotenv(override=True)


async def bot(runner_args: RunnerArguments):
    body = getattr(runner_args, "body", None) or {}
    token = body.get("session")
    if not read_session_token(token):
        logger.warning("call refused: no valid session token")
        return
    api = RuntimeApi(token)
    try:
        spec, facts = await api.session()
    except SessionError as error:
        logger.warning(f"call refused: {error}")
        return
    call = CallFlow(spec, facts, api)
    text_mode = body.get("mode") == "text"

    transport = await create_transport(
        runner_args,
        {"webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True)},
    )
    built = build_pipeline(
        call, transport, **({"stt": IdentityFilter(), "tts": TextOnlyTTS()} if text_mode else {})
    )
    # latency.turns keeps every turn's old figures plus an additive, content-free stage trace.
    latency = make_latency_observer()
    worker = PipelineWorker(
        built.pipeline,
        # The caller's mic stays 16 kHz for speech-to-text; the voice goes out at the TTS rate, as on a phone.
        params=PipelineParams(
            enable_metrics=True, audio_in_sample_rate=16000, audio_out_sample_rate=SAMPLE_RATE
        ),
        observers=[latency],
    )
    flow = FlowManager(
        llm=built.llm,
        context_aggregator=built.aggregators,
        worker=worker,
        global_functions=call.global_functions(),
    )

    hangup = PipelineHangup(worker)
    limit: list[asyncio.Task] = []  # the call's time limit, from its start (voice/ending.py)

    async def remind():
        await worker.queue_frames([LLMRunFrame()])

    # Events are queued as they happen and sent one by one, so the browser sees them in order.
    outbox: asyncio.Queue = asyncio.Queue()
    call.on_event = outbox.put_nowait

    async def send_events():
        while True:
            event = await outbox.get()
            await worker.queue_frames([RTVIServerMessageFrame(data={"event": event})])

    @latency.event_handler("on_turn_latency")
    async def on_turn_latency(observer, figures):
        await worker.queue_frames([RTVIServerMessageFrame(data={"latency": figures})])

    started: list[asyncio.Task] = []  # the call's start, reported when the caller connects

    async def time_call():
        # From the call's start as the dashboard recorded it (a reconnect keeps the first one), else from now.
        await enforce_call_limit(call, hangup, remind, started_at=await started[0])

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        mode = "text" if text_mode else "voice"
        logger.info(f"client connected, agent: {spec.agent.name}, mode: {mode}")
        if not started:
            # Call history (the dashboard's /api/runtime/call) and the time limit start with the connection,
            # not when the browser says it's ready: a client that never does is still timed.
            started.append(asyncio.create_task(api.start_call(mode)))
            limit.append(asyncio.create_task(time_call()))

    # The conversation starts once the browser is ready for messages: text sent before that never shows (a
    # fast TTS, like text mode's, would otherwise lose the greeting).
    @worker.rtvi.event_handler("on_client_ready")
    async def on_client_ready(rtvi):
        # The test console's language, kept across reconnects; now, so a language_error reaches the browser.
        choose_language(call, body)
        await flow.initialize(call.first_node())  # says the greeting, then waits for the caller

    @worker.rtvi.event_handler("on_client_message")
    async def on_client_message(rtvi, message):
        # The test console's language selector: the STT, TTS and prompt switch before the next turn.
        if message.type == "set-language":
            choose_language(call, message.data)

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        call.end(None)  # the caller left, unless the call's end was already decided
        logger.info(f"client disconnected, outcome: {call.state.outcome or 'hung up'}")
        await hangup.cancel()

    sender = asyncio.create_task(send_events())
    failure = None
    try:
        await WorkerRunner(handle_sigint=runner_args.handle_sigint).run(worker)
    except Exception as error:
        failure = str(error)
        raise
    finally:
        sender.cancel()
        for task in limit:
            task.cancel()
        if started:  # the call started: report how it ended and what happened in it
            await started[0]
            await api.report_call(
                "PATCH",
                {
                    "status": "failed" if failure else "ended",
                    "language": call.state.language,
                    "outcome": call.state.outcome,
                    "collected": call.state.collected,
                    "events": call.events,
                    "latency": latency.turns,
                    "failure_reason": failure,
                },
            )


if __name__ == "__main__":
    from pipecat.runner.run import app, main

    from voice.health import add_health_route
    from voice.scenarios import add_scenario_route
    from voice.talk_page import add_talk_page

    add_talk_page(app)  # before main(), so our /client mount comes ahead of the runner's prebuilt one
    add_scenario_route(app)  # the dashboard's scenario tests (voice/scenarios.py)
    add_health_route(app)  # the dashboard's readiness check when it approves a version (voice/health.py)
    main()
