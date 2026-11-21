"""The dashboard's runtime API, for one call: its spec and business facts, knowledge search, and tool runs.

Every request carries the call's session token, which the dashboard signed with RUNTIME_SECRET (see
apps/web/src/server/runtime/session.ts). The token is checked here when the call connects, and again by
the dashboard on every request, where it scopes everything to the call's own workspace and agent version.
Tool credentials never come here: the dashboard runs tools.
"""

import base64
import hashlib
import hmac
import json
import os
import time
from datetime import datetime
from typing import Any

import aiohttp
from loguru import logger

from voice.spec import AgentSpec, parse_spec

TIMEOUT = aiohttp.ClientTimeout(total=15)


class SessionError(Exception):
    """Why a call can't start, in words for the talk page."""


def _secret() -> str | None:
    value = os.getenv("RUNTIME_SECRET")
    return value if value and len(value) >= 32 else None


def read_session_token(token: str | None) -> dict[str, Any] | None:
    """The session, if the token is the dashboard's, unchanged and not expired."""
    secret = _secret()
    parts = (token or "").split(".")
    if not secret or len(parts) != 2:
        return None
    payload, signature = parts
    expected = base64.urlsafe_b64encode(hmac.new(secret.encode(), payload.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(expected.rstrip(b"=").decode(), signature):
        return None
    try:
        session = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except ValueError:
        return None
    if (
        not isinstance(session, dict)
        or not isinstance(session.get("exp"), int | float)
        or session["exp"] < time.time()
    ):
        return None
    return session


class RuntimeApi:
    def __init__(self, token: str, base_url: str | None = None):
        self._token = token
        self._base = (base_url or os.getenv("DASHBOARD_URL") or "http://localhost:3000").rstrip("/")

    async def _request(self, method: str, path: str, body: dict | None = None) -> tuple[int, Any]:
        headers = {"authorization": f"Bearer {self._token}"}
        async with (
            aiohttp.ClientSession(timeout=TIMEOUT) as http,
            http.request(method, self._base + path, json=body, headers=headers) as response,
        ):
            return response.status, await response.json(content_type=None)

    async def session(self) -> tuple[AgentSpec, list[dict[str, str]]]:
        """The spec this call runs and the business facts from the agent's documents."""
        try:
            status, body = await self._request("GET", "/api/runtime/session")
        except (aiohttp.ClientError, TimeoutError) as error:
            raise SessionError("The dashboard can't be reached. Is it running?") from error
        if status != 200:
            raise SessionError(
                (body or {}).get("error", {}).get("message", f"The dashboard answered {status}.")
            )
        return parse_spec(body["spec"]), body["facts"]

    async def search(self, query: str) -> dict[str, Any]:
        """Passages for the question, or {"error": …}: the call goes on either way."""
        try:
            status, body = await self._request("POST", "/api/runtime/knowledge/search", {"query": query})
        except (aiohttp.ClientError, TimeoutError):
            return {"error": "Knowledge search isn't available right now."}
        return (
            body
            if status == 200
            else {"error": (body or {}).get("error", {}).get("message", "Search failed.")}
        )

    async def run_tool(self, tool_id: str, tool_input: dict[str, Any]) -> dict[str, Any]:
        """{ok, status, result, error} from the tool's integration."""
        try:
            status, body = await self._request(
                "POST", f"/api/runtime/tools/{tool_id}/execute", {"input": tool_input}
            )
        except (aiohttp.ClientError, TimeoutError):
            return {"ok": False, "error": "The tool couldn't be reached."}
        if status != 200:
            return {"ok": False, "error": (body or {}).get("error", {}).get("message", f"Error {status}.")}
        return body

    async def report_call(self, method: str, record: dict[str, Any]) -> dict[str, Any] | None:
        """Call history: POST when the call starts, PATCH with what happened when it ends. The dashboard's
        answer, or None: a record that can't be saved is logged, never a reason to break the call."""
        try:
            status, body = await self._request(method, "/api/runtime/call", record)
        except Exception as error:  # unreachable dashboard, a value JSON can't hold: the call goes on
            logger.warning(f"call record not saved: {error!r}")
            return None
        if status != 200:
            reason = (body or {}).get("error", {}).get("message", "")
            logger.warning(f"call record not saved: {status} {reason}")
            return None
        return body if isinstance(body, dict) else None

    async def start_call(self, mode: str) -> float | None:
        """Reports the call's start. When the call started, in epoch seconds: the first connection's on a
        reconnect, so its time limit isn't started afresh (voice/ending.py); None if the dashboard didn't
        say."""
        body = await self.report_call("POST", {"mode": mode})
        try:
            return datetime.fromisoformat(body["started_at"]).timestamp()  # type: ignore[index]
        except (TypeError, KeyError, ValueError):
            return None
