"""What the runner serves at /client (its "/" redirects there): a note that calls start from the dashboard's
Test page, which connects to this runtime's /start with a session token (voice/bot.py). Mounted in place of
Pipecat's prebuilt console, which can't start calls here.
"""

from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles

WEB = Path(__file__).with_name("web")


def add_talk_page(app: FastAPI) -> None:
    """Call before the runner's main(): the first /client mount wins."""
    app.mount("/client", StaticFiles(directory=WEB, html=True))
