"""VoiceLink phone calls (voice/voicelink.py, /voicelink/ws): the stream protocol, the route's token checks
and the missing transfer. VoiceLink, the dashboard and the speech services are simulated."""

import asyncio
import audioop
import base64
import json
import logging
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pipecat.frames.frames import (
    InputAudioRawFrame,
    InterruptionFrame,
    InterruptionWorkerFrame,
    OutputAudioRawFrame,
)
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frame_processor import FrameDirection
from starlette.websockets import WebSocketDisconnect

from tests.fakes import SPEC, FakeApi, FakeLLM, with_handoff
from tests.test_ending import Clock, Hangup, limited, nothing
from tests.test_vobiz import Dashboard, FakeVobiz, PhoneTTS, until
from voice import bot as bot_module
from voice.ending import GOODBYE_GRACE_SECS, enforce_call_limit
from voice.flow import CallFlow
from voice.voicelink import ALAW, MULAW, VoiceLinkFrameSerializer, parse_start


def start_event(encoding="audio/alaw", rate="8000", **extra):
    start = {
        "stream_sid": "stream_1",
        "call_sid": "call_1",
        "from": "+1",
        "to": "+2",
        "custom_parameters": {},
    }
    if encoding:
        start["media_format"] = {"encoding": encoding, "sample_rate": rate}
    return {"event": "start", "sequence_number": 0, "stream_sid": "stream_1", "start": start, **extra}


def media(payload: bytes, track="inbound"):
    body = {"track": track, "payload": base64.b64encode(payload).decode(), "chunk": 1, "timestamp": "1"}
    return json.dumps({"event": "media", "media": body})


async def serializer_for(encoding="audio/alaw", pipeline_rate=16000):
    serializer = VoiceLinkFrameSerializer(parse_start(json.dumps(start_event(encoding))))
    await serializer.setup(SimpleNamespace(audio_in_sample_rate=pipeline_rate))
    return serializer


# --- the start event and the audio ---


def test_the_start_event_says_which_stream_and_audio_format():
    stream = parse_start(json.dumps(start_event()))
    assert (stream.stream_id, stream.call_id, stream.encoding) == ("stream_1", "call_1", ALAW)
    assert parse_start(json.dumps(start_event("audio/mulaw"))).encoding == MULAW
    assert parse_start(json.dumps(start_event("audio/x-mulaw"))).encoding == MULAW
    assert parse_start(json.dumps(start_event(None))).encoding == ALAW  # no media_format: the documented one
    assert parse_start('{"event":"connected"}') is None and parse_start("not json") is None


@pytest.mark.parametrize(
    "encoding, rate", [("audio/opus", "8000"), ("audio/alaw", "16000"), ("audio/alaw", "x")]
)
def test_an_unusable_start_is_refused(encoding, rate):
    with pytest.raises(ValueError):
        parse_start(json.dumps(start_event(encoding, rate)))
    with pytest.raises(ValueError):
        parse_start(json.dumps({"event": "start", "start": {}}))


@pytest.mark.parametrize(
    "encoding, to_law", [("audio/alaw", audioop.lin2alaw), ("audio/mulaw", audioop.lin2ulaw)]
)
async def test_inbound_audio_is_decoded_to_the_pipelines_rate(encoding, to_law):
    serializer = await serializer_for(encoding)
    pcm = b"".join(int(8000 * (i % 8 - 4) / 4).to_bytes(2, "little", signed=True) for i in range(160))
    frame = None
    for _ in range(3):  # the resampler holds back a little at first
        frame = await serializer.deserialize(media(to_law(pcm, 2))) or frame
    assert isinstance(frame, InputAudioRawFrame) and frame.sample_rate == 16000 and frame.num_channels == 1
    assert len(frame.audio) > 0 and len(frame.audio) % 2 == 0
    assert max(audioop.max(frame.audio, 2), 1) > 1000  # not silence: it round-trips


async def test_any_chunk_size_is_taken_and_the_rest_is_dropped():
    serializer = await serializer_for()
    assert await serializer.deserialize(media(b"\xd5" * 100))  # not 160 bytes
    assert await serializer.deserialize(media(b"\xd5" * 160, track="outbound")) is None
    assert await serializer.deserialize('{"event":"mark","mark":{"name":"x"}}') is None
    assert await serializer.deserialize('{"event":"transfer","target":"123"}') is None
    assert await serializer.deserialize("garbage") is None
    assert await serializer.deserialize('{"event":"media","media":{}}') is None
    assert await serializer.deserialize(" " * (70 * 1024)) is None


