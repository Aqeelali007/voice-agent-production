import asyncio
from types import SimpleNamespace

from pipecat.audio.vad.vad_analyzer import VADState
from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    FunctionCallResultFrame,
    FunctionCallsStartedFrame,
    InputAudioRawFrame,
    InterimTranscriptionFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    UserStoppedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.observers.base_observer import FramePushed
from pipecat.processors.frame_processor import FrameDirection

from voice.metrics import LatencyObserver, TurnTimes

MS = 1_000_000  # the pipeline clock counts nanoseconds
SPEECH, SILENCE = b"\x01\x00" * 320, b"\x00\x00" * 320


class FakeVAD:
    """Hears speech in any non-silent audio."""

    def set_sample_rate(self, sample_rate):
        pass

    async def analyze_audio(self, audio):
        return VADState.SPEAKING if any(audio) else VADState.QUIET

    async def cleanup(self):
        pass


def mic(chunk):
    return InputAudioRawFrame(audio=chunk, sample_rate=16000, num_channels=1)


def tts_audio():
    return TTSAudioRawFrame(audio=SILENCE, sample_rate=16000, num_channels=1)


def transcript(text):
    return TranscriptionFrame(text=text, user_id="caller", timestamp="")


async def push(observer, frame, at_ms):
    await observer.on_push_frame(
        FramePushed(
            source=None,
            destination=None,
            frame=frame,
            direction=FrameDirection.DOWNSTREAM,
            timestamp=at_ms * MS,
        )
    )


async def speak(observer, from_ms, to_ms):
    """The caller talks from from_ms until to_ms (the last speech heard), then falls silent."""
    for at in range(from_ms, to_ms + 1, 20):
        await push(observer, mic(SPEECH), at)
    await push(observer, mic(SILENCE), to_ms + 20)


def test_figures_are_ms_after_the_caller_stopped():
    times = TurnTimes(speech_end=1_000 * MS, stt_final=2_150 * MS, llm_first_token=2_600 * MS)
    times.tts_first_byte, times.audio_out = 2_900 * MS, 3_050 * MS
    figures = times.figures()
    assert {key: figures[key] for key in ("stt_final", "llm_first_token", "tts_first_byte", "audio_out")} == {
        "stt_final": 1_150,
        "llm_first_token": 1_600,
        "tts_first_byte": 1_900,
        "audio_out": 2_050,
    }


async def test_hears_each_frame_once_from_its_producer():
    # Otherwise the STT passing audio along would feed every chunk to the VAD twice.
    assert LatencyObserver(vad=FakeVAD()).observe_every_push is False


async def test_times_a_turn_and_reports_it_when_the_reply_starts_playing():
    observer, sent = LatencyObserver(vad=FakeVAD()), []
    observer.add_event_handler("on_turn_latency", lambda _, figures: sent.append(figures))

    await push(observer, tts_audio(), 10)  # the greeting plays before the caller says anything:
    await push(observer, BotStartedSpeakingFrame(), 30)  # not a turn
    await speak(observer, 100, 900)
    await push(observer, transcript("నలుగురం"), 2_050)
    await push(observer, LLMTextFrame("సరే"), 2_500)
    await push(observer, LLMTextFrame(" అండి"), 2_550)
    await push(observer, tts_audio(), 2_800)
    await push(observer, tts_audio(), 2_820)
    await push(observer, BotStartedSpeakingFrame(), 2_950)
    await asyncio.sleep(0)  # event handlers run as tasks

    figures = {
        "stt_final": 1_150,
        "llm_first_token": 1_600,
        "tts_first_byte": 1_900,
        "audio_out": 2_050,
        "turn_type": "plain",
        "trace": {
            "vad_stop": None,
            "stt_partial": None,
            "stt_final": 1_150,
            "turn_complete": None,
            "user_turn_end": None,
            "llm_requests": [],
            "functions": [],
            "tts_first_byte": 1_900,
            "audio_out": 2_050,
        },
    }
    assert observer.turns == sent == [figures]


