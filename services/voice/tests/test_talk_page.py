import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.fakes import FIXTURE
from voice.talk_page import add_talk_page


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("AGENT_CONFIG", str(FIXTURE))
    app = FastAPI()
    add_talk_page(app)
    return TestClient(app)


def test_page_and_script_are_served(client):
    page = client.get("/client/")
    assert page.status_code == 200 and 'id="voice"' in page.text and 'id="speed"' in page.text
    script = client.get("/client/talk.js")
    assert script.status_code == 200 and script.headers["content-type"].startswith("text/javascript")


def test_voices_api_gives_default_voice_and_each_voice_speed_range(client):
    data = client.get("/api/voices").json()
    assert data["default"] == {"voice": {"provider": "sarvam", "voice_id": "priya"}, "speed": 1.0}
    assert data["voices"][0]["group"] == "Sarvam Bulbul v4-flash · Telugu"
    assert all(v["speed_range"] == [0.5, 2.0] for v in data["voices"])