async def test_outbound_audio_is_a_law_8khz_in_the_exact_shape():
    serializer = await serializer_for()
    pcm = b"\x10\x20" * 640  # 40 ms at 16 kHz
    sent = await serializer.serialize(OutputAudioRawFrame(audio=pcm, sample_rate=16000, num_channels=1))
    message = json.loads(sent)
    assert list(message) == ["event", "stream_sid", "media"] and list(message["media"]) == ["payload"]
    assert message["event"] == "media" and message["stream_sid"] == "stream_1"
    audio = base64.b64decode(message["media"]["payload"])
    assert 300 <= len(audio) <= 330 and audioop.alaw2lin(audio, 2)[:2] != b"\0\0"  # ~40 ms of A-law at 8 kHz
    mulaw = await serializer_for("audio/mulaw")
    audio = base64.b64decode(
        json.loads(await mulaw.serialize(OutputAudioRawFrame(pcm, 16000, 1)))["media"]["payload"]
    )
    assert audioop.ulaw2lin(audio, 2)  # declared mu-law goes out as mu-law


async def test_barge_in_sends_clear_and_stop_cancels():
    serializer = await serializer_for()
    assert json.loads(await serializer.serialize(InterruptionFrame())) == {
        "event": "clear",
        "stream_sid": "stream_1",
    }
    stops = []

    async def on_stop():
        stops.append(1)

    serializer.on_stop = on_stop
    assert await serializer.deserialize('{"event":"stop","stop":{"callSid":"c"}}') is None
    assert stops == [1]


# --- the /voicelink/ws route ---

SESSIONS = {
    "t": {"sid": "c", "call": "c", "channel": "phone", "carrier": "voicelink"},
    "capped": {"sid": "c", "call": "c", "channel": "phone", "carrier": "voicelink", "max_seconds": 90},
    "vobiz": {"sid": "c", "call": "c", "channel": "phone"},
    "browser": {"sid": "b"},
}


@pytest.fixture
async def link(monkeypatch):
    """Runs voicelink_call() on a fake socket; the fake dashboard swaps tickets for the SESSIONS' tokens:
    (running, socket, dashboard, runs, built). `dashboard.connects` holds what it was asked."""
    runs, built = [], []
    real_build, real_run = bot_module.build_pipeline, bot_module.CallRun

    def build(call, transport, **services):
        built.append(call)
        return real_build(call, transport, stt=IdentityFilter(), llm=FakeLLM("Okay."), tts=PhoneTTS())

    class Recorded(real_run):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            runs.append(self)

    monkeypatch.setattr(bot_module, "build_pipeline", build)
    monkeypatch.setattr(bot_module, "CallRun", Recorded)
    monkeypatch.setattr(bot_module, "read_session_token", SESSIONS.get)
    calls = []

    async def start(token="t", spec=SPEC, messages=None, query=None):
        socket, dashboard = FakeVobiz("", {"event": "connected"}), Dashboard(spec)
        socket.query_params = {"t": "ticket-secret"} if query is None else query
        dashboard.connects = []

        async def connect(body):
            dashboard.connects.append(body)
            return token  # a SESSIONS key, or None for a refusal

        monkeypatch.setattr(bot_module, "voicelink_connect", connect)
        for message in messages or (start_event(),):
            socket.send(message)
        monkeypatch.setattr(bot_module, "RuntimeApi", lambda t: dashboard)
        running = asyncio.create_task(bot_module.voicelink_call(socket))
        calls.append((socket, running))
        return running, socket, dashboard, runs, built

    yield start
    for socket, running in calls:
        if not running.done():
            socket.hang_up()
            await asyncio.wait({running}, timeout=10)


def test_the_route_needs_exactly_one_ticket(monkeypatch):
    monkeypatch.setattr(bot_module, "voicelink_connect", lambda body: pytest.fail("the dashboard was asked"))
    app = FastAPI()
    bot_module.add_voicelink_route(app)
    with TestClient(app) as client:
        for path in ("/voicelink/ws", "/voicelink/ws?token=old.form", "/voicelink/ws?t=a&w=b"):
            with client.websocket_connect(path) as ws, pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_text()
            assert closed.value.code == 1008


async def test_an_outbound_ticket_is_swapped_for_the_session_and_the_call_runs(link):
    running, socket, dashboard, runs, built = await link()
    await until(lambda: socket.events("media"))
    assert dashboard.connects == [{"ticket": "ticket-secret", "to": "+2", "from": "+1", "callSid": "call_1"}]
    assert built and socket.closed is None
    socket.hang_up()
    await asyncio.wait_for(running, 10)


