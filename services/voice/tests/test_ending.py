"""The call's time limit (new_features.md Part 7) and ending a call once. Time is simulated: the timer's sleep
is injected, so no test waits out a real limit."""

import asyncio

from pipecat.frames.frames import (
    EndFrame,
    InterruptionFrame,
    LLMRunFrame,
    TTSAudioRawFrame,
    TTSSpeakFrame,
)
from pipecat.pipeline.worker import PipelineWorker
from pipecat.processors.aggregators.llm_response_universal import LLMUserAggregatorParams
from pipecat.processors.filters.identity_filter import IdentityFilter
from pipecat.processors.frame_processor import FrameProcessor
from pipecat.turns.user_turn_strategies import ExternalUserTurnStrategies
from pipecat.workers.runner import WorkerRunner

from tests.fakes import SPEC, FakeApi, FakeLLM, FakeTransport, RecordingTTS
from voice.context import build_system_prompt
from voice.ending import GOODBYE_GRACE_SECS, PipelineHangup, enforce_call_limit
from voice.flow import CallFlow
from voice.pipeline import build_pipeline
from voice.prompts import DEFAULT_LINES
from voice.spec import CallLimit


def limited(max_seconds=300, warn_seconds=60):
    limit = CallLimit(max_seconds=max_seconds, warn_seconds=warn_seconds)
    return SPEC.model_copy(update={"call_limit": limit})


class Clock:
    """The timer's sleep: records each wait and returns at once."""

    def __init__(self):
        self.waits = []

    async def sleep(self, seconds):
        self.waits.append(seconds)


class Hangup:
    def __init__(self):
        self.ends, self.cancels = [], 0

    async def end(self, goodbye):
        self.ends.append(goodbye)

    async def cancel(self):
        self.cancels += 1


async def nothing():
    pass


def ended(call):
    return [e for e in call.events if e["type"] == "ended"]


async def test_the_caller_is_warned_then_the_call_is_ended_at_the_limit_by_code():
    call, clock, hangup, reminders = CallFlow(limited(), [], FakeApi()), Clock(), Hangup(), []

    async def remind():
        reminders.append(call.state.time_warning)

    await enforce_call_limit(call, hangup, remind, sleep=clock.sleep)

    assert clock.waits == [240, 60, GOODBYE_GRACE_SECS]  # the warning at 4 minutes, the end at 5
    assert reminders == [60]  # the agent replied with the warning in its prompt
    assert [e for e in call.events if e["type"] == "time_warning"] == [
        {"type": "time_warning", "seconds_left": 60}
    ]
    assert call.state.outcome == "time_limit" and ended(call) == [{"type": "ended", "outcome": "time_limit"}]
    assert hangup.ends == [DEFAULT_LINES["time_limit"]["te-IN"]]  # a goodbye in the call's language
    assert hangup.cancels == 1  # and cut off after the grace, whatever happens to the goodbye


async def test_a_reconnect_gets_only_the_time_left_from_the_calls_recorded_start():
    started = 1_000_000.0
    call, clock = CallFlow(limited(), [], FakeApi()), Clock()  # 5 minutes, warned 1 minute before
    await enforce_call_limit(
        call, Hangup(), nothing, started_at=started, now=lambda: started + 100, sleep=clock.sleep
    )
    assert clock.waits == [140, 60, GOODBYE_GRACE_SECS]  # 100 s already gone

    late = CallFlow(limited(), [], FakeApi())  # back inside the warning minute: no warning, the rest of it
    late_clock = Clock()
    await enforce_call_limit(
        late, Hangup(), nothing, started_at=started, now=lambda: started + 270, sleep=late_clock.sleep
    )
    assert late_clock.waits == [30, GOODBYE_GRACE_SECS] and late.state.outcome == "time_limit"

    over, over_clock, hangup = CallFlow(limited(), [], FakeApi()), Clock(), Hangup()
    await enforce_call_limit(
        over, hangup, nothing, started_at=started, now=lambda: started + 900, sleep=over_clock.sleep
    )
    assert over_clock.waits == [GOODBYE_GRACE_SECS]  # already past the limit: it ends at once
    assert over.state.outcome == "time_limit" and len(hangup.ends) == 1


