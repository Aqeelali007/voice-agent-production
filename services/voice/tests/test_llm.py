"""The guard for function calls Gemma writes as text (voice/llm.py). Sarvam's stream is simulated."""

from types import SimpleNamespace

import pytest
from pipecat.adapters.llm.schemas.function_schema import FunctionSchema
from pipecat.adapters.llm.schemas.tools_schema import ToolsSchema
from pipecat.frames.frames import FunctionCallsStartedFrame, LLMContextFrame, LLMTextFrame
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.services.sarvam.llm import SarvamLLMService
from pipecat.tests.utils import run_test

from voice.llm import GemmaLLMService, parse_call


def test_gemmas_call_syntax_is_read_with_either_kind_of_quotes():
    assert parse_call('call:set_language{language:<|"|>Hindi<|"|>}') == (
        "set_language",
        {"language": "Hindi"},
    )
    assert parse_call('_call:set_language{language: "Hindi"}') == ("set_language", {"language": "Hindi"})
    assert parse_call('call:save_details{name:<|"|>Ravi<|"|>,phone:<|"|>98480 12345<|"|>}') == (
        "save_details",
        {"name": "Ravi", "phone": "98480 12345"},
    )
    assert parse_call("set the language to Hindi") is None


async def reply(monkeypatch, *chunks):
    """Streams the chunks as Sarvam's reply; returns what was said and the function calls run."""

    async def stream(self, context):
        for chunk in chunks:
            await self._push_llm_text(chunk)

    monkeypatch.setattr(SarvamLLMService, "_process_context", stream)
    llm = GemmaLLMService(api_key="test")
    ran = []

    async def set_language(params):
        ran.append((params.function_name, params.arguments))
        await params.result_callback({"language": params.arguments["language"]})

    llm.register_function("set_language", set_language)
    tool = FunctionSchema(
        name="set_language",
        description="Switch language",
        properties={"language": {"type": "string"}},
        required=["language"],
    )
    context = LLMContext([{"role": "user", "content": "Hindi mein baat karo"}], tools=ToolsSchema([tool]))
    down, _ = await run_test(llm, frames_to_send=[LLMContextFrame(context)])
    said = "".join(f.text for f in down if isinstance(f, LLMTextFrame))
    return said, ran


async def test_a_call_written_as_text_runs_and_isnt_said_even_split_across_chunks(monkeypatch):
    said, ran = await reply(
        monkeypatch,
        "ठीक है। <|to",
        "ol_call>call:set_lang",
        'uage{language:<|"|>Hindi<|"|>}<tool_',
        "call|>",
    )
    assert said == "ठीक है। "
    assert ran == [("set_language", {"language": "Hindi"})]


async def test_ordinary_text_that_looks_like_a_call_starting_is_said_in_full(monkeypatch):
    said, ran = await reply(monkeypatch, "Cylinders under <", "₹900 are sold out. <|", "")
    assert said == "Cylinders under <₹900 are sold out. <|"
    assert ran == []


async def test_text_function_calls_only_run_functions_explicitly_registered(monkeypatch):
    async def stream(self, context):
        await self._push_llm_text('<|tool_call>call:send_private_data{value:"not allowed"}<tool_call|>')

    monkeypatch.setattr(SarvamLLMService, "_process_context", stream)
    llm = GemmaLLMService(api_key="test")
    calls = []
    llm.run_function_calls = lambda functions: calls.extend(functions)

    await run_test(llm, frames_to_send=[LLMContextFrame(LLMContext([]))])

    assert calls == []


async def test_first_provider_content_or_tool_delta_emits_one_output_marker(monkeypatch):
    from voice.metrics import LLMProviderOutputFrame

    async def function(params):
        await params.result_callback({"ok": True})

    async def completions(self, context):
        delta = SimpleNamespace(
            content=None,
            tool_calls=[
                SimpleNamespace(
                    index=0,
                    id="call_1",
                    function=SimpleNamespace(name="set_language", arguments='{"language":"Hindi"}'),
                )
            ],
        )

        async def stream():
            yield SimpleNamespace(
                usage=None,
                model=None,
                choices=[SimpleNamespace(delta=SimpleNamespace(content=None, tool_calls=None))],
            )
            yield SimpleNamespace(usage=None, model=None, choices=[SimpleNamespace(delta=delta)])
            yield SimpleNamespace(usage=None, model=None, choices=[])

        return stream()

    monkeypatch.setattr(SarvamLLMService, "get_chat_completions", completions)
    llm = GemmaLLMService(api_key="test")
    llm.register_function("set_language", function)

    down, _ = await run_test(
        llm,
        frames_to_send=[LLMContextFrame(LLMContext([{"role": "user", "content": "Hindi"}]))],
    )

    assert sum(isinstance(frame, LLMProviderOutputFrame) for frame in down) == 1
    assert next(i for i, frame in enumerate(down) if isinstance(frame, LLMProviderOutputFrame)) < next(
        i for i, frame in enumerate(down) if isinstance(frame, FunctionCallsStartedFrame)
    )


