"""The agent's LLM: Sarvam's gemma4, with a guard for function calls that arrive as text.

Gemma has its own function-call syntax, `<|tool_call>call:set_language{language:<|"|>Hindi<|"|>}<tool_call|>`.
Sarvam's API usually turns it into a proper tool call, but sometimes passes it on as reply text (seen
2026-11-15: the caller heard the call instead of the language changing). This service keeps that text out of
what's spoken and shown, and runs the call it names the way Pipecat runs any other.
"""

import ast
import asyncio
import copy
import inspect
import json
import re
import uuid
from collections.abc import Callable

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


MAX_CALL = 400  # a text call whose closing bracket hasn't arrived by this length is released as text
PREFIXES = ("call:", "_call:", "```tool_code\n", "```python\n", "print(")
TRAILER = re.compile(r"^\s*(?:\)\s*)?(?:```)?")


def close_of(text: str) -> int:
    """Index just past the bracket closing text[0] ('(' or '{'); -1 if it hasn't arrived. Skips quotes."""
    depth, quote = 0, ""
    for i, char in enumerate(text):
        if quote:
            quote = "" if char == quote else quote
        elif char in "\"'":
            quote = char
        elif char in "({":
            depth += 1
        elif char in ")}":
            depth -= 1
            if depth == 0:
                return i + 1
    return -1


def parse_python_args(inner: str, required: list[str]) -> dict | None:
    """`key="v", key2=1` (a single positional maps to the one required property); None if unreadable."""
    try:
        node = ast.parse(f"f({inner})", mode="eval").body
        arguments = {k.arg: ast.literal_eval(k.value) for k in node.keywords}
        if None in arguments:  # **spread
            return None
        if node.args and len(node.args) == 1 and len(required) == 1:
            arguments[required[0]] = ast.literal_eval(node.args[0])
        return arguments
    except (SyntaxError, ValueError):
        return None


