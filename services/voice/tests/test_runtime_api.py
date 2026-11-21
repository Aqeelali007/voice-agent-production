"""The runtime's side of the dashboard API: token checks, and the client against a stand-in dashboard."""

import base64
import hashlib
import hmac
import json
import time

import pytest
from aiohttp import web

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

    app = web.Application()
    app.add_routes(
        [
            web.get("/api/runtime/session", session),
            web.post("/api/runtime/knowledge/search", search),
            web.post("/api/runtime/tools/{tool}/execute", execute),
            web.post("/api/runtime/call", call),
            web.patch("/api/runtime/call", call),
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
    assert seen == [("search", {"query": "price"}), ("check_delivery_status", {"input": {"phone": "1"}})]


async def test_an_unreachable_dashboard_is_said_plainly():
    with pytest.raises(SessionError, match="can't be reached"):
        await RuntimeApi("good", "http://127.0.0.1:9").session()
    assert await RuntimeApi("good", "http://127.0.0.1:9").run_tool("t", {}) == {
        "ok": False,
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
