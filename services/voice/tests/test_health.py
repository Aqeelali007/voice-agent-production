"""GET /health (voice/health.py): the dashboard's check that this runtime can take calls on a version.
The dashboard's session endpoint is simulated; test_runtime_api tests RuntimeApi against a stand-in."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.fakes import SPEC, with_handoff
from tests.test_runtime_api import SECRET, token
from voice import health
from voice.runtime_api import SessionError

KEYS = ("SARVAM_API_KEY", "SONEX_API_KEY", "ELEVENLABS_API_KEY", "SONIOX_API_KEY", "CARTESIA_API_KEY")
CARTESIA = SPEC.model_copy(update={"voice": SPEC.voice.model_copy(update={"provider": "cartesia"})})


@pytest.fixture
def check(monkeypatch):
    """Asks /health about a version whose spec (or session error) the stand-in dashboard returns."""
    monkeypatch.setenv("RUNTIME_SECRET", SECRET)
    for key in KEYS:
        monkeypatch.delenv(key, raising=False)  # voice.bot loads the real .env if another test imported it
    app = FastAPI()
    health.add_health_route(app)
    client = TestClient(app)

    def ask(answer, signed=None):
        async def session(self):
            if isinstance(answer, Exception):
                raise answer
            return answer, []

        monkeypatch.setattr(health.RuntimeApi, "session", session)
        return client.get("/health", headers={"authorization": f"Bearer {signed or token()}"})

    ask.client = client
    return ask


def test_without_a_token_it_only_says_the_runtime_is_up(check):
    assert check.client.get("/health").json() == {"ok": True}


def test_a_version_is_ready_once_the_keys_its_calls_need_are_set(check, monkeypatch):
    missing = check(SPEC)
    assert missing.status_code == 503
    assert "SARVAM_API_KEY" in missing.json()["detail"] and "speech-to-text" in missing.json()["detail"]

    monkeypatch.setenv("SARVAM_API_KEY", "x")
    monkeypatch.setenv("SONIOX_API_KEY", "x")
    assert check(SPEC).json() == {"ok": True}

    cartesia = check(CARTESIA)  # a Cartesia voice needs its own key
    assert cartesia.status_code == 503 and "CARTESIA_API_KEY" in cartesia.json()["detail"]
    assert "SARVAM" not in cartesia.json()["detail"]


def test_a_token_it_cant_verify_or_a_dashboard_it_cant_reach_fails_the_check(check):
    forged = check(SPEC, signed=token(secret="t" * 40))
    assert forged.status_code == 401 and "RUNTIME_SECRET" in forged.json()["detail"]

    unreachable = check(SessionError("The dashboard can't be reached. Is it running?"))
    assert unreachable.status_code == 503 and "can't be reached" in unreachable.json()["detail"]


def test_handoff_hours_in_a_time_zone_this_runtime_cant_read_fail_the_check(check, monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "x")
    monkeypatch.setenv("SONIOX_API_KEY", "x")
    hours = [{"days": ["mon"], "opens": "09:00", "closes": "18:00"}]
    unknown = check(with_handoff(hours=hours, timezone="Mars/Olympus"))
    assert unknown.status_code == 503 and "Mars/Olympus" in unknown.json()["detail"]
    assert check(with_handoff(hours=hours, timezone="Asia/Kolkata")).json() == {"ok": True}
    assert check(with_handoff(timezone="Mars/Olympus")).json() == {"ok": True}  # no hours: zone unused
    off = with_handoff(enabled=False, destination=None, hours=hours, timezone="Mars/Olympus")
    assert check(off).json() == {"ok": True}