async def test_an_inbound_workspace_ticket_forwards_the_starts_numbers(link):
    running, socket, dashboard, runs, built = await link(query={"w": "ws-ticket"})
    await until(lambda: socket.events("media"))
    assert dashboard.connects == [{"workspace": "ws-ticket", "to": "+2", "from": "+1", "callSid": "call_1"}]
    socket.hang_up()
    await asyncio.wait_for(running, 10)


async def test_refusals_close_with_1008_before_any_pipeline(link):
    from loguru import logger

    logs = []
    sink = logger.add(logs.append)
    # the web said no (None), a bad token, a Vobiz token, a browser token
    for token in (None, "forged", "vobiz", "browser"):
        running, socket, dashboard, runs, built = await link(token)
        await asyncio.wait_for(running, 5)
        assert socket.closed == 1008 and not built and not dashboard.records
    logger.remove(sink)
    text = "".join(map(str, logs))
    assert "refused" in text and "ticket-secret" not in text and "+1" not in text and "forged" not in text


async def test_the_vobiz_route_refuses_a_voicelink_token(monkeypatch):
    monkeypatch.setattr(bot_module, "read_session_token", SESSIONS.get)
    monkeypatch.setattr(bot_module, "RuntimeApi", lambda t: pytest.fail("the dashboard was asked"))
    socket = FakeVobiz("t")
    await bot_module.phone_call(socket)
    assert socket.closed == 1008


@pytest.fixture
async def web(monkeypatch):
    """A local stand-in for the dashboard's connect endpoint: (set its answer, the bodies it got)."""
    from aiohttp import web as aioweb

    answer, bodies = {"status": 200, "json": {"token": "tok"}, "delay": 0}, []

    async def handler(request):
        bodies.append((await request.json(), request.headers.get("authorization")))
        await asyncio.sleep(answer["delay"])
        return aioweb.json_response(answer["json"], status=answer["status"])

    app = aioweb.Application()
    app.router.add_post("/api/runtime/telephony/voicelink/connect", handler)
    runner = aioweb.AppRunner(app)
    await runner.setup()
    site = aioweb.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    monkeypatch.setenv("DASHBOARD_URL", f"http://127.0.0.1:{port}")
    yield answer, bodies
    await runner.cleanup()


async def test_the_connect_request_and_its_refusals(web, monkeypatch):
    from voice import runtime_api

    answer, bodies = web
    assert await runtime_api.voicelink_connect({"ticket": "x"}) == "tok"
    assert bodies == [({"ticket": "x"}, None)]  # JSON, no bearer
    for refused in ({"status": 403, "json": {"error": {}}}, {"status": 200, "json": {"nope": 1}}):
        answer.update(refused)
        assert await runtime_api.voicelink_connect({"ticket": "x"}) is None
    answer.update(status=200, json={"token": "tok"}, delay=1)  # too slow
    monkeypatch.setattr(runtime_api, "CONNECT_TIMEOUT_SECS", 0.1)
    assert await runtime_api.voicelink_connect({"ticket": "x"}) is None


async def test_no_valid_start_closes_without_a_pipeline(link):
    running, socket, dashboard, runs, built = await link(messages=(start_event("audio/opus"),))
    await asyncio.wait_for(running, 5)
    assert socket.closed == 1011 and not built and not dashboard.connects  # the web isn't asked


async def test_the_greeting_plays_barge_in_clears_and_stop_ends_the_call(link):
    running, socket, dashboard, runs, _ = await link()
    await until(lambda: socket.events("media"))
    first = socket.events("media")[0]
    assert first["stream_sid"] == "stream_1" and first["media"]["payload"]
    assert dashboard.starts == [("voice", "phone")]
    await runs[0].worker.queue_frame(
        InterruptionWorkerFrame(),
        FrameDirection.UPSTREAM,
    )
    await until(lambda: socket.events("clear"))
    assert socket.events("clear") == [{"event": "clear", "stream_sid": "stream_1"}]
    socket.send({"event": "stop", "stop": {"callSid": "call_1"}})
    await asyncio.wait_for(running, 10)
    record = dashboard.ending()  # recorded as a Vobiz caller hanging up is: left() ran, outcome None
    assert record["status"] == "ended" and record["outcome"] is None and "connected_seconds" in record
    assert runs[0].call.state.ended and runs[0].disconnected_at is not None
    assert dashboard.hangups == 0  # no Vobiz hang-up request for a VoiceLink call


