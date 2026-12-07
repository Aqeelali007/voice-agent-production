"""The dashboard's runtime API, for one call: its spec and business facts, knowledge search, and tool runs.

Every request carries the call's session token, which the dashboard signed with RUNTIME_SECRET (see
apps/web/src/server/runtime/session.ts). The token is checked here when the call connects, and again by
the dashboard on every request, where it scopes everything to the call's own workspace and agent version.
Tool credentials never come here: the dashboard runs tools.
"""

import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
import uuid
from datetime import datetime
from typing import Any

import aiohttp
from loguru import logger

from voice.spec import AgentSpec, parse_spec

TIMEOUT = aiohttp.ClientTimeout(total=15)
HANGUP_TIMEOUT_SECS = 5  # a safeguard: the call is already ending
# A call's start (POST) and end (PATCH) reports: each attempt's time limit, then the wait before each retry.
# At most 10 and 18 seconds in all; the dashboard relies on an end report coming, if at all, within 2 minutes
# of its session's end (apps/web/src/server/telephony/call-minutes.ts).
REPORTS = {"POST": (3, (0.25, 0.75)), "PATCH": (5, (1, 2)), "PUT": (3, ())}  # PUT: progress, not retried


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


def described(error: BaseException) -> str:
    """An error for the log: its type and an HTTP status if it has one, never its repr (aiohttp's response
    errors carry the request, headers and all, so the call's bearer token)."""
    status = getattr(error, "status", None)
    return type(error).__name__ + (f" {status}" if isinstance(status, int) else "")


CONNECT_TIMEOUT_SECS = 5


