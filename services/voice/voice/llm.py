"""The agent's LLM: Sarvam's gemma4, with a guard for function calls that arrive as text.

Gemma has its own function-call syntax, `<|tool_call>call:set_language{language:<|"|>Hindi<|"|>}<tool_call|>`.
Sarvam's API usually turns it into a proper tool call, but sometimes passes it on as reply text (seen
2026-11-15: the caller heard the call instead of the language changing). This service keeps that text out of
what's spoken and shown, and runs the call it names the way Pipecat runs any other.
"""

import inspect
import json
import re
import uuid

from loguru import logger
from pipecat.frames.frames import FunctionCallFromLLM
from pipecat.services.sarvam.llm import SarvamLLMService

from voice.metrics import LLMProviderOutputFrame

START, END = "<|tool_call>", "<tool_call|>"
CALL = re.compile(r"^\s*_?call:\s*([A-Za-z0-9_]+)\s*(\{.*\})\s*$", re.DOTALL)
BARE_KEY = re.compile(r"([{,]\s*)([A-Za-z_]\w*)\s*:")


def parse_call(text: str) -> tuple[str, dict] | None:
    """`call:name{key:<|"|>value<|"|>}` (or with plain quotes) as (name, arguments); None if it isn't one."""
    match = CALL.match(text)
    if not match:
        return None
    body = BARE_KEY.sub(r'\1"\2":', match[2].replace('<|"|>', '"'))
    try:
        arguments = json.loads(body)
    except json.JSONDecodeError:
        return None
    return (match[1], arguments) if isinstance(arguments, dict) else None


class GemmaLLMService(SarvamLLMService):
    """SarvamLLMService that runs function calls Gemma wrote as text instead of speaking them."""

    _held = ""  # streamed text that is, or may be the start of, a call written as text
    _calls: list[tuple[str, dict]] = []

    async def get_chat_completions(self, context):
        chunks = await super().get_chat_completions(context)

        async def mark_first_provider_output():
            marked = False
            try:
                async for chunk in chunks:
                    if not marked:
                        choices = getattr(chunk, "choices", None) or []
                        delta = getattr(choices[0], "delta", None) if choices else None
                        if delta and (
                            getattr(delta, "content", None)
                            or getattr(delta, "tool_calls", None)
                        ):
                            marked = True
                            await self.push_frame(LLMProviderOutputFrame())
                    yield chunk
            finally:
                close = getattr(chunks, "aclose", None) or getattr(chunks, "close", None)
                if close:
                    result = close()
                    if inspect.isawaitable(result):
                        await result

        return mark_first_provider_output()

    async def _process_context(self, context):
        self._held, self._calls = "", []
        await super()._process_context(context)
        if self._held.startswith(START):
            logger.warning(f"{self}: dropped an unfinished text function call")
        elif self._held:
            await super()._push_llm_text(self._held)  # held back only in case it began a call
        self._held = ""
        if self._calls:
            registered = [call for call in self._calls if call[0] in self._functions]
            if len(registered) != len(self._calls):
                logger.warning(
                    f"{self}: ignored {len(self._calls) - len(registered)} unregistered text function call(s)"
                )
            self._calls = registered
        if self._calls:
            await self.run_function_calls(
                [
                    FunctionCallFromLLM(
                        context=context,
                        tool_call_id=f"call_{uuid.uuid4().hex[:12]}",
                        function_name=name,
                        arguments=arguments,
                    )
                    for name, arguments in self._calls
                ]
            )

    async def _push_llm_text(self, text: str):
        self._held += text
        while True:
            start = self._held.find(START)
            if start < 0:
                # Keep back a tail that could still grow into START; push the rest.
                keep = next((n for n in range(len(START) - 1, 0, -1) if self._held.endswith(START[:n])), 0)
                if len(self._held) > keep:
                    await super()._push_llm_text(self._held[: len(self._held) - keep])
                    self._held = self._held[len(self._held) - keep :]
                return
            if start:
                await super()._push_llm_text(self._held[:start])
                self._held = self._held[start:]
            end = self._held.find(END)
            if end < 0:
                return  # the call isn't complete yet
            call = parse_call(self._held[len(START) : end])
            if call:
                self._calls.append(call)
            else:
                logger.warning(f"{self}: dropped unreadable text function call")
            self._held = self._held[end + len(END) :]
