"""Vobiz phone calls (voice/vobiz.py, voice/bot.py phone_call): the stream protocol, the /vobiz/ws route and
the human transfer. Vobiz, the dashboard and the speech services are simulated; nothing leaves the process."""

import asyncio
import audioop
import base64
import json
import logging
import time
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pipecat.frames.frames import (
    CancelFrame,
    EndFrame,
    InterruptionFrame,
    InterruptionWorkerFrame,
    LLMTextFrame,
    OutputAudioRawFrame,
    TTSAudioRawFrame,
)
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.tts_service import TTSService
from starlette.websockets import WebSocketDisconnect, WebSocketState

from tests.fakes import SPEC, FakeLLM, with_handoff
from voice import bot as bot_module
from voice.handoff import TransferResult, run_transfer
from voice.prompts import ALTERNATIVES, HANDOFF_UNAVAILABLE
from voice.spec import Handoff
from voice.vobiz import (
    MAX_MESSAGE_BYTES,
    MULAW,
    Stream,
    VobizFrameSerializer,
    VobizTransfer,
    parse_start,
)


def start_event(encoding="audio/x-l16", rate=16000):
    return {
        "sequenceNumber": 0,
        "event": "start",
        "start": {
            "callId": "call-1",
            "streamId": "stream-1",
            "accountId": "acct",
            "tracks": ["inbound"],
            "mediaFormat": {"encoding": encoding, "sampleRate": rate},
        },
        "extra_headers": "{}",
    }


def media(payload: bytes):
    return json.dumps(
        {
            "event": "media",
            "streamId": "stream-1",
            "media": {
                "track": "inbound",
                "timestamp": "1",
                "chunk": 1,
                "payload": base64.b64encode(payload).decode(),
            },
        }
    )


async def serializer_for(encoding="audio/x-l16", rate=16000, pipeline_rate=16000):
    serializer = VobizFrameSerializer(parse_start(json.dumps(start_event(encoding, rate))))
    await serializer.setup(SimpleNamespace(audio_in_sample_rate=pipeline_rate))
    return serializer


# --- the start event ---


def test_the_start_event_says_which_stream_and_audio_format():
    assert parse_start(json.dumps(start_event())) == Stream("stream-1", "call-1", "audio/x-l16", 16000)
    assert parse_start(json.dumps(start_event(rate=8000))).sample_rate == 8000
    assert parse_start(json.dumps(start_event("audio/x-l16;rate=16000", "16000"))).sample_rate == 16000
    assert parse_start(json.dumps(start_event("audio/x-mulaw", 8000))).encoding == MULAW


def test_other_messages_are_not_a_start_and_an_unusable_start_is_refused():
    assert parse_start("not json") is None
    assert parse_start(media(b"\0\0")) is None
    assert parse_start("[1, 2]") is None
    with pytest.raises(ValueError, match="unsupported inbound audio"):
        parse_start(json.dumps(start_event("audio/opus", 48000)))
    with pytest.raises(ValueError, match="unsupported inbound audio"):
        parse_start(json.dumps(start_event("audio/x-mulaw", 16000)))
    with pytest.raises(ValueError, match="streamId"):
        parse_start(json.dumps({"event": "start", "start": {"callId": "c"}}))


# --- audio in ---


async def test_l16_at_the_pipelines_rate_passes_through_untouched():
    serializer = await serializer_for()
    audio = bytes(range(256)) * 2  # 16 ms at 16 kHz
    frame = await serializer.deserialize(media(audio))
    assert frame.audio == audio and frame.sample_rate == 16000 and frame.num_channels == 1


async def test_8khz_streams_are_brought_to_the_pipelines_16khz():
    l16 = await serializer_for(rate=8000)
    frame = await l16.deserialize(media(b"\x10\x00" * 160))  # 20 ms at 8 kHz
    # At once (no resampler hold-back), about 20 ms at 16 kHz.
    assert frame.sample_rate == 16000 and 600 <= len(frame.audio) <= 640

    mulaw = await serializer_for("audio/x-mulaw", 8000)
    frame = await mulaw.deserialize(media(audioop.lin2ulaw(b"\x00\x10" * 160, 2)))  # 20 ms of mu-law
    assert frame.sample_rate == 16000 and 600 <= len(frame.audio) <= 640


