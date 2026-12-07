"""The runtime's side of the dashboard API: token checks, and the client against a stand-in dashboard."""

import asyncio
import base64
import hashlib
import hmac
import json
import time
import uuid

import pytest
from aiohttp import ClientConnectionError, ServerDisconnectedError, web

from tests.fakes import FIXTURE
from voice.runtime_api import RuntimeApi, SessionError, read_session_token

SECRET = "s" * 40


def token(secret=SECRET, **session):
    """Signed the way the dashboard signs it (apps/web/src/server/runtime/session.ts)."""
    body = {
        "sid": "x",
        "org": "o",
        "user": "u",
        "agent": "a",
        "version": "v",
        "exp": time.time() + 60,
        **session,
    }
    payload = base64.urlsafe_b64encode(json.dumps(body).encode()).rstrip(b"=").decode()
    signature = base64.urlsafe_b64encode(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest())
    return f"{payload}.{signature.rstrip(b'=').decode()}"


@pytest.fixture(autouse=True)
def secret(monkeypatch):
    monkeypatch.setenv("RUNTIME_SECRET", SECRET)


def test_a_token_is_accepted_only_while_its_ours_unchanged_and_unexpired(monkeypatch):
    assert read_session_token(token(agent="lakshmi"))["agent"] == "lakshmi"

    payload, signature = token().split(".")
    forged = base64.urlsafe_b64encode(json.dumps({"org": "other", "exp": time.time() + 60}).encode()).decode()
    assert read_session_token(f"{forged.rstrip('=')}.{signature}") is None
    assert read_session_token(token(exp=time.time() - 1)) is None
    assert read_session_token(token(secret="t" * 40)) is None
    assert read_session_token(None) is None and read_session_token("no-dot") is None

    monkeypatch.setenv("RUNTIME_SECRET", "short")
    assert read_session_token(token()) is None  # a weak secret is no secret


@pytest.fixture
async def dashboard():
    """A stand-in dashboard on this machine that records what the runtime sends."""
    seen = []

    async def session(request):
        seen.append(("session", request.headers["authorization"]))
        if request.headers["authorization"] != "Bearer good":
            return web.json_response(
                {"error": {"message": "This call's session token is expired."}}, status=401
            )
        return web.json_response(
            {"spec": json.loads(FIXTURE.read_text("utf-8")), "facts": [{"subject": "x"}]}
        )

    async def search(request):
        seen.append(("search", await request.json()))
        return web.json_response(
            {"error": {"message": "Knowledge search isn't available right now."}}, status=503
        )

    async def execute(request):
        seen.append((request.match_info["tool"], await request.json()))
        return web.json_response({"ok": True, "status": 200, "result": "out for delivery"})

    async def call(request):
        seen.append((request.method, await request.json()))
        if request.method == "PATCH":
            return web.json_response({"error": {"message": "That isn't a call record."}}, status=400)
        return web.json_response({"ok": True, "started_at": "2026-11-16T10:00:00.000Z"})

    async def transfer(request):  # telephony transfer (C3): refused for "+0", else dialing then answered
        if request.method == "POST":
            body = await request.json()
            seen.append(("transfer", body))
            if body["destination"] == "+0":
                return web.json_response({"error": {"message": "No phone line."}}, status=409)
            return web.json_response({"state": "dialing"}, status=202)
        seen.append(("poll", request.headers["authorization"]))
        return web.json_response({"state": "answered"})

    async def hangup(request):  # contract C4: no body; refused for a "bad" token
        seen.append(("hangup", request.headers["authorization"], await request.text()))
        if request.headers["authorization"] != "Bearer good":
            return web.json_response({"error": {"message": "Refused."}}, status=401)
        return web.json_response({"ok": True, "hung_up": True})

    app = web.Application()
    app.add_routes(
        [
            web.get("/api/runtime/session", session),
            web.post("/api/runtime/knowledge/search", search),
            web.post("/api/runtime/tools/{tool}/execute", execute),
            web.post("/api/runtime/call", call),
            web.patch("/api/runtime/call", call),
            web.post("/api/runtime/telephony/transfer", transfer),
            web.get("/api/runtime/telephony/transfer", transfer),
            web.post("/api/runtime/telephony/hangup", hangup),
        ]
    )
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    yield f"http://127.0.0.1:{port}", seen
    await runner.cleanup()


