"""Settings from the repo-root .env, shared with the dashboard and the voice service."""

import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[3]
load_dotenv(ROOT / ".env")

DATABASE_URL = os.getenv("DATABASE_URL") or "postgresql://app:app@localhost:5432/voice_agents"
DATA_DIR = Path(os.getenv("DATA_DIR") or ROOT / "data")  # the dashboard writes uploads here
# The application AI (OCR and facts): Claude when ANTHROPIC_API_KEY is set; until then Sarvam (the founder's
# choice for now, 2026-11-11). BUILDER_MODEL overrides the provider's default model.
CLAUDE = bool(os.getenv("ANTHROPIC_API_KEY"))
MODEL = os.getenv("BUILDER_MODEL") or ("claude-haiku-5-5" if CLAUDE else "glm5.3")
SARVAM_VISION_MODEL = "gemma4"  # the Sarvam model that reads images
# Search vectors are made locally by Ollama: free, and documents stay on this machine.
OLLAMA_URL = os.getenv("OLLAMA_URL") or "http://localhost:11434"
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL") or "nomic-embed-text"
EMBEDDING_DIMENSIONS = 768  # knowledge_chunks.embedding is vector(768)


class ReadError(Exception):
    """A reason a document couldn't be read, worded for the user (shown on the document)."""
