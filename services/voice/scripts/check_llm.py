"""One-off P1 integration check: can our key call gemma4 on Sarvam with streaming and tool calls?

Checks access and API shape only, not answer quality.
Run: uv run python scripts/check_llm.py
"""

import json
import os
import sys

from dotenv import load_dotenv
from openai import OpenAI

load_dotenv(override=True)
MODEL = os.getenv("SARVAM_LLM_MODEL", "gemma4")
# Same base URL and auth header Pipecat's SarvamLLMService uses for non-v1 models.
client = OpenAI(
    api_key=os.environ["SARVAM_API_KEY"],
    base_url="https://api.sarvam.ai/v2",
    default_headers={"api-subscription-key": os.environ["SARVAM_API_KEY"]},
)

TOOL = {
    "type": "function",
    "function": {
        "name": "check_table",
        "description": "Check if a table is free",
        "parameters": {
            "type": "object",
            "properties": {"time": {"type": "string"}, "people": {"type": "integer"}},
            "required": ["time", "people"],
        },
    },
}


def stream_check() -> bool:
    chunks = 0
    for chunk in client.chat.completions.create(
        model=MODEL, stream=True, messages=[{"role": "user", "content": "Say hello in one short sentence."}]
    ):
        if chunk.choices and chunk.choices[0].delta.content:
            chunks += 1
    print(f"streaming: {chunks} content chunks")
    return chunks > 0


def tool_check() -> bool:
    resp = client.chat.completions.create(
        model=MODEL,
        tools=[TOOL],
        messages=[{"role": "user", "content": "Is a table free at 8pm for 4 people? Use the tool."}],
    )
    calls = resp.choices[0].message.tool_calls or []
    print(f"tool calls: {[(c.function.name, json.loads(c.function.arguments)) for c in calls]}")
    return any(c.function.name == "check_table" for c in calls)


if __name__ == "__main__":
    ok = True
    for name, check in (("stream", stream_check), ("tools", tool_check)):
        try:
            passed = check()
        except Exception as e:  # report the API's own error (e.g. model not whitelisted)
            print(f"{name}: ERROR {type(e).__name__}: {e}")
            passed = False
        print(f"{name}: {'PASS' if passed else 'FAIL'}")
        ok &= passed
    sys.exit(0 if ok else 1)
