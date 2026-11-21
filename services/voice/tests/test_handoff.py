"""Human handoff (new_features.md Part 5): offered only when set up and in hours, and confirmed to the caller
only after the transfer seam reports success. The seam is simulated; no telephony provider is called."""

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from pipecat.frames.frames import InterruptionWorkerFrame

from tests.fakes import SPEC, FakeApi, FakeTransfer, with_handoff
from voice.context import build_system_prompt
from voice.flow import CallFlow
from voice.handoff import NoTelephony, TransferResult, in_hours
from voice.prompts import (
    ALTERNATIVES,
    CALLBACK_RULE,
    DEFAULT_LINES,
    HANDOFF_OPEN,
    HANDOFF_UNAVAILABLE,
)

WEEKDAYS_9_TO_6 = [{"days": ["mon", "tue", "wed", "thu", "fri"], "opens": "09:00", "closes": "18:00"}]
MONDAY_10 = datetime(2026, 11, 16, 10, 0, tzinfo=UTC)  # a Monday
MONDAY_20 = datetime(2026, 11, 16, 20, 0, tzinfo=UTC)


def flow(spec=SPEC, transfer=None, now=MONDAY_10):
    return CallFlow(spec, [], FakeApi(), transfer=transfer, now=lambda: now)


def tools(call):
    return [f.name for f in call.global_functions()]


def prompt(call, node="intent"):
    return build_system_prompt(
        call.spec, [], call.spec.node(node), call.state.collected, "en-IN", handoff=call.handoff_status()
    )


def events(call, *types):
    return [e for e in call.events if e["type"] in types]


class Worker:
    """Flows' worker, recording what's queued and when relative to the transfer."""

    def __init__(self, log):
        self.log = log

    async def queue_frame(self, frame, direction=None):
        self.log.append(type(frame).__name__)


# --- disabled or not set up ---


@pytest.mark.parametrize("spec", [SPEC, with_handoff(enabled=False)], ids=["not set up", "switched off"])
async def test_without_handoff_no_transfer_is_offered_and_the_handoff_step_takes_the_fallback(spec):
    call = flow(spec, transfer=FakeTransfer())
    assert call.handoff_status() == "off"
    assert "transfer_to_person" not in tools(call)
    text = prompt(call)
    assert HANDOFF_UNAVAILABLE["off"] in text and "transfer_to_person" not in text
    assert HANDOFF_OPEN.split(".")[0] not in text

    handoff = call.enter("handoff")  # the flow reaches its human_handoff step anyway
    assert [
        a for a in handoff["pre_actions"] if a["type"] == "tts_say"
    ] == []  # nothing like "connecting you"
    assert [f.name for f in handoff["functions"]] == ["end_call"]
    step = prompt(call, "handoff")
    assert "No one can take over the call now" in step and "transfer_to_person" not in step
    # Even a transfer the LLM wasn't offered attempts nothing.
    result, nxt = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert result["transferred"] is False and nxt is None and call.transfer.calls == []
    assert not events(call, "handoff_requested", "handoff_succeeded", "handoff_failed", "ended")


def test_the_alternative_is_offered_only_when_one_is_set_and_a_call_back_only_when_allowed():
    nothing = prompt(flow(SPEC))  # no handoff settings: no alternative, no promise either way
    assert "no one is available right now." in nothing and "call them back" not in nothing

    callback = prompt(flow(with_handoff(enabled=False)))
    assert ALTERNATIVES["callback"] in callback and CALLBACK_RULE[True] in callback

    message = prompt(flow(with_handoff(enabled=False, fallback="message", callback_allowed=False)))
    assert ALTERNATIVES["message"] in message and CALLBACK_RULE[False] in message
    assert "call them back" not in message


# --- enabled, outside hours ---


async def test_outside_the_teams_hours_the_fallback_is_offered_and_no_transfer_is_attempted():
    seam = FakeTransfer()
    call = flow(with_handoff(hours=WEEKDAYS_9_TO_6, timezone="UTC"), transfer=seam, now=MONDAY_20)
    assert call.handoff_status() == "closed"
    text = prompt(call)
    assert HANDOFF_UNAVAILABLE["closed"].format(team="the duty manager") in text
    assert ALTERNATIVES["callback"] in text and HANDOFF_OPEN.split(".")[0] not in text
    assert "Gas leak or safety risk: no one can take over now" in text  # the transfer rule, too

    result, nxt = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert result == {"transferred": False, "say": "No one is available right now" + ALTERNATIVES["callback"]}
    assert nxt is None and seam.calls == [] and not events(call, "handoff_requested")