async def test_the_client_fetches_the_spec_with_the_token(dashboard):
    base, seen = dashboard
    spec, facts = await RuntimeApi("good", base).session()
    assert spec.agent.name == "Lakshmi Gas helpline" and facts == [{"subject": "x"}]
    assert seen == [("session", "Bearer good")]

    with pytest.raises(SessionError, match="expired"):
        await RuntimeApi("bad", base).session()


async def test_search_and_tool_runs_go_through_the_dashboard(dashboard):
    base, seen = dashboard
    api = RuntimeApi("good", base)
    assert await api.search("price") == {"error": "Knowledge search isn't available right now."}
    assert await api.run_tool("check_delivery_status", {"phone": "1"}) == {
        "ok": True,
        "status": 200,
        "result": "out for delivery",
    }
    assert seen[0] == ("search", {"query": "price"})
    tool, request = seen[1]
    assert tool == "check_delivery_status" and request["input"] == {"phone": "1"}
    assert str(uuid.UUID(request["attempt_key"])) == request["attempt_key"]


async def test_network_replay_preserves_an_attempt_key(dashboard):
    base, seen = dashboard
    api = RuntimeApi("good", base)
    attempt_key = str(uuid.uuid4())

    await api.run_tool("check_delivery_status", {"phone": "1"}, attempt_key)
    await api.run_tool("check_delivery_status", {"phone": "1"}, attempt_key)

    assert [body["attempt_key"] for _, body in seen] == [attempt_key, attempt_key]


async def test_an_unreachable_dashboard_is_said_plainly():
    with pytest.raises(SessionError, match="can't be reached"):
        await RuntimeApi("good", "http://127.0.0.1:9").session()
    assert await RuntimeApi("good", "http://127.0.0.1:9").run_tool("t", {}) == {
        "ok": False,
        "retryable": False,
        "error": "The tool couldn't be reached.",
    }


@pytest.mark.parametrize(
    "failure",
    [ClientConnectionError(), TimeoutError(), ValueError("not JSON"), (503, None)],
    ids=str,
)
async def test_ambiguous_tool_transport_results_are_not_retryable(monkeypatch, failure):
    api = RuntimeApi("good", "http://dashboard")

    async def request(*args):
        if isinstance(failure, Exception):
            raise failure
        return failure

    monkeypatch.setattr(api, "_request", request)

    assert await api.run_tool("t", {}) == {
        "ok": False,
        "retryable": False,
        "error": "The tool couldn't be reached.",
    }


async def test_a_definite_dashboard_4xx_keeps_its_tool_failure_shape(monkeypatch):
    api = RuntimeApi("good", "http://dashboard")

    async def request(*args):
        return 409, {"error": {"message": "That order cannot be changed."}}

    monkeypatch.setattr(api, "_request", request)

    assert await api.run_tool("t", {}) == {
        "ok": False,
        "error": "That order cannot be changed.",
    }


async def test_a_json_5xx_tool_response_is_not_retryable(monkeypatch):
    api = RuntimeApi("good", "http://dashboard")

    async def request(*args):
        return 503, {"error": {"message": "The write may have completed."}}

    monkeypatch.setattr(api, "_request", request)

    assert await api.run_tool("t", {}) == {
        "ok": False,
        "retryable": False,
        "error": "The tool couldn't be reached.",
    }


async def test_call_records_go_to_the_dashboard_and_never_break_the_call(dashboard):
    base, seen = dashboard
    api = RuntimeApi("good", base)
    await api.report_call("POST", {"mode": "voice"})
    await api.report_call("PATCH", {"status": "ended"})  # refused: logged, not raised
    assert seen == [("POST", {"mode": "voice"}), ("PATCH", {"status": "ended"})]

    await RuntimeApi("good", "http://127.0.0.1:9").report_call("POST", {"mode": "text"})  # unreachable
    await api.report_call("PATCH", {"events": [object()]})  # not JSON