class GemmaLLMService(SarvamLLMService):
    """SarvamLLMService that runs function calls Gemma wrote as text instead of speaking them."""

    _held = ""  # streamed text that is, or may be the start of, a call written as text
    _calls: list[tuple[str, dict]] = []
    _required: dict[str, list[str]] = {}  # required argument names per tool, from the context's schemas
    _said = False  # this reply put words to the caller
    _ran = 0  # function calls this reply ran
    # Set by the call: takes why the reply failed, records it, returns the line to say (never silence).
    on_failure: Callable[[str], str | None] | None = None

    @property
    def spoke(self) -> bool:
        """The reply under way has put words to the caller."""
        return self._said

    async def get_chat_completions(self, context):
        chunks = await super().get_chat_completions(context)

        async def mark_first_provider_output():
            marked = False
            try:
                async for chunk in chunks:
                    choices = getattr(chunk, "choices", None) or []
                    delta = getattr(choices[0], "delta", None) if choices else None
                    if (
                        not marked
                        and delta
                        and (getattr(delta, "content", None) or getattr(delta, "tool_calls", None))
                    ):
                        marked = True
                        await self.push_frame(LLMProviderOutputFrame())
                    calls = getattr(delta, "tool_calls", None) or []
                    if len(calls) > 1:
                        # With tool_choice "required", Sarvam sends a call's name and the first bit of its
                        # arguments in one delta; Pipecat reads only the first, so the call arrived as invalid
                        # JSON and never ran (2026-12-02). One call per chunk, in order.
                        for call in calls:
                            part = copy.deepcopy(chunk)
                            part.choices[0].delta.tool_calls = [call]
                            yield part
                    else:
                        yield chunk
            finally:
                close = getattr(chunks, "aclose", None) or getattr(chunks, "close", None)
                if close:
                    result = close()
                    if inspect.isawaitable(result):
                        await result

        return mark_first_provider_output()

    async def _process_context(self, context):
        self._held, self._calls, self._said, self._ran = "", [], False, 0
        tools = getattr(getattr(context, "tools", None), "standard_tools", None) or []
        self._required = {t.name: list(t.required) for t in tools}
        failure = None
        try:
            await super()._process_context(context)
        except asyncio.CancelledError:
            raise
        except Exception as error:  # Pipecat would only log it: the caller would hear nothing
            status = getattr(error, "status_code", None)
            failure = f"The model failed ({type(error).__name__}{f' {status}' if status else ''})."
            logger.error(f"{self}: {failure}")
        if self._held.startswith(START):
            logger.warning(f"{self}: dropped an unfinished text function call")
        elif self._held:
            await self._drain_text(final=True)
            if self._held:
                await self._say(self._held)  # held back only in case it began a call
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
        if not failure and not (self._said or self._ran):
            failure = "The model gave no reply."
        if failure and self.on_failure and (line := self.on_failure(failure)):
            await self._say(line)

    async def run_function_calls(self, function_calls):
        self._ran += len(function_calls)
        await super().run_function_calls(function_calls)

    async def _say(self, text: str):
        self._said = self._said or bool(text.strip())
        await super()._push_llm_text(text)

    async def _push_llm_text(self, text: str):
        self._held += text
        while True:
            start = self._held.find(START)
            if start < 0:
                await self._drain_text()
                return
            if start:
                await self._say(self._held[:start])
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

    async def _drain_text(self, final: bool = False):
        """Say what's safe, queue calls written as text naming a registered function, hold a possible one."""
        names = "|".join(re.escape(name) for name in sorted(self._functions, key=len, reverse=True) if name)
        found = re.compile(
            r"(?<!\w)((?:_?call:\s*|print\(\s*|```(?:tool_code|python)?\s*)*)(" + names + r")(?!\w)"
        )
        while self._held:
            match = found.search(self._held) if names else None
            if not match:
                words = [START, *(p + n for p in ("", *PREFIXES) for n in self._functions)]
                keep = (
                    0
                    if final
                    else max(
                        (
                            n
                            for w in words
                            for n in range(1, len(w))
                            if self._held.endswith(w[:n]) and not re.search(r"\w$", self._held[:-n] or " ")
                        ),
                        default=0,
                    )
                )
                if len(self._held) > keep:
                    await self._say(self._held[: len(self._held) - keep])
                    self._held = self._held[len(self._held) - keep :]
                return
            if match.start():
                await self._say(self._held[: match.start()])
                self._held = self._held[match.start() :]
                match = found.match(self._held)
            name, rest = match[2], self._held[match.end() :]
            body = rest.lstrip()
            if body[:1] in ("(", "{"):
                end = close_of(body)
                if end < 0:
                    if len(self._held) <= MAX_CALL and not final:
                        return  # the arguments are still arriving
                    logger.warning(f"{self}: released an unfinished text call to {name} as speech")
                    await self._say(self._held)
                    self._held = ""
                    return
                form, args = body[0], body[1 : end - 1]
                arguments = (
                    (parse_call(f"call:{name}{{{args}}}") or (0, None))[1]
                    if form == "{"
                    else parse_python_args(args, self._required.get(name, []))
                )
                consumed = len(self._held) - len(body) + end
                if "print(" in match[1] or "```" in match[1]:
                    if not final and not self._held[consumed:].strip(" \n`)"):
                        return  # the closing `)` / fence may still arrive
                    consumed += TRAILER.match(self._held[consumed:]).end()
                self._take(name, arguments, f"{match[1].strip() or 'plain'} {form}")
                self._held = self._held[consumed:]
            elif body.strip(" .\n`") == "":  # the name stands alone
                if not final:
                    return  # more may follow
                self._take(name, {} if not self._required.get(name) else None, "bare name")
                self._held = ""
            else:  # an ordinary mention of the name
                await self._say(self._held[: match.end()])
                self._held = self._held[match.end() :]

    def _take(self, name: str, arguments: dict | None, form: str):
        if arguments is None:
            logger.warning(f"{self}: dropped unreadable text call to {name} ({form})")
        else:
            logger.debug(f"{self}: caught a text call to {name} ({form})")
            self._calls.append((name, arguments))
