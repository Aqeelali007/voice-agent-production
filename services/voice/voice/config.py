"""Agent config: the contract with the dashboard. Mirrors packages/agent-config/index.ts (zod);
tests/test_config.py runs both against the same fixtures."""

import os
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, StringConstraints

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class _Strict(BaseModel):
    # Same as zod's strictObject with no coercion: unknown fields and wrong types are rejected.
    model_config = ConfigDict(extra="forbid", strict=True)


class VoiceRef(_Strict):
    provider: Literal["sarvam", "cartesia"]
    voice_id: Text


class FlowStep(_Strict):
    name: Text
    instruction: Text


class AgentConfig(_Strict):
    config_version: Literal[1]
    name: Text
    language: Literal["te-IN", "hi-IN", "en-IN"]
    agent_type: Literal["lead_calling", "appointment_booking", "customer_support"]
    voice: VoiceRef
    greeting: Text
    system_prompt: Text  # the agent's own instructions
    guardrails: list[Text]
    knowledge: str  # extracted document text; empty when no PDF is uploaded
    flow: list[FlowStep]
    outcome_schema: dict[str, Any]  # JSON Schema the post-call outcome must match


DEFAULT_CONFIG = Path(__file__).parents[1] / "agents" / "demo.json"
DEFAULT_DASHBOARD = "http://localhost:3000"


def load_config() -> AgentConfig:
    """The agent to run, read per call so dashboard edits apply on the next call.

    AGENT_ID set: that agent from the dashboard (GET DASHBOARD_URL/api/agents/<id>/config).
    Otherwise the JSON file in AGENT_CONFIG (default agents/demo.json).
    """
    agent_id = os.getenv("AGENT_ID")
    if not agent_id:
        return AgentConfig.model_validate_json(
            Path(os.getenv("AGENT_CONFIG") or DEFAULT_CONFIG).read_text("utf-8")
        )
    dashboard = os.getenv("DASHBOARD_URL") or DEFAULT_DASHBOARD
    url = f"{dashboard}/api/agents/{urllib.parse.quote(agent_id, safe='')}/config"
    try:
        # shortcut: a blocking read inside async callers; fine for one localhost request per call.
        with urllib.request.urlopen(url, timeout=5) as response:
            return AgentConfig.model_validate_json(response.read())
    except OSError as error:  # dashboard not running, or no agent with that id (404)
        raise RuntimeError(f"couldn't load agent {agent_id} from {url}: {error}") from error
