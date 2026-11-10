import pytest


@pytest.fixture(autouse=True)
def _file_based_agent(monkeypatch):
    """Tests run the file-based agent, whatever AGENT_ID the developer's .env sets (bot.py loads it)."""
    monkeypatch.delenv("AGENT_ID", raising=False)