def test_hours_follow_the_time_zone_days_and_overnight_rows():
    handoff = with_handoff(hours=WEEKDAYS_9_TO_6, timezone="Asia/Kolkata").handoff
    assert in_hours(handoff, datetime(2026, 11, 16, 4, 0, tzinfo=UTC))  # 09:30 in India, Monday
    assert not in_hours(handoff, datetime(2026, 11, 16, 3, 0, tzinfo=UTC))  # 08:30
    assert not in_hours(handoff, datetime(2026, 11, 15, 6, 0, tzinfo=UTC))  # Sunday
    night = with_handoff(
        hours=[{"days": ["fri"], "opens": "22:00", "closes": "02:00"}], timezone="UTC"
    ).handoff
    assert in_hours(night, datetime(2026, 11, 20, 23, 0, tzinfo=UTC))  # Friday night
    assert in_hours(night, datetime(2026, 11, 21, 1, 0, tzinfo=UTC))  # early Saturday: Friday's row
    assert not in_hours(night, datetime(2026, 11, 22, 1, 0, tzinfo=UTC))  # early Sunday
    assert in_hours(with_handoff().handoff, MONDAY_20)  # no hours: any time
    unknown = with_handoff(hours=WEEKDAYS_9_TO_6, timezone="Mars/Olympus").handoff
    assert not in_hours(unknown, MONDAY_10)  # an unreadable zone is closed, never a wrong transfer


# --- enabled, in hours ---


async def test_in_hours_the_agent_may_offer_a_person_through_the_transfer_function():
    call = flow(with_handoff(hours=WEEKDAYS_9_TO_6, timezone="UTC"))
    assert call.handoff_status() == "open" and "transfer_to_person" in tools(call)
    text = prompt(call)
    assert HANDOFF_OPEN.format(team="the duty manager") in text
    assert "Gas leak or safety risk: transfer (duty manager)" in text
    assert "+91 40 1234 5678" not in text  # the destination never reaches the prompt
    handoff = call.enter("handoff")
    assert "ask if that's all right" in prompt(call, "handoff")
    assert [a for a in handoff["pre_actions"] if a["type"] == "tts_say"] == []  # asks first


async def test_a_transfer_is_confirmed_only_after_the_seam_reports_success():
    log = []

    class Seam(FakeTransfer):
        async def transfer(self, destination, summary, transcript):
            log.append("transfer")
            assert call.state.outcome is None and not events(call, "handoff_succeeded")  # nothing said yet
            return await super().transfer(destination, summary, transcript)

    seam = Seam()
    call = flow(with_handoff(), transfer=seam)
    call.select_language("en-IN")
    call.enter("place_order")
    call.state.collected.update({"customer": "Ravi", "phone": "98480 12345"})
    call.emit("heard", text="The order keeps failing, get me a person")
    call.emit("tool", tool="create_order", name="Create order", input={}, ok=False, error="busy", ms=5)

    result, end = await call._transfer(
        {"reason": "Order can't be placed"}, SimpleNamespace(worker=Worker(log))
    )

    assert log == [InterruptionWorkerFrame.__name__, "transfer"]  # stopped speaking first
    assert result == {"transferred": True}
    assert end["pre_actions"] == [
        {"type": "tts_say", "text": DEFAULT_LINES["human_handoff"]["en-IN"]},
        {"type": "end_conversation"},
    ]
    assert call.state.outcome == "handoff"
    requested, succeeded, ended = events(call, "handoff_requested", "handoff_succeeded", "ended")
    assert succeeded == {"type": "handoff_succeeded", "team": "the duty manager"}
    assert ended == {"type": "ended", "outcome": "handoff"}
    summary = requested["summary"]
    assert summary == {
        "team": "the duty manager",
        "reason": "Order can't be placed",
        "language": "Indian English",
        "collected": {"customer": "Ravi", "phone": "98480 12345"},
        "steps": ["Create the order"],
        "tools": ["Create order: failed"],
        "caller_said": ["The order keeps failing, get me a person"],
    }
    destination, sent, transcript = seam.calls[0]
    assert destination == "+91 40 1234 5678" and sent == summary
    assert transcript == [{"who": "caller", "text": "The order keeps failing, get me a person"}]