async def test_garbage_and_other_events_are_dropped_without_breaking_the_call():
    serializer = await serializer_for()
    for message in (
        "{not json",
        b"\xff\xfe",
        "[]",
        json.dumps({"event": "media"}),  # no media
        json.dumps({"event": "media", "media": {"payload": "%%%not base64"}}),
        json.dumps({"event": "clearedAudio", "streamId": "stream-1"}),
        json.dumps({"event": "playedStream", "name": "x"}),
        json.dumps({"event": "something_new"}),
        json.dumps(start_event()),
        media(b""),
    ):
        assert await serializer.deserialize(message) is None
    assert len((await serializer.deserialize(media(b"\x01\x00\x02"))).audio) == 2  # whole samples only


# --- to the caller ---


async def test_audio_goes_out_as_raw_l16_play_audio_at_its_rate():
    serializer = await serializer_for()
    audio = b"\x01\x02" * 320  # 40 ms at 8 kHz
    message = json.loads(await serializer.serialize(OutputAudioRawFrame(audio, 8000, 1)))
    assert message == {
        "event": "playAudio",
        "streamId": "stream-1",
        "media": {
            "contentType": "audio/x-l16",
            "sampleRate": 8000,
            "payload": base64.b64encode(audio).decode(),
        },
    }
    tts = json.loads(await serializer.serialize(TTSAudioRawFrame(audio, 24000, 1)))
    assert tts["media"]["sampleRate"] == 24000  # a rate Vobiz plays is declared as is

    odd = json.loads(await serializer.serialize(OutputAudioRawFrame(b"\x01\x02" * 2205, 22050, 1)))
    assert odd["media"]["sampleRate"] == 8000  # one it doesn't is resampled to 8 kHz
    assert await serializer.serialize(OutputAudioRawFrame(b"", 8000, 1)) is None


async def test_barge_in_clears_the_callers_audio_and_the_end_stops_the_stream():
    serializer = await serializer_for()
    assert json.loads(await serializer.serialize(InterruptionFrame())) == {
        "event": "clearAudio",
        "streamId": "stream-1",
    }
    assert json.loads(await serializer.serialize(EndFrame())) == {"event": "stop", "streamId": "stream-1"}
    assert json.loads(await serializer.serialize(CancelFrame())) == {"event": "stop", "streamId": "stream-1"}
    assert await serializer.serialize(LLMTextFrame("hi")) is None

    serializer.hang_up = False  # a person has the call
    assert await serializer.serialize(EndFrame()) is None


# --- the /vobiz/ws route ---


class FakeVobiz:
    """Vobiz's end of the socket, in memory, as Starlette's WebSocket shows it to the transport."""

    def __init__(self, token="t", start=None):
        self.query_params = {"token": token} if token else {}
        self.headers = {}
        self.client_state = self.application_state = WebSocketState.CONNECTED
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.sent: list[dict] = []
        self.closed = None
        self.send(start or start_event())

    def send(self, message):
        self.inbox.put_nowait({"type": "websocket.receive", "text": json.dumps(message)})

    def hang_up(self):
        self.inbox.put_nowait({"type": "websocket.disconnect", "code": 1000})

    async def receive(self):
        message = await self.inbox.get()
        if message["type"] == "websocket.disconnect":
            self.client_state = self.application_state = WebSocketState.DISCONNECTED
        return message

    async def receive_text(self):
        message = await self.receive()
        if message["type"] == "websocket.disconnect":
            raise WebSocketDisconnect(message["code"])
        return message["text"]

    async def send_text(self, data):
        self.sent.append(json.loads(data))

    async def send_bytes(self, data):
        raise AssertionError("Vobiz gets JSON text")

    async def close(self, code=1000, reason=None):
        self.closed = code
        self.client_state = self.application_state = WebSocketState.DISCONNECTED

    def events(self, name):
        return [m for m in self.sent if m["event"] == name]