async def test_the_calls_start_comes_back_from_the_dashboard_so_a_reconnect_keeps_it(dashboard):
    base, seen = dashboard
    assert await RuntimeApi("good", base).start_call("voice") == 1_794_823_200.0  # 2026-11-16 10:00 UTC
    assert seen[-1] == ("POST", {"mode": "voice"})
    assert await RuntimeApi("good", "http://127.0.0.1:9").start_call("text") is None  # unreachable
    await RuntimeApi("good", base).start_call("voice", "phone")
    assert seen[-1] == ("POST", {"mode": "voice", "channel": "phone"})


async def test_phone_transfers_are_asked_for_and_polled_through_the_dashboard(dashboard):
    base, seen = dashboard
    api = RuntimeApi("good", base)
    assert await api.start_transfer("+91 1", "a refund") == {"state": "dialing"}
    assert await api.transfer_state() == {"state": "answered"}
    assert seen == [("transfer", {"destination": "+91 1", "reason": "a refund"}), ("poll", "Bearer good")]

    assert await api.start_transfer("+0", "x") == {"state": "failed", "reason": "No phone line."}
    assert await RuntimeApi("good", "http://127.0.0.1:9").transfer_state() is None  # unreachable: ask again


async def test_the_hangup_safeguard_asks_the_dashboard_and_never_raises(dashboard, monkeypatch):
    base, seen = dashboard
    await RuntimeApi("good", base).hangup()
    assert seen == [("hangup", "Bearer good", "")]  # session-token auth, no body
    await RuntimeApi("bad", base).hangup()  # refused: logged, not raised
    await RuntimeApi("good", "http://127.0.0.1:9").hangup()  # unreachable: logged, not raised

    logged = []
    monkeypatch.setattr("voice.runtime_api.logger.warning", logged.append)
    monkeypatch.setattr("voice.runtime_api.HANGUP_TIMEOUT_SECS", 0.01)

    async def slow(*args):
        await asyncio.sleep(1)

    api = RuntimeApi("secret-token-value", base)
    monkeypatch.setattr(api, "_request", slow)
    await api.hangup()  # a slow dashboard doesn't hold the call's end up
    assert logged == ["hangup not sent: TimeoutError"]


async def test_a_failed_request_is_logged_without_its_headers(monkeypatch):
    from aiohttp import ClientResponseError, RequestInfo
    from multidict import CIMultiDict, CIMultiDictProxy
    from yarl import URL

    secret = "Bearer secret-session-token"
    info = RequestInfo(
        URL("http://dashboard/api/runtime/call"),
        "POST",
        CIMultiDictProxy(CIMultiDict({"Authorization": secret})),
        URL("http://dashboard/api/runtime/call"),
    )
    logged = []
    monkeypatch.setattr("voice.runtime_api.logger.warning", logged.append)
    api = RuntimeApi("secret-session-token", "http://dashboard")

    async def refused(*args):
        raise ClientResponseError(info, (), status=502, message="Bad Gateway", headers=info.headers)

    monkeypatch.setattr(api, "_request", refused)
    monkeypatch.setattr("voice.runtime_api.REPORTS", {"POST": (1, (0, 0))})
    assert await api.report_call("POST", {"mode": "voice"}) is None
    assert await api.transfer_state() is None
    assert logged == [
        "call record not saved: ClientResponseError 502",
        "transfer GET: ClientResponseError 502",
    ]
    assert "secret" not in "".join(logged)
    error = ClientResponseError(info, (), status=502, headers=info.headers)
    assert "secret-session-token" in repr(error.request_info)  # what a repr-based log line would have held


# --- the start and end reports are retried ---

SAVED = (200, {"ok": True, "started_at": "2026-11-16T10:00:00.000Z"})
STARTED = 1_794_823_200.0


@pytest.fixture
def scripted(monkeypatch):
    """A client whose requests meet these outcomes in turn (the last one repeats): (client, requests, log)."""

    def make(*outcomes):
        api, sent, logged = RuntimeApi("secret-session-token", "http://dashboard"), [], []

        async def request(method, path, body=None):
            outcome = outcomes[min(len(sent), len(outcomes) - 1)]
            sent.append(method)
            if outcome == "slow":
                await asyncio.sleep(5)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        monkeypatch.setattr(api, "_request", request)
        monkeypatch.setattr("voice.runtime_api.logger.warning", logged.append)
        monkeypatch.setattr("voice.runtime_api.REPORTS", dict.fromkeys(("POST", "PATCH"), (0.05, (0, 0))))
        return api, sent, logged

    return make