async def voicelink_connect(body: dict[str, str], base_url: str | None = None) -> str | None:
    """VoiceLink's short ticket (and the start's numbers) for the dashboard's session token, or None for a
    refusal, an unreachable dashboard or a slow one. No bearer: the ticket is the credential; never logged."""
    base = (base_url or os.getenv("DASHBOARD_URL") or "http://localhost:3000").rstrip("/")
    try:
        async with (
            asyncio.timeout(CONNECT_TIMEOUT_SECS),
            aiohttp.ClientSession(timeout=TIMEOUT) as http,
            http.post(base + "/api/runtime/telephony/voicelink/connect", json=body) as response,
        ):
            if response.status != 200:
                logger.warning(f"voicelink connect: the dashboard answered {response.status}")
                return None
            answer = await response.json(content_type=None)
    except Exception as error:  # unreachable, slow, not JSON
        logger.warning(f"voicelink connect: {described(error)}")
        return None
    token = answer.get("token") if isinstance(answer, dict) else None
    return token if isinstance(token, str) and token else None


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
            try:
                return response.status, await response.json(content_type=None)
            except ValueError:  # a proxy's error page: its status still says to try again
                if response.status < 500 and response.status != 429:
                    raise
                return response.status, None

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

    async def run_tool(
        self,
        tool_id: str,
        tool_input: dict[str, Any],
        attempt_key: str | None = None,
        confirmation: str | None = None,
    ) -> dict[str, Any]:
        """{ok, status, result, error} from the tool's integration."""
        try:
            status, body = await self._request(
                "POST",
                f"/api/runtime/tools/{tool_id}/execute",
                {
                    "input": tool_input,
                    "attempt_key": attempt_key or str(uuid.uuid4()),
                    # the caller agreed to the proposal this id names (set by voice/flow.py, not the model)
                    **({"caller_confirmed": True, "proposal_id": confirmation} if confirmation else {}),
                },
            )
        except (aiohttp.ClientError, TimeoutError, ValueError):
            return {"ok": False, "retryable": False, "error": "The tool couldn't be reached."}
        if not isinstance(body, dict):
            return {"ok": False, "retryable": False, "error": "The tool couldn't be reached."}
        if status != 200:
            if not 400 <= status < 500:
                return {"ok": False, "retryable": False, "error": "The tool couldn't be reached."}
            return {"ok": False, "error": (body or {}).get("error", {}).get("message", f"Error {status}.")}
        return body

    async def report_call(
        self, method: str, record: dict[str, Any], stop: asyncio.Event | None = None
    ) -> dict[str, Any] | None:
        """Call history: POST when the call starts, PATCH with what happened when it ends. The dashboard's
        answer, or None: a record that can't be saved is logged, never a reason to break the call. Network
        errors, timeouts, 429 and 5xx are retried (REPORTS; the dashboard saves a repeated report once), until
        `stop` is set: the attempt in flight still finishes, so it can't overtake a later report."""
        limit, waits = REPORTS[method]
        for wait in (*waits, None):
            try:
                async with asyncio.timeout(limit):
                    status, body = await self._request(method, "/api/runtime/call", record)
            except (aiohttp.ClientError, TimeoutError) as error:
                again, why = True, described(error)
            except Exception as error:  # a value JSON can't hold, an unreadable answer: the call goes on
                again, why = False, described(error)
            else:
                if status == 200:
                    return body if isinstance(body, dict) else None
                again = status == 429 or status >= 500
                why = f"{status} {(body or {}).get('error', {}).get('message', '')}"
            if not again or wait is None:
                break
            if not stop:
                await asyncio.sleep(wait)
                continue
            await asyncio.wait([waiting := asyncio.ensure_future(stop.wait())], timeout=wait)
            waiting.cancel()
            if stop.is_set():
                break
        logger.warning(f"call record not saved: {why}")
        return None

    async def start_call(
        self, mode: str, channel: str | None = None, stop: asyncio.Event | None = None
    ) -> float | None:
        """Reports the call's start (`channel` "phone" for a Vobiz call), retried until `stop` is set. When
        the call started, in epoch seconds: the first connection's on a reconnect, so its time limit isn't
        started afresh (voice/ending.py); None if the dashboard didn't say."""
        record = {"mode": mode, **({"channel": channel} if channel else {})}
        body = await self.report_call("POST", record, stop)
        try:
            return datetime.fromisoformat(body["started_at"]).timestamp()  # type: ignore[index]
        except (TypeError, KeyError, ValueError):
            return None

    # Phone calls' human transfer (voice/vobiz.py): the dashboard dials the person with the workspace's
    # Vobiz account and says how it's going: {state: "dialing" | "answered" | "failed", reason?}.

    async def start_transfer(self, destination: str, reason: str) -> dict[str, Any] | None:
        """The transfer's first state, or {"state": "failed", reason} if the dashboard refused it; None if
        it couldn't be reached."""
        return await self._transfer("POST", {"destination": destination, "reason": reason})

    async def transfer_state(self) -> dict[str, Any] | None:
        """The transfer's state now; None if the dashboard couldn't be reached or answered oddly."""
        return await self._transfer("GET")

    async def hangup(self) -> None:
        """Contract C4: asks the dashboard to hang the phone call up on Vobiz, after this runtime sent its
        "stop". Best effort: a short wait, and a failure is only logged (never the token or its details)."""
        try:
            async with asyncio.timeout(HANGUP_TIMEOUT_SECS):
                status, _ = await self._request("POST", "/api/runtime/telephony/hangup")
        except Exception as error:  # unreachable, slow, not JSON: Vobiz still ends the call with the stream
            logger.warning(f"hangup not sent: {type(error).__name__}")
            return
        if status != 200:
            logger.warning(f"hangup: the dashboard answered {status}")

    async def _transfer(self, method: str, body: dict | None = None) -> dict[str, Any] | None:
        try:
            status, answer = await self._request(method, "/api/runtime/telephony/transfer", body)
        except Exception as error:  # unreachable, or not JSON
            logger.warning(f"transfer {method}: {described(error)}")
            return None
        if status in (200, 202) and isinstance(answer, dict) and isinstance(answer.get("state"), str):
            return answer
        reason = (answer or {}).get("error", {}).get("message") if isinstance(answer, dict) else None
        logger.warning(f"transfer {method}: {status} {reason or ''}")
        if 400 <= status < 500:  # refused: polling again won't change it
            return {"state": "failed", "reason": reason or "The transfer was refused."}
        return None
