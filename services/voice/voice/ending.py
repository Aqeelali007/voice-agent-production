"""Ending a call, and the call's time limit (new_features.md Part 7).

The limit is enforced here, in the runtime process that runs the call's pipeline, never in the browser:
it holds when the tab closes, the caller goes silent or the page's own timer fails. At the warning point
the agent tells the caller, in the call's language, through the normal LLM and voice (voice/context.py,
"This reply"); at the limit it says a short goodbye and the call ends, by code, not by the LLM. How the
call ended is decided once (CallFlow.end), so the limit, a hang-up and the flow's own ending can race
without a second end or reason.

A reconnect (a new connection on the same session) gets only the time left: the timer counts from the call's
start as the dashboard recorded it (/api/runtime/call answers with it), else from this connection.
shortcut: the two clocks (the dashboard's database and this machine) are assumed to agree to within seconds;
compare against the dashboard's own clock if they run on different machines.
"""

import asyncio
import time
from collections.abc import Awaitable, Callable
from typing import Protocol

from loguru import logger
from pipecat.frames.frames import EndFrame, InterruptionFrame, TTSSpeakFrame

from voice.flow import CallFlow
from voice.prompts import DEFAULT_LINES

GOODBYE_GRACE_SECS = 15  # time for the goodbye to be said before the call is cut off regardless


class Hangup(Protocol):
    """Ends the call on the line: `end` after saying `goodbye`, `cancel` at once. Both may be called again."""

    async def end(self, goodbye: str | None) -> None: ...
    async def cancel(self) -> None: ...


class PipelineHangup:
    """Ends a call by ending its pipeline, which closes the WebRTC connection with it, or, on a phone call,
    sends Vobiz the stream's `stop`, which hangs up (voice/vobiz.py)."""

    def __init__(self, worker):
        self._worker = worker
        self._ending = False

    async def end(self, goodbye: str | None) -> None:
        if self._ending:
            return
        self._ending = True
        # Whatever the agent is saying stops; the goodbye is said, then the pipeline ends. All three go down
        # the pipeline in this order, so the interruption can't overtake the goodbye and cut it off.
        goodbye_frames = [TTSSpeakFrame(goodbye, append_to_context=False)] if goodbye else []
        await self._worker.queue_frames([InterruptionFrame(), *goodbye_frames, EndFrame()])

    async def cancel(self) -> None:
        await self._worker.cancel()  # does nothing once the pipeline has finished


async def enforce_call_limit(
    call: CallFlow,
    hangup: Hangup,
    remind: Callable[[], Awaitable[None]],
    *,
    started_at: float | None = None,
    now: Callable[[], float] = time.time,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    grace: float = GOODBYE_GRACE_SECS,
    cap: int | None = None,
) -> None:
    """Runs from the caller's connection (voice/bot.py); cancelled when the call ends first. Without a limit
    in the spec it returns at once. `started_at` (epoch seconds) is when the call first started, as the
    dashboard recorded it: a reconnect gets only the time left, and ends at once if that's gone. `remind` has
    the agent reply now (with the warning in its prompt); if it fails, the end still comes. `cap` (a phone
    token's max_seconds: the credit left) shortens the spec's limit, or is the limit if there's none."""
    limit = call.spec.call_limit
    max_seconds = min(limit.max_seconds, cap) if limit and cap else (cap or (limit and limit.max_seconds))
    if not max_seconds:
        return
    warn = limit.warn_seconds if limit else None
    left = max_seconds - (max(0.0, now() - started_at) if started_at else 0.0)
    if warn and left > warn:
        await sleep(left - warn)
        if not call.state.ended:
            call.state.time_warning = warn
            call.emit("time_warning", seconds_left=warn)
            try:
                await remind()
            except Exception as error:
                logger.warning(f"the time limit's warning couldn't be said: {error!r}")
        await sleep(warn)
    elif left > 0:  # no warning, or a reconnect already inside the warning time
        await sleep(left)
    if call.end("time_limit"):
        await hangup.end(DEFAULT_LINES["time_limit"][call.state.language])
    await sleep(grace)
    await hangup.cancel()  # however the call was ending, it doesn't outlive its limit
