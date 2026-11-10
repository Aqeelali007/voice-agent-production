"""Fake vendors for pipeline tests: they subclass the real Pipecat service bases, so interruption
handling under test is Pipecat's own, only the network calls are replaced."""

import asyncio
import json
from pathlib import Path

from pipecat.frames.frames import LLMTextFrame, TTSAudioRawFrame
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.services.tts_service import TTSService

from voice.config import AgentConfig

FIXTURE = Path(__file__).parents[3] / "packages/agent-config/fixtures/valid/restaurant-booking-telugu.json"
CONFIG = AgentConfig.model_validate(json.loads(FIXTURE.read_text("utf-8")))


class FakeLLM(SarvamLLMService):
    """Streams a fixed reply one word at a time, slowly enough to be interrupted."""

    def __init__(self, reply: str, delay: float = 0.05):
        super().__init__(api_key="test")
        self.words = reply.split()
        self.delay = delay
        self.sent = 0
        self.contexts = []

    async def _process_context(self, context):
        self.contexts.append([dict(m) for m in context.messages])
        for word in self.words:
            await asyncio.sleep(self.delay)
            await self.push_frame(LLMTextFrame(word + " "))
            self.sent += 1


class FakeTTS(TTSService):
    """One short audio chunk per sentence, tagged with its TTS context id."""

    def __init__(self):
        super().__init__(sample_rate=16000)

    async def run_tts(self, text, context_id):
        yield TTSAudioRawFrame(audio=b"\0" * 320, sample_rate=16000, num_channels=1, context_id=context_id)


class FakeTransport:
    def input(self):
        return IdentityFilter()

    def output(self):
        return IdentityFilter()


def FakeSTT():  # noqa: N802 - reads like the other fakes
    return IdentityFilter()
