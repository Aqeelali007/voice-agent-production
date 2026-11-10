"""The talk page at /client: pick a voice and speed, then Connect. Served by the Pipecat runner's own server.

GET /client/      the page (voice/web/index.html) and its script (voice/web/talk.js); the runner's "/"
                  redirects here
GET /api/voices   the voices, the agent's default voice, and each voice's speed range (from voice/tts.py)
Connect uses the runner's own routes: POST /start with {body: {voice, speed}}, then the session's offer;
the runner hands that body to bot() as runner_args.body.
"""

import mimetypes
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

from voice.config import load_config
from voice.tts import DEFAULT_SPEED, PROVIDERS
from voice.voices import voices_for

WEB = Path(__file__).with_name("web")
# Some Windows registries map .js to text/plain, and browsers refuse to run a module served as that.
mimetypes.add_type("text/javascript", ".js")


def add_talk_page(app: FastAPI) -> None:
    """Call before the runner's main(): the first /client mount wins, so this replaces Pipecat's console."""

    @app.get("/api/voices")
    async def voices():
        config = load_config()
        return {
            "agent": config.name,
            "language": config.language,
            "default": {"voice": config.voice.model_dump(), "speed": DEFAULT_SPEED},
            "voices": [
                {**asdict(v), "speed_range": PROVIDERS[v.provider].speed_range}
                for v in voices_for(config.language)
            ],
        }

    app.mount("/client", StaticFiles(directory=WEB, html=True))