class Dashboard:
    def __init__(self, spec=SPEC):
        self.spec = spec
        self.records, self.starts, self.hangups, self.transfers = [], [], 0, []
        self.progress = []
        self.dialing = asyncio.Event()  # set when a transfer has been asked for
        self.start_lands = True  # False: its retries go on until the call is over
        self.saves = None  # the end report's answer (None: it couldn't be saved)
        self.on_hangup = lambda: None

    async def session(self):
        return self.spec, []

    async def hangup(self):
        self.on_hangup()
        self.hangups += 1
        self.records.append(("hangup", None))

    async def start_transfer(self, destination, reason):
        self.transfers.append(destination)
        self.dialing.set()
        await asyncio.Event().wait()  # Vobiz closes the stream before the dashboard answers

    async def start_call(self, mode, channel=None, stop=None):
        self.starts.append((mode, channel))
        if not self.start_lands:
            await stop.wait()
            return None
        return time.time()

    async def report_call(self, method, record):
        if method == "PUT":  # progress saves
            self.progress.append(record)
            return {"ok": True}
        self.records.append((method, record))
        return self.saves

    def ending(self):
        [record] = [r for m, r in self.records if m == "PATCH"]
        return record


class PhoneTTS(TTSService):
    """100 ms of (non-silent) audio per sentence, at the phone rate."""

    def __init__(self):
        super().__init__(sample_rate=8000)

    async def run_tts(self, text, context_id):
        yield TTSAudioRawFrame(
            audio=b"\x01\x02" * 800, sample_rate=8000, num_channels=1, context_id=context_id
        )


@pytest.fixture
async def phone(monkeypatch):
    """Runs phone_call() on a FakeVobiz with fake services: (running call, vobiz, dashboard, runs, built)."""
    runs, built = [], []
    real_build, real_run = bot_module.build_pipeline, bot_module.CallRun

    def build(call, transport, **services):
        built.append(call)
        call.fake_llm = FakeLLM("Okay.")  # what the agent was asked, for the tests
        return real_build(call, transport, stt=IdentityFilter(), llm=call.fake_llm, tts=PhoneTTS())

    class Recorded(real_run):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            runs.append(self)

    monkeypatch.setattr(bot_module, "build_pipeline", build)
    monkeypatch.setattr(bot_module, "CallRun", Recorded)
    phone_session = {"sid": "c", "call": "c", "channel": "phone"}
    sessions = {
        "t": phone_session,
        "resume": {**phone_session, "resume": "transfer_failed"},
        "browser": {"sid": "b"},  # a test call's token
    }
    monkeypatch.setattr(bot_module, "read_session_token", sessions.get)

    calls = []

    async def start(token="t", start=None, spec=SPEC, start_lands=True):
        vobiz, dashboard = FakeVobiz(token, start), Dashboard(spec)
        dashboard.start_lands = start_lands
        monkeypatch.setattr(bot_module, "RuntimeApi", lambda t: dashboard)
        running = asyncio.create_task(bot_module.phone_call(vobiz))
        calls.append((vobiz, running))
        return running, vobiz, dashboard, runs, built

    yield start
    for vobiz, running in calls:  # a failed test still ends its call, so the loop can close
        if not running.done():
            vobiz.hang_up()
            await asyncio.wait({running}, timeout=10)


async def until(condition):
    async with asyncio.timeout(10):
        while not condition():  # noqa: ASYNC110 - polls what the fake socket was sent
            await asyncio.sleep(0.02)


def test_the_route_refuses_a_bad_token_before_anything_is_built(monkeypatch):
    monkeypatch.setenv("RUNTIME_SECRET", "s" * 40)
    monkeypatch.setattr(bot_module, "RuntimeApi", lambda t: pytest.fail("the dashboard was asked"))
    app = FastAPI()
    bot_module.add_vobiz_route(app)
    with TestClient(app) as client:
        for path in ("/vobiz/ws?token=forged.token", "/vobiz/ws"):
            with client.websocket_connect(path) as ws, pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_text()
            assert closed.value.code == 1008


