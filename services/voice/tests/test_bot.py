"""voice/bot.py's wiring of the time limit: it starts when the caller connects, counts from the call's
recorded start, and is cancelled when the call is over. The dashboard and the browser are simulated; the call
is typed (no speech services), its limit has no warning (so no LLM reply); nothing reaches a vendor."""

import asyncio
import time
from types import SimpleNamespace

import pytest
from pipecat.processors.filters.identity_filter import IdentityFilter

from tests.test_ending import limited
from voice import bot as bot_module


class Dashboard:
    """The runtime API: the spec, the call's recorded start, and the call record at the end."""

    def __init__(self, spec, started_at):
        self.spec, self.started_at, self.records = spec, started_at, []

    async def session(self):
        return self.spec, []

    async def start_call(self, mode):
        return self.started_at

    async def report_call(self, method, record):
        self.records.append((method, record))


class Browser:
    """The transport: no audio, and its events fired by the test."""

    def __init__(self):
        self.handlers = {}
        self.wired = asyncio.Event()  # bot() has registered its handlers

    def event_handler(self, name):
        def register(handler):
            self.handlers[name] = handler
            if name == "on_client_disconnected":  # its last
                self.wired.set()
            return handler

        return register

    async def fire(self, name):
        await self.handlers[name](self, None)

    def input(self):
        return IdentityFilter()

    def output(self):
        return IdentityFilter()


@pytest.fixture
def call(monkeypatch):
    """Runs bot() for a call on `spec`; returns (the running bot, the browser, the dashboard, the timers)."""
    monkeypatch.setenv("SARVAM_API_KEY", "test")  # the LLM client is built, never called
    timers = []
    real = bot_module.enforce_call_limit

    async def timed(*args, **kwargs):
        timers.append(asyncio.current_task())
        await real(*args, sleep=lambda s: asyncio.sleep(s / 1000), **kwargs)  # a minute is 60 ms

    monkeypatch.setattr(bot_module, "enforce_call_limit", timed)
    monkeypatch.setattr(bot_module, "read_session_token", lambda token: {"sid": "call"})

    async def start(spec, started_at=None):
        dashboard, browser = Dashboard(spec, started_at), Browser()
        monkeypatch.setattr(bot_module, "RuntimeApi", lambda token: dashboard)

        async def create_transport(runner_args, params):
            return browser

        monkeypatch.setattr(bot_module, "create_transport", create_transport)
        args = SimpleNamespace(body={"session": "t", "mode": "text"}, handle_sigint=False)
        running = asyncio.create_task(bot_module.bot(args))
        await asyncio.wait_for(browser.wired.wait(), 10)
        await asyncio.sleep(0.2)  # the pipeline starts
        return running, browser, dashboard, timers

    return start


def ending(dashboard):
    [(method, record)] = [r for r in dashboard.records if r[0] == "PATCH"]
    return record["outcome"]


async def test_a_client_that_connects_but_never_says_its_ready_is_still_ended_at_the_limit(call):
    running, browser, dashboard, timers = await call(limited(60, 0))
    await browser.fire("on_client_connected")  # and never on_client_ready
    await asyncio.wait_for(running, 10)
    assert len(timers) == 1 and ending(dashboard) == "time_limit"


async def test_a_reconnect_doesnt_get_a_fresh_limit(call):
    # The session's call started 7300 s ago, on an earlier connection; its limit is 7200 s.
    running, browser, dashboard, _ = await call(limited(7200, 0), started_at=time.time() - 7300)
    await browser.fire("on_client_connected")
    await asyncio.wait_for(running, 2)  # ended at once; a fresh limit would take 7.2 (simulated) s
    assert ending(dashboard) == "time_limit"


async def test_the_timer_is_cancelled_when_the_call_ends_first(call):
    running, browser, dashboard, timers = await call(limited(7200, 0))
    await browser.fire("on_client_connected")
    await asyncio.sleep(0.1)
    await browser.fire("on_client_disconnected")  # the caller hangs up
    await asyncio.wait_for(running, 10)
    await asyncio.sleep(0)
    assert timers[0].cancelled() and ending(dashboard) is None
