"""Sonex Labs speech-to-text for Pipecat. Sonex's own Pipecat plugin only speaks (TTS), so this is ours.

Protocol, from docs.sonexlabs.com/quickstart (read 2026-11-15): connect to
wss://api.sonexlabs.com/v1/transcribe/stream with "Authorization: Bearer <SONEX_API_KEY>"; wait for
{"type": "ready"}; send 16 kHz mono 16-bit PCM as binary frames; receive "partial" transcripts as they form
and a "final" ({"text": ...}) for each finished utterance. Sonex detects the language itself. It closes a
stream after 30 s without recognised speech (or after 10 minutes), so this service opens a new one straight
away, holding audio until it's ready. Billing runs while a stream is open, so it's closed when the call ends.

The docs don't name the partial transcript's fields, an error message, or settings for language or
endpointing: partials are read from "text" like finals, and anything unexpected is logged.
"""

import json

from loguru import logger
from pipecat.frames.frames import ErrorFrame, InterimTranscriptionFrame, TranscriptionFrame
from pipecat.services.settings import STTSettings
from pipecat.services.stt_service import WebsocketSTTService
from pipecat.utils.time import time_now_iso8601
from websockets.protocol import State

URL = "wss://api.sonexlabs.com/v1/transcribe/stream"
SAMPLE_RATE = 16000  # the only input format the docs give
HELD_BYTES = 2 * SAMPLE_RATE * 2  # the latest 2 s of audio, held while a stream opens


class SonexSTTService(WebsocketSTTService):
    def __init__(self, *, api_key: str, url: str = URL, **kwargs):
        # No model or language to choose: Sonex detects the language (set_language changes nothing here).
        super().__init__(sample_rate=SAMPLE_RATE, settings=STTSettings(model=None, language=None), **kwargs)
        self._api_key = api_key
        self._url = url
        self._ready = False
        self._held = bytearray()
        self._receive_task = None

    async def setup(self, setup):
        await super().setup(setup)
        await self._connect()

    async def run_stt(self, audio: bytes):
        if self._ready and self._websocket and self._websocket.state is State.OPEN:
            try:
                await self._websocket.send(audio)
            except Exception as e:
                yield ErrorFrame(f"Sonex STT error: {e}")
        else:
            self._held += audio
            del self._held[:-HELD_BYTES]
        yield None

    async def _connect(self):
        await self._connect_websocket()
        await super()._connect()
        if not self._receive_task:  # with no socket, the receive loop goes straight to reconnecting
            self._receive_task = self.create_task(self._receive_task_handler(self._report_error))

    async def _disconnect(self):
        await super()._disconnect()
        if self._receive_task:
            await self.cancel_task(self._receive_task)
            self._receive_task = None
        await self._disconnect_websocket()

    async def _connect_websocket(self):
        self._ready = False
        try:
            self._websocket = await self._websocket_connect(
                self._url, additional_headers={"Authorization": f"Bearer {self._api_key}"}
            )
            await self._call_event_handler("on_connected")
        except Exception as e:
            self._websocket = None
            await self.push_error(error_msg=f"Unable to connect to Sonex STT: {e}", exception=e)

    async def _disconnect_websocket(self):
        try:
            if self._websocket and self._websocket.state is State.OPEN:
                await self._websocket.close()
        finally:
            self._websocket = None
            self._ready = False
            await self._call_event_handler("on_disconnected")

    def _get_websocket(self):
        if self._websocket:
            return self._websocket
        raise ConnectionError("Sonex STT isn't connected")

    async def _receive_messages(self):
        while True:
            async for message in self._get_websocket():
                if isinstance(message, str):
                    await self._on_message(json.loads(message))
            # Sonex closed the stream (30 s without speech, or 10 minutes): open the next one now, not after
            # the base class's reconnect backoff, so the caller's next words aren't lost.
            logger.debug(f"{self}: Sonex closed the stream; opening a new one")
            await self._connect_websocket()

    async def _on_message(self, data: dict):
        kind, text = data.get("type"), str(data.get("text") or "").strip()
        if kind == "ready":
            self._ready = True
            if self._held:  # what the caller said while the stream opened
                await self._websocket.send(bytes(self._held))
                self._held.clear()
        elif kind == "partial" and text:
            await self.push_frame(InterimTranscriptionFrame(text, self._user_id, time_now_iso8601()))
        elif kind == "final" and text:
            await self.push_frame(TranscriptionFrame(text, self._user_id, time_now_iso8601(), finalized=True))
        elif kind not in ("partial", "final", "done"):
            logger.warning(f"{self}: unexpected Sonex message: {data}")
