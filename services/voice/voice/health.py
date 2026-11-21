"""GET /health, from the dashboard: can this runtime take calls on an agent version right now?

The dashboard asks when it approves a version (apps/web/src/server/agents/approval.ts), with a short-lived
session token for that version. The token checks out only if both sides share RUNTIME_SECRET; fetching the
spec proves the runtime reaches the dashboard and can read it; the spec says which vendor keys its calls need.
Answers name missing keys, never their values. Without a token it only says the runtime is up.
"""

import os

from fastapi import FastAPI, Header, HTTPException

from voice.handoff import zone
from voice.runtime_api import RuntimeApi, SessionError, read_session_token
from voice.spec import AgentSpec


def missing_keys(spec: AgentSpec) -> list[str]:
    """The vendor keys a call on this spec needs that this runtime's .env doesn't have."""
    missing = []
    if not os.getenv("SARVAM_API_KEY"):
        missing.append("SARVAM_API_KEY (the LLM and Sarvam voices)")
    if not any(os.getenv(key) for key in ("SONEX_API_KEY", "ELEVENLABS_API_KEY", "SONIOX_API_KEY")):
        missing.append("SONEX_API_KEY, ELEVENLABS_API_KEY or SONIOX_API_KEY (speech-to-text)")
    if spec.voice.provider == "cartesia" and not os.getenv("CARTESIA_API_KEY"):
        missing.append("CARTESIA_API_KEY (the agent's voice)")
    return missing


def add_health_route(app: FastAPI) -> None:
    @app.get("/health")
    async def health(authorization: str | None = Header(default=None)) -> dict[str, bool]:
        if authorization is None:
            return {"ok": True}
        token = authorization.removeprefix("Bearer ")
        if not read_session_token(token):
            raise HTTPException(
                401,
                "The voice runtime didn't accept the dashboard's session token: RUNTIME_SECRET must be set, "
                "and the same, in both .env files.",
            )
        try:
            spec, _ = await RuntimeApi(token).session()
        except SessionError as error:
            raise HTTPException(503, f"The voice runtime can't fetch the agent: {error}") from error
        except ValueError as error:  # pydantic refused a spec the dashboard accepted
            raise HTTPException(503, f"The voice runtime can't read this version: {error}") from error
        if missing := missing_keys(spec):
            raise HTTPException(503, f"The voice runtime's .env has no {'; no '.join(missing)}.")
        handoff = spec.handoff
        if handoff and handoff.enabled and handoff.hours and zone(handoff.timezone) is None:
            raise HTTPException(
                503,
                f"The voice runtime can't read the time zone {handoff.timezone} of the handoff hours: "
                "install the tzdata package in the runtime, or choose Asia/Kolkata.",
            )
        return {"ok": True}