async def test_the_agent_ending_the_call_closes_the_socket(link):
    running, socket, dashboard, runs, _ = await link()
    await until(lambda: socket.events("media"))
    runs[0].call.end("ended")
    await runs[0].hangup.end(None)
    await asyncio.wait_for(running, 10)
    assert socket.closed is not None and dashboard.ending()["outcome"] == "ended"
    assert dashboard.hangups == 0 and not socket.events("stop")


async def test_voicelink_calls_never_transfer_even_with_handoff_on_but_vobiz_calls_do(link):
    spec = with_handoff()
    running, socket, dashboard, runs, _ = await link(spec=spec)
    await until(lambda: runs)
    assert runs[0].call.handoff_status() == "off"
    assert "transfer_to_person" not in [f.name for f in runs[0].call.global_functions()]
    socket.hang_up()
    await asyncio.wait_for(running, 10)

    plain = bot_module.CallFlow(spec, [], dashboard)
    assert "transfer_to_person" in [f.name for f in plain.global_functions()]
    assert plain.handoff_status() == "open"


def test_the_token_never_reaches_the_logs_on_the_new_path():
    bot_module.hide_query_strings()
    record = logging.LogRecord(
        "uvicorn.error",
        logging.INFO,
        "",
        0,
        '%s - "WebSocket %s" [accepted]',
        ("1.2.3.4:5", "/voicelink/ws?token=abc.def"),
        None,
    )
    assert all(f.filter(record) for f in logging.getLogger("uvicorn.error").filters)
    assert "abc.def" not in record.getMessage() and "/voicelink/ws" in record.getMessage()
    for query in ("?t=tick.et", "?w=work.space"):
        line = logging.LogRecord(
            "uvicorn.error", logging.INFO, "", 0, "WebSocket %s", (f"/voicelink/ws{query}",), None
        )
        assert all(f.filter(line) for f in logging.getLogger("uvicorn.error").filters)
        assert line.getMessage() == "WebSocket /voicelink/ws"


@pytest.mark.parametrize(
    "name", ["alaw", "AUDIO/ALAW", "PCMA", "g711_alaw", "G711A", "audio/alaw; rate=8000"]
)
def test_a_law_aliases(name):
    assert parse_start(json.dumps(start_event(name))).encoding == ALAW


@pytest.mark.parametrize(
    "name", ["mulaw", "ULAW", "audio/mulaw", "Audio/X-Mulaw", "pcmu", "g711_ulaw", "g711u"]
)
def test_mu_law_aliases(name):
    assert parse_start(json.dumps(start_event(name))).encoding == MULAW


def test_other_names_are_still_refused():
    for name in ("pcm", "linear16", "opus", "x"):
        with pytest.raises(ValueError):
            parse_start(json.dumps(start_event(name)))


async def test_a_token_cap_ends_the_call_as_the_time_limit_and_shortens_the_specs_limit():
    call, clock, hangup = CallFlow(SPEC, [], FakeApi()), Clock(), Hangup()  # the spec has no limit
    await enforce_call_limit(call, hangup, nothing, sleep=clock.sleep, cap=90)
    assert clock.waits == [90, GOODBYE_GRACE_SECS]
    assert call.state.outcome == "time_limit" and len(hangup.ends) == 1 and hangup.cancels == 1

    call, clock = CallFlow(limited(300, 60), [], FakeApi()), Clock()  # the credit left is the shorter
    await enforce_call_limit(call, Hangup(), nothing, sleep=clock.sleep, cap=200)
    assert clock.waits == [140, 60, GOODBYE_GRACE_SECS]
    call, clock = CallFlow(limited(300, 60), [], FakeApi()), Clock()  # the spec's is the shorter
    await enforce_call_limit(call, Hangup(), nothing, sleep=clock.sleep, cap=900)
    assert clock.waits == [240, 60, GOODBYE_GRACE_SECS]
    call, clock = CallFlow(SPEC, [], FakeApi()), Clock()  # no cap, no limit: unchanged
    await enforce_call_limit(call, Hangup(), nothing, sleep=clock.sleep)
    assert clock.waits == []


def test_only_a_positive_integer_caps_the_call():
    assert [bot_module.call_cap({"max_seconds": v}) for v in (90, 0, -5, 1.5, "90", True, None)] == [
        90,
        None,
        None,
        None,
        None,
        None,
        None,
    ]
    assert bot_module.call_cap({}) is None


async def test_the_tokens_cap_reaches_the_call(link):
    running, socket, dashboard, runs, _ = await link("capped")
    await until(lambda: runs)
    assert runs[0].max_seconds == 90
    socket.hang_up()
    await asyncio.wait_for(running, 10)