async def test_a_failed_reminder_neither_stops_the_timer_nor_the_end():
    call, hangup = CallFlow(limited(), [], FakeApi()), Hangup()

    async def remind():
        raise RuntimeError("the pipeline is gone")

    await enforce_call_limit(call, hangup, remind, sleep=Clock().sleep)
    assert call.state.outcome == "time_limit" and len(hangup.ends) == 1 and hangup.cancels == 1


async def test_a_limit_without_a_warning_just_ends():
    call, clock, hangup = CallFlow(limited(120, 0), [], FakeApi()), Clock(), Hangup()
    await enforce_call_limit(call, hangup, nothing, sleep=clock.sleep)
    assert clock.waits == [120, GOODBYE_GRACE_SECS]
    assert not [e for e in call.events if e["type"] == "time_warning"] and call.state.outcome == "time_limit"


def test_the_warning_goes_into_one_reply_in_the_calls_language():
    note = build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "hi-IN", time_left=60)
    assert "## This reply" in note and "time limit in about 60 seconds" in note and "spoken Hindi" in note
    assert "about 2 minutes" in build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "hi-IN", time_left=120)


async def test_with_no_one_on_the_line_the_limit_still_warns_and_ends_the_running_call():
    """A real pipeline with nothing from the caller (a closed tab, a silent client): only the timer acts."""
    call = CallFlow(limited(), [], FakeApi())
    call.select_language("en-IN")
    call.enter("intent")
    llm, tts = FakeLLM("We have about a minute left.", delay=0), RecordingTTS()
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    built = build_pipeline(call, FakeTransport(), stt=IdentityFilter(), llm=llm, tts=tts, user_params=params)
    worker = PipelineWorker(built.pipeline, enable_rtvi=False, idle_timeout_secs=None)
    started = asyncio.Event()

    @worker.event_handler("on_pipeline_started")
    async def on_started(worker, frame):
        started.set()

    running = asyncio.create_task(WorkerRunner(handle_sigint=False).run(worker))
    await asyncio.wait_for(started.wait(), 10)

    async def remind():
        await worker.queue_frames([LLMRunFrame()])

    timer = asyncio.create_task(
        enforce_call_limit(call, PipelineHangup(worker), remind, sleep=lambda s: asyncio.sleep(s / 1000))
    )
    await asyncio.wait_for(running, 10)  # the pipeline ends by itself
    timer.cancel()  # as voice/bot.py does once the call is over

    assert "time limit in about 60 seconds" in llm.contexts[0][0]["content"]
    assert all("time limit" not in c[0]["content"] for c in llm.contexts[1:])  # one reply only
    assert tts.spoken[-1] == DEFAULT_LINES["time_limit"]["en-IN"]  # the goodbye, said before the end
    assert call.state.outcome == "time_limit" and len(ended(call)) == 1


# --- one end, one reason ---


async def test_the_limit_the_caller_hanging_up_and_the_flows_ending_end_the_call_once():
    call, hangup = CallFlow(limited(), [], FakeApi()), Hangup()
    await enforce_call_limit(call, hangup, nothing, sleep=Clock().sleep)
    assert call.end(None) is False  # the caller hangs up just after
    closing = call.enter("closing")  # and the flow reaches its ending
    _, end = await closing["functions"][0].handler({}, None)
    assert end["pre_actions"][-1] == {"type": "end_conversation"}
    assert call.state.outcome == "time_limit" and len(ended(call)) == 1 and len(hangup.ends) == 1


