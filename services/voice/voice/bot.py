"""Voice bot: one call per browser connection, over SmallWebRTC.

Flow: the talk page (voice/web/, served at /client) sends the chosen voice and speed with Connect; the runner
hands them to bot() as runner_args.body; bot() builds the pipeline for the agent config with that voice.
Config: AGENT_ID runs that agent from the dashboard; otherwise the JSON file in AGENT_CONFIG (default
agents/demo.json). See voice/config.py load_config.
Run: uv run python -m voice.bot -t webrtc   then open http://localhost:7860/client
"""

from dotenv import load_dotenv
from loguru import logger
from pipecat.frames.frames import TTSSpeakFrame
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.tts_service import TTSService
from pipecat.transports.base_transport import TransportParams
from pipecat.workers.runner import WorkerRunner
from pydantic import BaseModel

from voice.config import AgentConfig, VoiceRef, load_config
from voice.metrics import LatencyObserver
from voice.pipeline import LANGUAGES, build_pipeline
from voice.tts import DEFAULT_SPEED, make_tts

load_dotenv(override=True)


class CallOptions(BaseModel):
    """What the talk page sends with Connect. Empty (a client that sends no choice) = the config's voice."""

    voice: VoiceRef | None = None
    speed: float = DEFAULT_SPEED


def tts_for_call(config: AgentConfig, body: dict | None) -> TTSService:
    """Validates the browser's choice (unknown voice or speed out of the vendor's range raise)."""
    options = CallOptions.model_validate(body or {})
    voice = options.voice or config.voice
    logger.info(f"voice for this call: {voice.provider}/{voice.voice_id} at {options.speed}x")
    return make_tts(voice, LANGUAGES[config.language], options.speed)


async def bot(runner_args: RunnerArguments):
    config = load_config()
    tts = tts_for_call(config, getattr(runner_args, "body", None))
    transport = await create_transport(
        runner_args,
        {"webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True)},
    )
    pipeline, _ = build_pipeline(config, transport, tts=tts)
    latency = LatencyObserver()  # latency.turns keeps every turn's figures for the call record (P12)
    worker = PipelineWorker(
        pipeline,
        params=PipelineParams(enable_metrics=True, audio_in_sample_rate=16000, audio_out_sample_rate=16000),
        observers=[latency],
    )

    @latency.event_handler("on_turn_latency")
    async def on_turn_latency(observer, figures):
        # RTVI carries it to the browser as a server message; the talk page shows the latest turn.
        await worker.queue_frames([RTVIServerMessageFrame(data={"latency": figures})])

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info(f"client connected, agent: {config.name}")
        # The config's greeting is spoken as-is (no LLM round trip); Pipecat adds it to the context.
        await worker.queue_frames([TTSSpeakFrame(config.greeting)])

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        logger.info("client disconnected")
        await worker.cancel()

    runner = WorkerRunner(handle_sigint=runner_args.handle_sigint)
    await runner.run(worker)


if __name__ == "__main__":
    from pipecat.runner.run import app, main

    from voice.talk_page import add_talk_page

    add_talk_page(app)  # before main(), so our /client mount comes ahead of the runner's prebuilt one
    main()