# --- the transfer fails ---


@pytest.mark.parametrize(
    "seam",
    [
        NoTelephony(),  # the default while there's no phone line
        FakeTransfer(TransferResult(False, "busy")),
        FakeTransfer(RuntimeError("provider down")),
    ],
    ids=["no telephony", "refused", "error"],
)
async def test_a_failed_transfer_says_so_offers_the_fallback_and_is_never_tried_again(seam):
    call = flow(with_handoff(), transfer=seam)
    result, nxt = await call._transfer({"reason": "asked"}, SimpleNamespace())

    assert result["transferred"] is False and nxt is None  # the agent stays on the call
    assert "didn't go through" in result["say"] and ALTERNATIVES["callback"] in result["say"]
    assert call.state.outcome is None and not events(call, "handoff_succeeded", "ended")
    [failed] = events(call, "handoff_failed")
    assert failed["reason"]
    assert call.handoff_status() == "failed"
    text = prompt(call)
    assert HANDOFF_UNAVAILABLE["failed"].format(team="the duty manager") in text
    assert HANDOFF_OPEN.split(".")[0] not in text

    again, _ = await call._transfer({"reason": "asked again"}, SimpleNamespace())
    assert again["transferred"] is False and len(events(call, "handoff_requested")) == 1


async def test_no_answer_within_the_wait_is_a_failure():
    spec = with_handoff()
    spec = spec.model_copy(update={"handoff": spec.handoff.model_copy(update={"max_wait_secs": 0.05})})
    call = flow(spec, transfer=FakeTransfer(delay=1))
    result, _ = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert result["transferred"] is False
    assert events(call, "handoff_failed")[0]["reason"] == "No one took the call within 0.05 seconds."


def test_no_telephony_is_the_default_seam():
    assert isinstance(CallFlow(with_handoff(), [], FakeApi()).transfer, NoTelephony)


# --- a transfer racing the call's end ---


async def test_no_transfer_is_attempted_once_the_calls_end_is_decided():
    seam = FakeTransfer()
    call = flow(with_handoff(), transfer=seam)
    call.end("time_limit")
    result, nxt = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert result["transferred"] is False and nxt is None and seam.calls == []
    assert not events(call, "handoff_requested")


async def test_a_success_that_comes_after_the_call_ended_is_neither_recorded_nor_confirmed():
    call = None

    class Seam(FakeTransfer):
        async def transfer(self, destination, summary, transcript):
            call.end("time_limit")  # the limit ends the call while the seam waits
            return await super().transfer(destination, summary, transcript)

    call = flow(with_handoff(), transfer=Seam())
    result, nxt = await call._transfer({"reason": "asked"}, SimpleNamespace())
    assert result["transferred"] is False and nxt is None  # no "connecting you" line
    assert not events(call, "handoff_succeeded") and call.state.outcome == "time_limit"
    assert events(call, "handoff_failed")[0]["reason"] == "The call ended before the transfer went through."


@pytest.mark.parametrize("status", ["off", "closed"])
def test_an_escalation_says_no_one_can_take_over_while_no_one_can(status):
    spec = SPEC if status == "off" else with_handoff(hours=WEEKDAYS_9_TO_6, timezone="UTC")
    complaint = flow(spec, now=MONDAY_20).enter("complaint")
    [escalation] = [f for f in complaint["functions"] if f.name == "escalation_to_handoff"]
    assert escalation.description == (
        "Call when the caller asks for a person; no one can take over, so you'll offer what's possible."
    )
    open_ = flow(with_handoff()).enter("complaint")
    [escalation] = [f for f in open_["functions"] if f.name == "escalation_to_handoff"]
    assert escalation.description == "Call when Gas leak or safety risk."


def test_a_switched_off_handoff_with_a_fallback_offers_that_alternative_at_its_step_and_when_asked():
    call = flow(with_handoff(enabled=False, destination=None, fallback="message", callback_allowed=False))
    call.enter("handoff")
    assert ALTERNATIVES["message"] in prompt(call)  # when the caller asks for a person
    assert "No one can take over the call now. Say so in a few words" + ALTERNATIVES["message"] in prompt(
        call, "handoff"
    )