async def test_a_report_that_lands_the_first_time_is_sent_once(scripted):
    api, sent, logged = scripted(SAVED)
    assert await api.start_call("voice", "phone") == STARTED
    assert await api.report_call("PATCH", {}) == SAVED[1]
    assert sent == ["POST", "PATCH"] and not logged


@pytest.mark.parametrize(
    "failure",
    [
        ClientConnectionError("secret-session-token"),
        ServerDisconnectedError(),  # the reply was lost
        TimeoutError(),
        "slow",
        (429, {}),
        (500, None),
        (503, {"error": {"message": "Busy."}}),
    ],
    ids=str,
)
async def test_network_errors_timeouts_429_and_5xx_are_retried(scripted, failure):
    api, sent, logged = scripted(failure, failure, SAVED)
    assert await api.start_call("voice", "phone") == STARTED
    assert sent == ["POST"] * 3 and not logged

    api, sent, logged = scripted(failure)  # never: it gives up, and says so once, without the token
    assert await api.report_call("PATCH", {}) is None
    assert sent == ["PATCH"] * 3 and len(logged) == 1
    assert "secret" not in logged[0]


@pytest.mark.parametrize("refusal", [(400, {}), (401, {}), (404, {}), TypeError("not JSON")], ids=str)
async def test_other_failures_are_not_retried(scripted, refusal):
    for send in (lambda api: api.start_call("voice"), lambda api: api.report_call("PATCH", {})):
        api, sent, logged = scripted(refusal, SAVED)
        assert await send(api) is None
        assert len(sent) == 1 and len(logged) == 1


def test_all_the_attempts_together_are_short():
    from voice.runtime_api import REPORTS

    total = {method: limit * (len(waits) + 1) + sum(waits) for method, (limit, waits) in REPORTS.items()}
    assert total == {"POST": 10, "PATCH": 18, "PUT": 3}


async def test_once_told_to_stop_it_makes_no_more_attempts_but_lets_the_one_in_flight_finish(
    scripted, monkeypatch
):
    api, sent, logged = scripted((503, {}))
    monkeypatch.setattr("voice.runtime_api.REPORTS", {"POST": (1, (60, 60))})
    stop = asyncio.Event()
    starting = asyncio.create_task(api.start_call("voice", "phone", stop=stop))
    await asyncio.sleep(0.05)  # waiting before its second attempt
    stop.set()
    assert await asyncio.wait_for(starting, 1) is None
    assert sent == ["POST"]

    release = asyncio.Event()

    async def in_flight(method, path, body=None):
        sent.append("in flight")
        await release.wait()
        return SAVED

    monkeypatch.setattr(api, "_request", in_flight)
    starting = asyncio.create_task(api.start_call("voice", "phone", stop=stop))
    await asyncio.sleep(0.05)
    release.set()
    assert await asyncio.wait_for(starting, 1) == STARTED


async def test_a_lost_reply_and_a_proxys_error_page_are_retried_against_a_real_server(monkeypatch):
    seen = []

    async def call(request):
        seen.append(await request.json())
        if len(seen) == 1:
            request.transport.close()  # saved, but the reply never arrives
        if len(seen) == 2:
            return web.Response(status=502, text="<html>Bad Gateway</html>", content_type="text/html")
        if len(seen) == 3:
            return web.Response(status=429, text="slow down")
        return web.json_response(SAVED[1])

    app = web.Application()
    app.add_routes([web.patch("/api/runtime/call", call)])
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    monkeypatch.setattr("voice.runtime_api.REPORTS", {"PATCH": (2, (0, 0, 0))})
    record = {"status": "ended", "connected_seconds": 61.5}
    try:
        api = RuntimeApi("good", f"http://127.0.0.1:{port}")
        assert await api.report_call("PATCH", record) == SAVED[1]
    finally:
        await runner.cleanup()
    assert seen == [record] * 4  # the same report each time
