"""Vobiz phone calls: the media stream's WebSocket protocol as a Pipecat serializer, and human transfer.

Protocol, from vobiz.ai/docs/integrations/websockets and /docs/xml/stream/stream-events (read 2026-11-22):
Vobiz sends one {"event": "start", "start": {callId, streamId, mediaFormat: {encoding, sampleRate}}}, then
{"event": "media", "media": {"payload": <base64 raw mono audio>}} about every 20 ms. It never sends a stop:
the socket closing is the end of the stream. We send {"event": "playAudio", "streamId", "media":
{contentType, sampleRate, payload}} (raw mono, the declared rate), "clearAudio" when the caller barges in,
and "stop", which hangs the call up: the dashboard's <Stream keepCallAlive="true"> runs alone until the stream
ends, and nothing follows it (vobiz.ai/docs/xml/stream). As a safeguard the runtime then asks the dashboard to
hang the call up over REST too (RuntimeApi.hangup, voice/bot.py).
Transfer (vobiz.ai/docs/call/transfer-call): Vobiz runs the transfer's XML (a <Dial> to the person) on the
caller's leg at once, which ends our <Stream>: the socket closes while the transfer is in progress, and this
session ends as a handoff. The dashboard follows the Dial; if it fails, Vobiz opens a new stream to us for
the same call with `resume: "transfer_failed"` in its token, and the agent carries on (flow.resumed_node).
The docs don't give L16's byte order: it's taken as little-endian, like Pipecat's own PCM.
Vobiz credentials never come here: the dashboard holds them and runs the transfer (voice/runtime_api.py).
"""

import asyncio
import base64
import json
from dataclasses import dataclass
from typing import Any, Protocol

from loguru import logger
from pipecat.audio.utils import create_stream_resampler, ulaw_to_pcm
from pipecat.frames.frames import (
    AudioRawFrame,
    CancelFrame,
    EndFrame,
    Frame,
    InputAudioRawFrame,
    InterruptionFrame,
)
from pipecat.processors.frame_processor import FrameProcessorSetup
from pipecat.serializers.base_serializer import FrameSerializer

from voice.handoff import TransferResult

L16, MULAW = "audio/x-l16", "audio/x-mulaw"
INBOUND = {(L16, 8000), (L16, 16000), (MULAW, 8000)}  # what Vobiz streams in
OUT_RATES = {8000, 16000, 24000}  # L16 rates Vobiz plays; anything else is resampled to 8 kHz
START_TIMEOUT_SECS = 10
# A media message is ~1 KB (20 ms of audio, base64 in JSON); anything far bigger isn't Vobiz's, and is dropped
# before it's parsed, decoded or resampled.
MAX_MESSAGE_BYTES = 64 * 1024


@dataclass(frozen=True)
class Stream:
    stream_id: str
    call_id: str
    encoding: str  # L16 or MULAW
    sample_rate: int


def parse_start(message: str | bytes) -> Stream | None:
    """The stream, from Vobiz's `start` event; None for any other message. Raises ValueError for a start
    event without ids or with an audio format this runtime can't hear."""
    if len(message) > MAX_MESSAGE_BYTES:
        return None
    try:
        data = json.loads(message)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("event") != "start":
        return None
    start = data.get("start")
    media = start.get("mediaFormat") if isinstance(start, dict) else None
    if not isinstance(media, dict) or not start.get("streamId"):
        raise ValueError("Vobiz's start event has no streamId or mediaFormat")
    encoding = str(media.get("encoding", "")).split(";")[0].strip().lower()
    encoding = MULAW if encoding == "audio/mulaw" else encoding
    try:
        rate = int(media.get("sampleRate"))
    except (TypeError, ValueError):
        rate = 0
    if (encoding, rate) not in INBOUND:
        raise ValueError(
            f"unsupported inbound audio {encoding!r} at {rate} Hz: expected L16 8/16 kHz or mu-law 8 kHz"
        )
    return Stream(str(start["streamId"]), str(start.get("callId") or ""), encoding, rate)


async def read_start(websocket) -> Stream:
    """Waits for the start event (anything before it is skipped). Raises on timeout, a closed socket or a
    start this runtime can't take."""
    async with asyncio.timeout(START_TIMEOUT_SECS):
        while True:
            if stream := parse_start(await websocket.receive_text()):
                return stream


