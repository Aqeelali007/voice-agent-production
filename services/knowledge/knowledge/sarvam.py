"""Sarvam's OpenAI-style API: the application AI until a Claude key is added (founder's call, 2026-11-11)."""

import os

import openai
import pydantic

from knowledge.config import ReadError


def client() -> openai.OpenAI:
    key = os.getenv("SARVAM_API_KEY")
    if not key:
        raise ReadError("The AI isn't set up: add SARVAM_API_KEY (or ANTHROPIC_API_KEY) to the repo's .env.")
    return openai.OpenAI(
        api_key=key,
        base_url="https://api.sarvam.ai/v2",
        default_headers={"api-subscription-key": key},
        timeout=300,
    )


def read_error(error: Exception, what: str) -> ReadError:
    """A Sarvam failure in words for the document's page."""
    if isinstance(error, openai.APIStatusError) and error.status_code in (401, 403):
        return ReadError("The Sarvam API key was rejected. Check SARVAM_API_KEY.")
    if isinstance(error, openai.APIStatusError) and error.status_code == 402:
        return ReadError("The Sarvam credits have run out. Add credits, then upload the document again.")
    if isinstance(error, openai.APIConnectionError):
        return ReadError("Couldn't reach the AI service. It will be retried.")
    if isinstance(error, (openai.LengthFinishReasonError, pydantic.ValidationError)):
        return ReadError(f"{what}: the AI's answer was unusable. It will be retried.")
    return ReadError(f"{what}. It will be retried.")