async def test_a_new_transcript_restarts_the_turn_from_the_latest_speech():
    observer = LatencyObserver(vad=FakeVAD())
    await speak(observer, 100, 500)
    await push(observer, transcript("టేబుల్"), 1_600)
    await push(observer, LLMTextFrame("ఎంత"), 1_900)  # the caller goes on before the reply plays
    await speak(observer, 2_000, 2_400)
    await push(observer, transcript("రేపు రాత్రి"), 3_500)
    await push(observer, LLMTextFrame("సరే"), 3_900)
    await push(observer, tts_audio(), 4_100)
    await push(observer, BotStartedSpeakingFrame(), 4_200)

    assert observer.turns == [
        {
            "stt_final": 1_100,
            "llm_first_token": 1_500,
            "tts_first_byte": 1_700,
            "audio_out": 1_800,
            "turn_type": "plain",
            "trace": {
                "vad_stop": None,
                "stt_partial": None,
                "stt_final": 1_100,
                "turn_complete": None,
                "user_turn_end": None,
                "llm_requests": [],
                "functions": [],
                "tts_first_byte": 1_700,
                "audio_out": 1_800,
            },
        }
    ]


async def test_a_transcript_the_vad_did_not_hear_is_not_timed():
    observer = LatencyObserver(vad=FakeVAD())
    await speak(observer, 100, 500)
    await push(observer, transcript("హలో"), 1_600)
    await push(observer, LLMTextFrame("చెప్పండి"), 1_900)
    await push(observer, tts_audio(), 2_100)
    await push(observer, BotStartedSpeakingFrame(), 2_200)
    await push(observer, transcript("ఆ"), 4_000)  # no speech heard since the last turn
    await push(observer, LLMTextFrame("సరే"), 4_300)
    await push(observer, tts_audio(), 4_500)
    await push(observer, BotStartedSpeakingFrame(), 4_600)

    assert len(observer.turns) == 1


async def test_trace_separates_provider_ttft_from_turn_and_tool_wait(monkeypatch):
    from voice import metrics, pipeline

    observer = LatencyObserver(vad=FakeVAD())
    await speak(observer, 100, 900)
    await push(observer, VADUserStoppedSpeakingFrame(stop_secs=0.25), 1_100)
    await push(
        observer,
        InterimTranscriptionFrame(text="where is", user_id="caller", timestamp=""),
        1_200,
    )
    await push(observer, pipeline.SmartTurnCompleteFrame(), 1_300)
    await push(observer, transcript("where is my cylinder?"), 2_050)
    await push(observer, UserStoppedSpeakingFrame(), 2_060)
    await push(observer, LLMFullResponseStartFrame(), 2_100)
    await push(observer, metrics.LLMProviderOutputFrame(), 2_150)
    await push(
        observer,
        FunctionCallsStartedFrame(
            function_calls=[SimpleNamespace(function_name="run_check_delivery_status", tool_call_id="call_1")]
        ),
        2_200,
    )
    await push(
        observer,
        FunctionCallResultFrame(
            function_name="run_check_delivery_status",
            tool_call_id="call_1",
            arguments={},
            result={},
        ),
        2_600,
    )
    await push(observer, LLMFullResponseStartFrame(), 2_700)
    await push(observer, metrics.LLMProviderOutputFrame(), 2_750)
    await push(observer, LLMTextFrame("It is"), 2_800)
    await push(observer, tts_audio(), 3_000)
    await push(observer, BotStartedSpeakingFrame(), 3_100)

    turn = observer.turns[0]
    assert turn["turn_type"] == "tool"
    assert turn["trace"] == {
        "vad_stop": 200,
        "stt_partial": 300,
        "stt_final": 1_150,
        "turn_complete": 400,
        "user_turn_end": 1_160,
        "llm_requests": [
            {
                "start": 1_200,
                "first_output": 1_250,
                "provider_ttft": 50,
                "first_token": None,
                "ttft": None,
            },
            {
                "start": 1_800,
                "first_output": 1_850,
                "provider_ttft": 50,
                "first_token": 1_900,
                "ttft": 100,
            },
        ],
        "functions": [
            {
                "name": "run_check_delivery_status",
                "start": 1_300,
                "end": 1_700,
                "duration": 400,
            }
        ],
        "tts_first_byte": 2_100,
        "audio_out": 2_200,
    }