async def test_a_call_already_ending_keeps_its_reason_and_says_no_second_goodbye():
    call, hangup = CallFlow(limited(), [], FakeApi()), Hangup()
    closing = call.enter("closing")  # the flow ended the call just before the limit
    await closing["functions"][0].handler({}, None)
    await enforce_call_limit(call, hangup, nothing, sleep=Clock().sleep)
    assert call.state.outcome == "ended" and ended(call) == [{"type": "ended", "outcome": "ended"}]
    assert hangup.ends == [] and hangup.cancels == 1  # still cut off if its goodbye never finishes
    assert not [e for e in call.events if e["type"] == "time_warning"]  # nor warned once it was ending

    gone = CallFlow(limited(), [], FakeApi())
    gone.end(None)  # the caller hung up first
    await enforce_call_limit(gone, hangup, nothing, sleep=Clock().sleep)
    assert gone.state.outcome is None and ended(gone) == []


class SlowTTS(RecordingTTS):
    """Five audio chunks a line, 20 ms apart: an interruption cuts a line short, as a real voice's."""

    async def run_tts(self, text, context_id):
        self.spoken.append(text.strip())
        for _ in range(5):
            await asyncio.sleep(0.02)
            yield TTSAudioRawFrame(b"\1" * 320, sample_rate=16000, num_channels=1, context_id=context_id)


class Line(FrameProcessor):
    """The caller's end of the line: counts the audio that reaches it."""

    def __init__(self):
        super().__init__()
        self.chunks = 0

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        if isinstance(frame, TTSAudioRawFrame):
            self.chunks += 1
        await self.push_frame(frame, direction)


async def goodbye_heard() -> int | None:
    """Ends a running call through the hang-up seam; the goodbye's audio chunks the caller got, or None if the
    pipeline never ended."""
    line = Line()

    class Transport(FakeTransport):
        def output(self):
            return line

    call = CallFlow(limited(), [], FakeApi())
    call.enter("intent")
    params = LLMUserAggregatorParams(user_turn_strategies=ExternalUserTurnStrategies())
    built = build_pipeline(
        call, Transport(), stt=IdentityFilter(), llm=FakeLLM("Okay."), tts=SlowTTS(), user_params=params
    )
    worker = PipelineWorker(built.pipeline, enable_rtvi=False, idle_timeout_secs=None)
    started = asyncio.Event()

    @worker.event_handler("on_pipeline_started")
    async def on_started(worker, frame):
        started.set()

    running = asyncio.create_task(WorkerRunner(handle_sigint=False).run(worker))
    await asyncio.wait_for(started.wait(), 10)
    await PipelineHangup(worker).end("Goodbye now.")
    done, _ = await asyncio.wait([running], timeout=5)
    if not done:  # stuck (as when the interruption overtook the goodbye): don't hang the suite
        await worker.cancel()
        await asyncio.wait([running], timeout=5)
        return None
    return line.chunks


async def test_the_goodbye_at_the_limit_is_not_cut_off_by_the_interruption_before_it():
    for _ in range(3):  # a race, if there were one, shows up within a few runs
        assert await goodbye_heard() == 5  # the pipeline ended, and all of the goodbye reached the caller


async def test_the_hang_up_seam_ends_the_pipeline_once():
    queued = []

    class Worker:
        async def queue_frame(self, frame, direction=None):
            queued.append(type(frame))

        async def queue_frames(self, frames):
            queued.extend(type(f) for f in frames)

    hangup = PipelineHangup(Worker())
    await hangup.end("Bye.")
    await hangup.end("Bye again.")
    assert queued == [InterruptionFrame, TTSSpeakFrame, EndFrame]


# --- no limit ---


async def test_without_a_limit_nothing_is_timed():
    call, clock, hangup = CallFlow(SPEC, [], FakeApi()), Clock(), Hangup()
    await enforce_call_limit(call, hangup, nothing, sleep=clock.sleep)
    assert clock.waits == [] and hangup.ends == [] and hangup.cancels == 0 and call.events == []
    assert "time limit" not in build_system_prompt(SPEC, [], SPEC.node("intent"), {}, "te-IN")
