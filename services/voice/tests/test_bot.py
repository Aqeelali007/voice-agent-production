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

    def __init__(self, spec, started_at, delay=0.0):
        self.spec, self.started_at, self.delay, self.records = spec, started_at, delay, []

    async def session(self):
        return self.spec, []

    async def start_call(self, mode, channel=None, stop=None):
        """Answers after `delay` (None: never, until the call is over and the retries stop)."""
        if self.delay is None:
            await stop.wait()
            self.records.append(("start given up", None))
            return None
        await asyncio.sleep(self.delay)
        self.records.append(("start", None))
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

    async def start(spec, started_at=None, delay=0.0):
        dashboard, browser = Dashboard(spec, started_at, delay), Browser()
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


# --- a slow or failing start report ---


async def test_the_limit_runs_from_the_connection_while_the_start_report_is_still_being_retried(call):
    running, browser, dashboard, timers = await call(limited(60, 0), delay=None)  # it never lands
    await browser.fire("on_client_connected")
    await asyncio.wait_for(running, 10)
    assert len(timers) == 1 and ending(dashboard) == "time_limit"
    assert [kind for kind, _ in dashboard.records] == ["start given up", "PATCH"]


async def test_the_limit_counts_from_the_connection_not_from_when_the_start_report_lands(call, monkeypatch):
    begun = []

    async def timed(*args, started_at=None, **kwargs):
        begun.append(started_at)

    for started_at in (None, time.time() + 60):  # no answer, or a clock ahead of ours: it never gets longer
        begun.clear()
        running, browser, dashboard, _ = await call(limited(7200, 30), started_at, delay=0.2)
        monkeypatch.setattr(bot_module, "enforce_call_limit", timed)
        connected = time.time()
        await browser.fire("on_client_connected")
        await asyncio.sleep(0.1)  # before the report lands
        assert len(begun) == 1 and 0 <= begun[0] - connected < 0.1
        await asyncio.sleep(0.2)  # and after
        assert len(begun) == 1
        await browser.fire("on_client_disconnected")
        await asyncio.wait_for(running, 10)


async def test_on_a_reconnect_the_first_start_wins_even_when_it_comes_late(call):
    # Its call started 7300 s ago, its limit is 7200 s, and the dashboard says so only after retries.
    running, browser, dashboard, timers = await call(
        limited(7200, 0), started_at=time.time() - 7300, delay=0.3
    )
    await browser.fire("on_client_connected")
    await asyncio.sleep(0.1)
    assert len(timers) == 1 and not running.done()
    await asyncio.wait_for(running, 2)
    assert len(timers) == 2 and timers[0].cancelled() and ending(dashboard) == "time_limit"


async def test_a_call_that_ends_before_its_start_report_lands_still_reports_its_end_afterwards(call):
    running, browser, dashboard, _ = await call(limited(7200, 0), delay=0.5)
    await browser.fire("on_client_connected")
    await asyncio.sleep(0.05)
    await browser.fire("on_client_disconnected")
    await asyncio.wait_for(running, 10)  # raised CancelledError, and never reported the end
    assert [kind for kind, _ in dashboard.records] == ["start", "PATCH"]


async def test_a_browser_call_never_sends_its_connected_time(call):
    running, browser, dashboard, _ = await call(limited(60, 0))
    await browser.fire("on_client_connected")
    await asyncio.wait_for(running, 10)
    assert "connected_seconds" not in dict(dashboard.records)["PATCH"]
