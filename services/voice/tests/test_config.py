import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest
from pydantic import ValidationError

from voice.config import AgentConfig, load_config

FIXTURES = Path(__file__).parents[3] / "packages" / "agent-config" / "fixtures"


def fixtures(kind):
    return [
        pytest.param(json.loads(p.read_text("utf-8")), id=p.stem)
        for p in sorted((FIXTURES / kind).glob("*.json"))
    ]


@pytest.mark.parametrize("config", fixtures("valid"))
def test_accepts_valid_fixture(config):
    AgentConfig.model_validate(config)


@pytest.mark.parametrize("config", fixtures("invalid"))
def test_rejects_invalid_fixture(config):
    with pytest.raises(ValidationError):
        AgentConfig.model_validate(config)


def test_fixtures_exist():
    assert fixtures("valid") and fixtures("invalid")


def test_load_config_fetches_a_dashboard_agent_by_id(monkeypatch):
    body = (FIXTURES / "valid" / "restaurant-booking-telugu.json").read_bytes()

    class Dashboard(BaseHTTPRequestHandler):
        def do_GET(self):
            found = self.path == "/api/agents/agent%201/config"
            self.send_response(200 if found else 404)
            self.end_headers()
            self.wfile.write(body if found else b'{"error": "No agent"}')

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Dashboard)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("DASHBOARD_URL", f"http://127.0.0.1:{server.server_port}")
    try:
        monkeypatch.setenv("AGENT_ID", "agent 1")  # quoted in the URL
        assert load_config() == AgentConfig.model_validate_json(body)
        monkeypatch.setenv("AGENT_ID", "missing")
        with pytest.raises(RuntimeError, match="couldn't load agent missing"):
            load_config()
    finally:
        server.shutdown()