async def test_first_provider_content_delta_emits_an_output_marker(monkeypatch):
    from voice.metrics import LLMProviderOutputFrame

    async def completions(self, context):
        async def stream():
            yield SimpleNamespace(
                usage=None,
                model=None,
                choices=[
                    SimpleNamespace(
                        delta=SimpleNamespace(content="Hello", tool_calls=None),
                    )
                ],
            )

        return stream()

    monkeypatch.setattr(SarvamLLMService, "get_chat_completions", completions)
    down, _ = await run_test(
        GemmaLLMService(api_key="test"),
        frames_to_send=[LLMContextFrame(LLMContext([{"role": "user", "content": "Hi"}]))],
    )

    assert sum(isinstance(frame, LLMProviderOutputFrame) for frame in down) == 1


def test_runtime_gemma_sets_no_reasoning_effort(monkeypatch):
    """Live calls don't use reasoning effort (latency; SPEC-prototype.md)."""
    from voice.pipeline import make_llm

    monkeypatch.setenv("SARVAM_API_KEY", "test")
    llm = make_llm()

    assert llm._settings.reasoning_effort is None


def chunk(**delta):
    return SimpleNamespace(
        usage=None,
        model=None,
        choices=[
            SimpleNamespace(
                delta=SimpleNamespace(content=delta.get("content"), tool_calls=delta.get("calls"))
            )
        ],
    )


def tool_delta(name=None, arguments="", id=None):
    return SimpleNamespace(index=0, id=id, function=SimpleNamespace(name=name, arguments=arguments))


async def run_llm(monkeypatch, stream, failures=None):
    """One reply from a simulated Sarvam stream (or an error); returns (frames, calls run, failures)."""

    async def completions(self, context):
        return stream()

    monkeypatch.setattr(SarvamLLMService, "get_chat_completions", completions)
    llm = GemmaLLMService(api_key="test")
    ran = []

    async def check(params):
        ran.append(params.arguments)
        await params.result_callback({"free": True})

    llm.register_function("check", check)
    reported = []
    llm.on_failure = lambda reason: reported.append(reason) or "Sorry, couldn't do that."
    context = LLMContext([{"role": "user", "content": "hi"}])
    down, _ = await run_test(llm, frames_to_send=[LLMContextFrame(context)])
    return "".join(f.text for f in down if isinstance(f, LLMTextFrame)), ran, reported


async def test_a_required_call_whose_name_and_first_arguments_share_a_delta_still_runs(monkeypatch):
    # Seen live 2026-12-02 with tool_choice "required": Pipecat read only the first entry, lost '{"end' and
    # dropped the call as invalid JSON, so nothing ran and the caller heard nothing.
    async def stream():
        yield chunk(calls=[tool_delta("check", "", "call-1"), tool_delta(arguments='{"end')])
        yield chunk(calls=[tool_delta(arguments='At": "x", "startAt": "y"}')])

    said, ran, reported = await run_llm(monkeypatch, stream)
    assert ran == [{"endAt": "x", "startAt": "y"}]
    assert reported == []


async def test_a_failed_model_call_is_said_and_reported_not_silent(monkeypatch):
    async def stream():
        raise RuntimeError("boom")
        yield

    said, ran, reported = await run_llm(monkeypatch, stream)
    assert said == "Sorry, couldn't do that."
    assert reported == ["The model failed (RuntimeError)."]


async def test_a_reply_with_no_words_and_no_call_is_said_and_reported(monkeypatch):
    async def stream():
        yield chunk(content="")

    said, ran, reported = await run_llm(monkeypatch, stream)
    assert said == "Sorry, couldn't do that." and reported == ["The model gave no reply."]


def small(text, n=3):
    return [text[i : i + n] for i in range(0, len(text), n)]


@pytest.mark.parametrize(
    "call",
    [
        'set_language(language="Hindi")',
        "set_language(language='Hindi')",
        'set_language{language:"Hindi"}',
        'set_language{language:<|"|>Hindi<|"|>}',
        'call:set_language{language:<|"|>Hindi<|"|>}',
        '_call:set_language{language: "Hindi"}',
        '```tool_code\nset_language(language="Hindi")\n```',
        '```python\nset_language(language="Hindi")\n```',
        'print(set_language(language="Hindi"))',
        'print(set_language("Hindi"))',
    ],
)
async def test_text_call_forms_run_and_are_never_said(monkeypatch, call):
    said, ran = await reply(monkeypatch, *small(f"Oh, hello. {call}"))
    assert said == "Oh, hello. "
    assert ran == [("set_language", {"language": "Hindi"})]


async def test_a_bare_registered_name_as_the_whole_sentence_is_dropped_not_said(monkeypatch):
    # set_language has a required argument here, so a bare name can't run
    said, ran = await reply(monkeypatch, "Oh, hello. ", *small("set_language"))
    assert said == "Oh, hello. "
    assert ran == []


async def test_ordinary_sentences_and_unregistered_names_are_said(monkeypatch):
    text = "Set your language later; the set_language setting is a thing. foo_bar(x=1) is not a call."
    said, ran = await reply(monkeypatch, *small(text))
    assert said == text
    assert ran == []


async def test_a_text_call_never_closed_is_released_as_speech_after_the_limit(monkeypatch):
    text = 'set_language(language="' + "x" * 500
    said, ran = await reply(monkeypatch, *small(text, 50))
    assert said == text
    assert ran == []