async def test_a_bad_token_or_start_never_builds_a_pipeline(phone):
    running, vobiz, dashboard, runs, built = await phone(token="forged")
    await asyncio.wait_for(running, 5)
    assert vobiz.closed == 1008 and not built and not dashboard.records

    running, vobiz, dashboard, runs, built = await phone(start=start_event("audio/opus", 48000))
    await asyncio.wait_for(running, 5)
    assert vobiz.closed == 1011 and not built and not dashboard.records


async def test_the_greeting_plays_as_the_stream_starts_and_the_caller_hanging_up_ends_the_call(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    play = vobiz.events("playAudio")[0]
    assert play["streamId"] == "stream-1" and play["media"]["contentType"] == "audio/x-l16"
    assert play["media"]["sampleRate"] == 8000
    assert len(base64.b64decode(play["media"]["payload"])) == 640  # 40 ms at 8 kHz
    assert dashboard.starts == [("voice", "phone")]
    with pytest.raises(Exception, match="RTVI is not enabled"):  # no browser client on a phone call
        _ = runs[0].worker.rtvi

    vobiz.send(json.loads(media(b"\0\0" * 320)))  # the caller's audio is taken
    vobiz.hang_up()  # mid-greeting: the call still ends (the greeting isn't awaited in a transport handler)
    await asyncio.wait_for(running, 10)
    record = dashboard.ending()
    assert record["status"] == "ended" and record["outcome"] is None  # the caller left
    assert not vobiz.events("stop")  # nothing is sent on a closed socket
    assert dashboard.hangups == 0  # the caller already hung up


async def test_barge_in_clears_what_the_caller_hears(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    await runs[0].worker.queue_frame(InterruptionWorkerFrame(), FrameDirection.UPSTREAM)  # the caller spoke
    await until(lambda: vobiz.events("clearAudio"))
    assert vobiz.events("clearAudio") == [{"event": "clearAudio", "streamId": "stream-1"}]
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)


async def test_the_agent_ending_the_call_stops_the_stream(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    runs[0].call.end("ended")
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert vobiz.sent[-1] == {"event": "stop", "streamId": "stream-1"} and vobiz.closed is not None
    assert dashboard.ending()["outcome"] == "ended"
    assert dashboard.hangups == 1  # and Vobiz is asked to hang up too (contract C4)
    assert [m for m, _ in dashboard.records] == ["hangup", "PATCH"]  # while the call is still in progress


async def test_after_a_transfer_the_call_ends_without_hanging_up_on_the_person(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    call = runs[0].call
    call.end("handoff")
    call.emit("handoff_succeeded", team="the duty manager")
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert not vobiz.events("stop")
    assert dashboard.ending()["outcome"] == "handoff"
    assert dashboard.hangups == 0  # never on the person


async def test_phone_calls_transfer_through_vobiz_and_browser_calls_dont(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: runs)
    assert isinstance(runs[0].call.transfer, VobizTransfer)
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)


# --- human transfer ---


class Transfers:
    """The dashboard's transfer routes, simulated: the POST's answer, then each poll's."""

    def __init__(self, first, *polls):
        self.first, self.polls, self.asked, self.polled = first, list(polls), [], 0

    async def start_transfer(self, destination, reason):
        self.asked.append((destination, reason))
        return self.first

    async def transfer_state(self):
        self.polled += 1
        return self.polls.pop(0) if self.polls else {"state": "dialing"}


def handoff(wait=0.2):
    return Handoff.model_construct(destination="+91 40 1234 5678", max_wait_secs=wait)


async def transfer(api, wait=0.2):
    return await run_transfer(VobizTransfer(api, poll_secs=0.01), handoff(wait), {"reason": "a refund"}, [])


async def test_a_transfer_counts_only_once_the_person_answers():
    api = Transfers({"state": "dialing"}, {"state": "dialing"}, None, {"state": "answered"})
    assert await transfer(api) == TransferResult(True)
    assert (
        api.asked == [("+91 40 1234 5678", "a refund")] and api.polled == 3
    )  # an unanswered poll: ask again


async def test_a_failed_transfer_says_why():
    api = Transfers({"state": "dialing"}, {"state": "failed", "reason": "The line was busy."})
    assert await transfer(api) == TransferResult(False, "The line was busy.")
    assert await transfer(Transfers({"state": "failed"})) == TransferResult(
        False, "The transfer didn't go through."
    )
    assert await transfer(Transfers(None)) == TransferResult(False, "The transfer couldn't be started.")


async def test_dialing_until_the_wait_runs_out_is_an_honest_failure():
    result = await transfer(Transfers({"state": "dialing"}), wait=0.1)
    assert result == TransferResult(False, "No one took the call within 0.1 seconds.")


# --- the stream closing for a transfer, and the call back from a failed one ---


async def test_the_stream_closing_during_a_transfer_ends_this_session_as_a_handoff_quietly(phone):
    running, vobiz, dashboard, runs, _ = await phone(spec=with_handoff())
    await until(lambda: vobiz.events("playAudio"))
    seam = runs[0].call.transfer
    transferring = asyncio.create_task(seam.transfer("+91 40 1234 5678", {"reason": "a refund"}, []))
    await asyncio.wait_for(dashboard.dialing.wait(), 5)
    assert seam.in_progress

    vobiz.hang_up()  # Vobiz runs the Dial on the caller's leg: our stream ends
    await asyncio.wait_for(running, 10)
    transferring.cancel()

    record = dashboard.ending()
    assert record["status"] == "ended" and record["outcome"] == "handoff"  # not the caller leaving
    assert not [e for e in record["events"] if e["type"] in ("handoff_failed", "handoff_succeeded")]
    assert not vobiz.events("stop") and dashboard.hangups == 0


async def test_the_time_limit_hangs_up_through_the_dashboard_too(phone):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    runs[0].call.end("time_limit")
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert vobiz.events("stop") and dashboard.hangups == 1


async def test_back_from_a_failed_transfer_the_agent_skips_the_greeting_and_offers_the_fallback(phone):
    spec = with_handoff()
    running, vobiz, dashboard, runs, built = await phone(token="resume", spec=spec)
    await until(lambda: vobiz.events("playAudio"))
    call = built[0]
    await until(lambda: call.fake_llm.contexts)

    assert call.handoff_status() == "failed"  # no person is offered again
    greeting = spec.node("greet").say
    first = json.dumps(call.fake_llm.contexts[0], ensure_ascii=False)
    assert greeting not in first
    assert "You're back with the caller after a transfer to a person" in first
    assert "didn't go through" in first and ALTERNATIVES["callback"] in first
    assert HANDOFF_UNAVAILABLE["failed"].format(team="the duty manager") in first
    assert not call.state.transfer_failed_note  # said once
    assert call.state.node == "intent"  # the step after the greeting
    assert not [e for e in call.events if e["type"] == "handoff_failed"]  # the dashboard recorded it

    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    record = dashboard.ending()
    assert not any(e["type"] == "said" and greeting in e["text"] for e in record["events"])
    assert dashboard.starts == [("voice", "phone")]  # the dashboard's no-op start; the call keeps its start


# --- how long the session was connected: the end report's backup for a lost start report ---


@pytest.fixture
def clock(monkeypatch):
    """The monotonic clock bot.py measures the connection with: stands still unless the test moves it."""
    clock = SimpleNamespace(now=1000.0)
    monkeypatch.setattr(bot_module, "monotonic", lambda: clock.now)
    return clock


@pytest.mark.parametrize("token", ["t", "resume"])
@pytest.mark.parametrize("start_lands", [True, False])
async def test_the_caller_hanging_up_ends_the_connected_time_even_while_the_start_is_retried(
    phone, clock, token, start_lands
):
    running, vobiz, dashboard, runs, _ = await phone(
        token=token, spec=with_handoff(), start_lands=start_lands
    )
    await until(lambda: vobiz.events("playAudio"))  # the greeting doesn't wait for the start report
    clock.now += 61.5
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    assert dashboard.ending()["connected_seconds"] == 61.5


@pytest.mark.parametrize("outcome", ["ended", "time_limit"])
@pytest.mark.parametrize("start_lands", [True, False])
async def test_the_agent_or_the_limit_ending_the_call_ends_it_before_the_hang_up_request(
    phone, clock, outcome, start_lands
):
    running, vobiz, dashboard, runs, _ = await phone(start_lands=start_lands)
    await until(lambda: vobiz.events("playAudio"))
    clock.now += 61.5

    def slow_hangup():
        assert vobiz.closed is not None and runs[0].over.is_set()  # no more start attempts by then
        clock.now += 5

    dashboard.on_hangup = slow_hangup
    runs[0].call.end(outcome)
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert [kind for kind, _ in dashboard.records] == ["hangup", "PATCH"]
    assert dashboard.ending()["connected_seconds"] == 61.5


async def test_the_clearing_up_after_our_stop_isnt_connected_time(phone, clock, monkeypatch):
    real = bot_module.WorkerRunner

    class SlowToClear(real):
        async def run(self, worker):
            await super().run(worker)
            clock.now += 30

    monkeypatch.setattr(bot_module, "WorkerRunner", SlowToClear)
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    clock.now += 61.5
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert dashboard.ending()["connected_seconds"] == 61.5


async def test_a_transfer_ends_the_connected_time_when_vobiz_takes_the_stream(phone, clock):
    running, vobiz, dashboard, runs, _ = await phone(spec=with_handoff())
    await until(lambda: vobiz.events("playAudio"))
    seam = runs[0].call.transfer
    transferring = asyncio.create_task(seam.transfer("+91 40 1234 5678", {"reason": "a refund"}, []))
    await asyncio.wait_for(dashboard.dialing.wait(), 5)
    clock.now += 61.5
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    transferring.cancel()
    record = dashboard.ending()
    assert record["outcome"] == "handoff" and record["connected_seconds"] == 61.5


async def test_a_person_taking_the_call_ends_it_without_a_stop(phone, clock):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    clock.now += 61.5
    runs[0].call.end("handoff")
    runs[0].call.emit("handoff_succeeded", team="the duty manager")
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert not vobiz.events("stop") and dashboard.ending()["connected_seconds"] == 61.5


async def test_a_failed_call_and_a_shutdown_report_their_connected_time_too(phone, clock, monkeypatch):
    real = bot_module.WorkerRunner

    class Failing(real):
        async def run(self, worker):
            await super().run(worker)
            raise RuntimeError("the pipeline broke")

    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    clock.now += 61.5
    running.cancel()  # the runtime is shutting down
    await asyncio.wait({running}, timeout=10)
    assert dashboard.ending()["connected_seconds"] == 61.5

    monkeypatch.setattr(bot_module, "WorkerRunner", Failing)
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    clock.now += 30.25
    vobiz.hang_up()
    with pytest.raises(RuntimeError):
        await asyncio.wait_for(running, 10)
    record = dashboard.ending()
    assert record["status"] == "failed" and record["connected_seconds"] == 30.25


async def test_the_connected_time_is_never_negative(phone, clock):
    running, vobiz, dashboard, runs, _ = await phone()
    await until(lambda: vobiz.events("playAudio"))
    runs[0].disconnected_at = clock.now - 5  # the end's event came first
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    assert dashboard.ending()["connected_seconds"] == 0


async def test_a_call_that_fails_before_it_connects_reports_nothing(phone, monkeypatch):
    class NeverStarts:
        def __init__(self, **kwargs):
            pass

        async def run(self, worker):
            raise RuntimeError("no pipeline")

    monkeypatch.setattr(bot_module, "WorkerRunner", NeverStarts)
    running, vobiz, dashboard, runs, _ = await phone()
    with pytest.raises(RuntimeError):
        await asyncio.wait_for(running, 10)
    assert not dashboard.starts and not dashboard.records


@pytest.mark.parametrize(
    ("start_lands", "saves", "warned"),
    [(False, None, True), (True, None, False), (False, {"ok": True}, False)],
)
async def test_only_when_neither_report_lands_the_log_names_the_call_and_nothing_private(
    phone, monkeypatch, start_lands, saves, warned
):
    logged = []
    monkeypatch.setattr(bot_module.logger, "warning", logged.append)
    running, vobiz, dashboard, runs, _ = await phone(start_lands=start_lands)
    dashboard.saves = saves
    await until(lambda: vobiz.events("playAudio"))
    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    lines = [line for line in logged if "neither" in line]
    assert lines == (
        ["call c: neither its start nor its end could be reported, so it may not be charged"]
        if warned
        else []
    )


# --- the session token: never in logs, phone streams only, one stream per call ---


def test_uvicorn_lines_lose_the_query_string_so_the_token_never_reaches_the_logs():
    from uvicorn.logging import AccessFormatter, DefaultFormatter

    bot_module.hide_query_strings()
    bot_module.hide_query_strings()  # once is enough
    lines, broken = [], []

    class Keep(logging.Handler):
        def emit(self, record):
            try:
                lines.append(self.format(record))
            except Exception as error:  # what logging would print as "--- Logging error ---"
                broken.append(error)

    access, default = Keep(), Keep()
    access.setFormatter(
        AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False)
    )
    default.setFormatter(DefaultFormatter("%(message)s", use_colors=False))
    access_log, error_log = logging.getLogger("uvicorn.access"), logging.getLogger("uvicorn.error")
    access_log.addHandler(access)
    error_log.addHandler(default)
    levels = access_log.level, error_log.level
    access_log.setLevel(logging.INFO)
    error_log.setLevel(logging.INFO)
    secret = "eyJzaWQiOiJjIn0.c2lnbmF0dXJl"
    try:  # the calls uvicorn itself makes (uvicorn/protocols/http and websockets)
        access_log.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4:5", "GET", f"/health?token={secret}", "1.1", 200)
        access_log.info('%s - "%s %s HTTP/%s" %d', "1.2.3.4:5", "POST", "/start", "1.1", 200)
        error_log.info('%s - "WebSocket %s" [accepted]', "1.2.3.4:5", f"/vobiz/ws?token={secret}")
        error_log.info('%s - "WebSocket %s" 403', "1.2.3.4:5", f"/vobiz/ws?token={secret}&x=1")
    finally:
        access_log.removeHandler(access)
        error_log.removeHandler(default)
        access_log.setLevel(levels[0])
        error_log.setLevel(levels[1])
    assert not broken
    assert lines == [
        '1.2.3.4:5 - "GET /health HTTP/1.1" 200 OK',
        '1.2.3.4:5 - "POST /start HTTP/1.1" 200 OK',
        '1.2.3.4:5 - "WebSocket /vobiz/ws" [accepted]',
        '1.2.3.4:5 - "WebSocket /vobiz/ws" 403',
    ]
    assert secret not in "".join(lines)
    assert [len(lg.filters) for lg in (access_log, error_log)] == [1, 1]


async def test_the_phone_stream_takes_only_phone_tokens(phone):
    running, vobiz, dashboard, runs, built = await phone(token="browser")
    await asyncio.wait_for(running, 5)
    assert vobiz.closed == 1008 and not built and not dashboard.records


async def test_a_browser_call_refuses_a_phone_token(monkeypatch):
    monkeypatch.setattr(bot_module, "read_session_token", lambda token: {"sid": "c", "channel": "phone"})
    monkeypatch.setattr(bot_module, "RuntimeApi", lambda t: pytest.fail("the dashboard was asked"))
    assert await bot_module.bot(SimpleNamespace(body={"session": "t"})) is None


async def test_a_second_stream_for_a_call_with_one_open_is_refused(phone):
    running, vobiz, dashboard, runs, built = await phone()
    await until(lambda: vobiz.events("playAudio"))
    second, other, _, _, _ = await phone()
    await asyncio.wait_for(second, 5)
    assert other.closed == 1008 and len(built) == 1  # the first call goes on

    vobiz.hang_up()
    await asyncio.wait_for(running, 10)
    assert "c" not in bot_module.LIVE_PHONE_CALLS  # free again once its stream is gone


async def test_oversized_messages_are_dropped_before_they_are_parsed():
    serializer = await serializer_for()
    huge = media(b"\0\0" * MAX_MESSAGE_BYTES)
    assert len(huge) > MAX_MESSAGE_BYTES
    assert await serializer.deserialize(huge) is None
    big_start = json.dumps({**start_event(), "padding": "x" * MAX_MESSAGE_BYTES})
    assert parse_start(big_start) is None