class VobizFrameSerializer(FrameSerializer):
    """Media in → InputAudioRawFrame at the pipeline's input rate; output audio → playAudio (L16, one
    message per transport chunk: 40 ms by default); an interruption → clearAudio; the end → stop."""

    def __init__(self, stream: Stream, params: FrameSerializer.InputParams | None = None):
        super().__init__(params)
        self._stream = stream
        self._in_rate = stream.sample_rate  # the pipeline's, set in setup()
        clear = self._params.resampler_clear_after_secs
        # Quick quality: soxr's better presets hold back ~100 ms of audio before their first output, and
        # 8 kHz phone audio has nothing they'd keep that this loses.
        self._in_resampler = create_stream_resampler(quality="QQ", clear_after_secs=clear)
        self._out_resampler = create_stream_resampler(quality="QQ", clear_after_secs=clear)
        sid = json.dumps(stream.stream_id)
        self._clear = f'{{"event":"clearAudio","streamId":{sid}}}'
        self._stop = f'{{"event":"stop","streamId":{sid}}}'
        self._play = f'{{"event":"playAudio","streamId":{sid},"media":{{"contentType":"{L16}","sampleRate":'
        self.hang_up = True  # False once a person has the call: Vobiz bridges it, and a stop would end it
        self.stopped = False  # the stop was sent: we ended the call (voice/bot.py hangs it up over REST too)

    async def setup(self, setup: FrameProcessorSetup):
        self._in_rate = setup.audio_in_sample_rate

    async def serialize(self, frame: Frame) -> str | None:
        if isinstance(frame, AudioRawFrame):
            audio, rate = frame.audio, frame.sample_rate
            if rate not in OUT_RATES:
                audio, rate = await self._out_resampler.resample(audio, rate, 8000), 8000
            if not audio:
                return None
            return f'{self._play}{rate},"payload":"{base64.b64encode(audio).decode()}"}}}}'
        if isinstance(frame, InterruptionFrame):
            return self._clear
        if isinstance(frame, EndFrame | CancelFrame):
            if not self.hang_up:
                return None
            self.stopped = True
            return self._stop
        return None  # nothing else goes to Vobiz (RTVI and other transport messages included)

    async def deserialize(self, data: str | bytes) -> Frame | None:
        if len(data) > MAX_MESSAGE_BYTES:
            logger.debug("vobiz: oversized message dropped")
            return None
        try:
            message = json.loads(data)
            if not isinstance(message, dict) or message.get("event") != "media":
                return None  # start, clearedAudio, playedStream and anything new: nothing to hear
            audio = base64.b64decode(message["media"]["payload"])
            if self._stream.encoding == MULAW:
                audio = await ulaw_to_pcm(audio, 8000, self._in_rate, self._in_resampler)
            else:
                audio = audio[: len(audio) & ~1]  # whole 16-bit samples only
                if self._stream.sample_rate != self._in_rate:
                    audio = await self._in_resampler.resample(audio, self._stream.sample_rate, self._in_rate)
        except Exception as error:  # a malformed message is dropped; the call goes on
            logger.debug(f"vobiz: unreadable message dropped ({type(error).__name__})")
            return None
        return InputAudioRawFrame(audio=audio, num_channels=1, sample_rate=self._in_rate) if audio else None


class TransferApi(Protocol):
    async def start_transfer(self, destination: str, reason: str) -> dict[str, Any] | None: ...
    async def transfer_state(self) -> dict[str, Any] | None: ...


class VobizTransfer:
    """The Transfer seam for phone calls (voice/handoff.py). The dashboard dials the person on the
    workspace's Vobiz account; this asks it to, then polls until the person answers or it fails. Only
    "answered" is success; the wait is capped by run_transfer (the handoff's max_wait_secs). In practice Vobiz
    closes the stream as the transfer starts (see above), so `in_progress` tells voice/bot.py that the socket
    closing is the transfer, not the caller leaving."""

    def __init__(self, api: TransferApi, poll_secs: float = 1.0):
        self._api = api
        self._poll_secs = poll_secs
        self.in_progress = False

    async def transfer(self, destination, summary, transcript) -> TransferResult:
        self.in_progress = True  # before asking: Vobiz may close our stream before the dashboard answers
        try:
            answer = await self._api.start_transfer(destination, str(summary.get("reason", "")))
            if not answer:
                return TransferResult(False, "The transfer couldn't be started.")
            while True:
                state = answer.get("state") if answer else None  # no answer to a poll: ask again
                if state == "answered":
                    return TransferResult(True)
                if state == "failed":
                    reason = answer.get("reason") or "The transfer didn't go through."
                    return TransferResult(False, str(reason))
                await asyncio.sleep(self._poll_secs)
                answer = await self._api.transfer_state()
        finally:
            self.in_progress = False
