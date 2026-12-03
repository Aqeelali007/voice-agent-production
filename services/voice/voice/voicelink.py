"""VoiceLink phone calls: the media stream's WebSocket protocol as a Pipecat serializer.

Protocol, from app.voicelink.co.in/documentation/websocket-events and /pipecat-sdk (read 2026-12-03):
VoiceLink sends {"event": "connected"}, then {"event": "start", "stream_sid", "start": {stream_sid, call_sid,
media_format: {encoding, sample_rate}}} (G.711 A-law, 8 kHz, mono; the docs say to follow media_format), then
{"event": "media", "media": {"track": "inbound", "payload": <base64>}} (160 bytes = 20 ms observed, any
size accepted), "mark", and {"event": "stop"} when the caller hangs up. We send {"event": "media",
"stream_sid", "media": {"payload"}} (the same encoding at 8 kHz) and {"event": "clear", "stream_sid"} when the
caller barges in. Assumptions the docs leave open: `stream_sid` on outgoing media is an inference; no message
ends the call from our side, so the socket is closed (by the transport) when the agent or the pipeline ends
it; DTMF and `transfer` are ignored (a VoiceLink call never offers a transfer: voice/flow.py `can_transfer`).
"""

import asyncio
import base64
import json
from dataclasses import dataclass

from loguru import logger
from pipecat.audio.utils import alaw_to_pcm, create_stream_resampler, pcm_to_alaw, pcm_to_ulaw, ulaw_to_pcm
from pipecat.frames.frames import AudioRawFrame, Frame, InputAudioRawFrame, InterruptionFrame
from pipecat.processors.frame_processor import FrameProcessorSetup
from pipecat.serializers.base_serializer import FrameSerializer

from voice.vobiz import MAX_MESSAGE_BYTES, START_TIMEOUT_SECS

ALAW, MULAW = "audio/alaw", "audio/x-mulaw"
RATE = 8000
ALAW_NAMES = {"alaw", "audio/alaw", "audio/x-alaw", "pcma", "g711_alaw", "g711a"}
MULAW_NAMES = {"mulaw", "ulaw", "audio/mulaw", "audio/x-mulaw", "pcmu", "g711_ulaw", "g711u"}


@dataclass(frozen=True)
class Stream:
    stream_id: str
    call_id: str
    encoding: str  # ALAW or MULAW
    to: str = ""  # the called and calling numbers, to find the workspace's bot (never logged)
    caller: str = ""


def parse_start(message: str | bytes) -> Stream | None:
    """The stream, from VoiceLink's `start` event; None for any other message. Raises ValueError for a start
    without a stream id or with an audio format this runtime can't hear."""
    if len(message) > MAX_MESSAGE_BYTES:
        return None
    try:
        data = json.loads(message)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("event") != "start":
        return None
    start = data.get("start")
    start = start if isinstance(start, dict) else {}
    stream_id = data.get("stream_sid") or start.get("stream_sid")
    if not stream_id:
        raise ValueError("VoiceLink's start event has no stream_sid")
    media = start.get("media_format")
    media = (
        media if isinstance(media, dict) else {"encoding": ALAW, "sample_rate": RATE}
    )  # the documented one
    encoding = str(media.get("encoding", "")).split(";")[0].strip().lower()
    encoding = ALAW if encoding in ALAW_NAMES else MULAW if encoding in MULAW_NAMES else encoding
    try:
        rate = int(media.get("sample_rate"))
    except (TypeError, ValueError):
        rate = 0
    if encoding not in (ALAW, MULAW) or rate != RATE:
        raise ValueError(
            f"unsupported inbound audio {encoding!r} at {rate} Hz: expected A-law or mu-law 8 kHz"
        )
    return Stream(
        str(stream_id),
        str(start.get("call_sid") or ""),
        encoding,
        str(start.get("to") or ""),
        str(start.get("from") or ""),
    )


async def read_start(websocket) -> Stream:
    """Waits for the start event (`connected` and anything else before it is skipped). Raises on timeout, a
    closed socket or a start this runtime can't take."""
    async with asyncio.timeout(START_TIMEOUT_SECS):
        while True:
            if stream := parse_start(await websocket.receive_text()):
                return stream


class VoiceLinkFrameSerializer(FrameSerializer):
    """Media in → InputAudioRawFrame at the pipeline's input rate; output audio → media (8 kHz, the stream's
    companding, one message per transport chunk); an interruption → clear;
    `stop` → on_stop (the caller left)."""

    def __init__(self, stream: Stream, params: FrameSerializer.InputParams | None = None):
        super().__init__(params)
        self._stream = stream
        self._in_rate = RATE  # the pipeline's, set in setup()
        clear = self._params.resampler_clear_after_secs
        self._in_resampler = create_stream_resampler(quality="QQ", clear_after_secs=clear)
        self._out_resampler = create_stream_resampler(quality="QQ", clear_after_secs=clear)
        self._to_pcm, self._from_pcm = (
            (ulaw_to_pcm, pcm_to_ulaw) if stream.encoding == MULAW else (alaw_to_pcm, pcm_to_alaw)
        )
        self.on_stop = None  # awaited on `stop`: set by voice/bot.py to the caller-left handling
        self._clear = {"event": "clear", "stream_sid": stream.stream_id}

    async def setup(self, setup: FrameProcessorSetup):
        self._in_rate = setup.audio_in_sample_rate

    async def serialize(self, frame: Frame) -> str | None:
        if isinstance(frame, AudioRawFrame):
            audio = await self._from_pcm(frame.audio, frame.sample_rate, RATE, self._out_resampler)
            if not audio:
                return None
            payload = base64.b64encode(audio).decode()
            return json.dumps(
                {"event": "media", "stream_sid": self._stream.stream_id, "media": {"payload": payload}},
                separators=(",", ":"),
            )
        if isinstance(frame, InterruptionFrame):
            return json.dumps(self._clear, separators=(",", ":"))
        return None  # nothing else goes to VoiceLink; the end is the socket closing

    async def deserialize(self, data: str | bytes) -> Frame | None:
        if len(data) > MAX_MESSAGE_BYTES:
            logger.debug("voicelink: oversized message dropped")
            return None
        try:
            message = json.loads(data)
            event = message.get("event") if isinstance(message, dict) else None
            if event == "stop":
                if self.on_stop:  # the caller hung up or the stream ended
                    await self.on_stop()
                return None
            if event == "transfer":
                logger.debug(f"voicelink: transfer event ignored, keys {sorted(message)}")
                return None
            if event != "media" or message["media"].get("track", "inbound") != "inbound":
                return None  # connected, mark and anything new: nothing to hear
            audio = await self._to_pcm(
                base64.b64decode(message["media"]["payload"]), RATE, self._in_rate, self._in_resampler
            )
        except Exception as error:  # a malformed message is dropped; the call goes on
            logger.debug(f"voicelink: unreadable message dropped ({type(error).__name__})")
            return None
        return InputAudioRawFrame(audio=audio, num_channels=1, sample_rate=self._in_rate) if audio else None
