"""Human handoff (new_features.md Part 5): when a person can be offered, the transfer seam, and the summary
the person gets.

The spec's `handoff` settings are what every transfer runs with; voice/flow.py offers it (transfer_to_person),
runs it from a human_handoff step, and falls back when no one can take the call. A transfer is confirmed to
the caller only after the seam reports success.
"""

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Protocol
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from loguru import logger

from voice.spec import Handoff

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
# shortcut: Windows has no time zone database without the tzdata package, so the zones without daylight saving
# that Indian businesses use are known here; others then count as closed. Add tzdata if other zones matter.
FIXED_ZONES = {"UTC": 0, "Asia/Kolkata": 330, "Asia/Calcutta": 330}

Status = Literal["open", "closed", "failed", "off"]


@dataclass
class TransferResult:
    ok: bool
    reason: str = ""  # why it failed, in words for the call record


class Transfer(Protocol):
    """Puts the caller through to `destination`, handing the person the summary and what was said; reports
    success only once someone has the call. A telephony provider's transfer API goes behind this."""

    async def transfer(
        self, destination: str, summary: dict[str, Any], transcript: list[dict[str, str]]
    ) -> TransferResult: ...


class NoTelephony:
    """shortcut: browser calls only, no telephony provider, so every transfer fails as not available; put the
    provider's transfer (and its success callback) behind Transfer when phone calls come."""

    async def transfer(self, destination, summary, transcript) -> TransferResult:
        return TransferResult(False, "No phone line is connected, so calls can't be transferred yet.")


async def run_transfer(
    seam: Transfer, handoff: Handoff, summary: dict[str, Any], transcript: list[dict[str, str]]
) -> TransferResult:
    """The seam's answer; no answer within max_wait_secs, or an error, is a failure."""
    try:
        async with asyncio.timeout(handoff.max_wait_secs):
            return await seam.transfer(handoff.destination or "", summary, transcript)
    except TimeoutError:
        return TransferResult(False, f"No one took the call within {handoff.max_wait_secs} seconds.")
    except Exception as error:
        logger.warning(f"transfer failed: {error!r}")
        return TransferResult(False, "The transfer didn't go through.")


def zone(name: str):
    """The time zone, or None if this runtime can't read it (voice/health.py refuses such a version)."""
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        minutes = FIXED_ZONES.get(name)
        return None if minutes is None else timezone(timedelta(minutes=minutes))


def _minutes(hhmm: str) -> int:
    hours, minutes = hhmm.split(":")
    return int(hours) * 60 + int(minutes)


def in_hours(handoff: Handoff, now: datetime) -> bool:
    """Whether the team takes calls at `now` (aware). No hours: any time. Overnight hours belong to the day
    they open on. A time zone that can't be read counts as closed: no transfer rather than a wrong one."""
    if not handoff.hours:
        return True
    local_zone = zone(handoff.timezone)
    if local_zone is None:
        logger.warning(f"handoff hours: unknown time zone {handoff.timezone!r}; treated as closed")
        return False
    local = now.astimezone(local_zone)
    minute = local.hour * 60 + local.minute
    today, yesterday = WEEKDAYS[local.weekday()], WEEKDAYS[local.weekday() - 1]
    for row in handoff.hours:
        opens, closes = _minutes(row.opens), _minutes(row.closes)
        if opens < closes:
            if today in row.days and opens <= minute < closes:
                return True
        elif (today in row.days and minute >= opens) or (yesterday in row.days and minute < closes):
            return True
    return False


def summary(
    handoff: Handoff, reason: str, language: str, collected: dict[str, Any], events: list[dict[str, Any]]
) -> dict[str, Any]:
    """Who, why, what was collected and tried, and the language, from the call so far (no model call)."""
    steps: list[str] = []
    for e in events:
        if e["type"] == "step" and (not steps or steps[-1] != e["name"]):
            steps.append(e["name"])
    return {
        "team": handoff.team,
        "reason": reason,
        "language": language,
        "collected": dict(collected),
        "steps": steps,
        "tools": [f"{e['name']}: {'worked' if e['ok'] else 'failed'}" for e in events if e["type"] == "tool"],
        "caller_said": [e["text"] for e in events if e["type"] == "heard"][-3:],
    }
