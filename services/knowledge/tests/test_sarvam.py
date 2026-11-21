"""Facts and OCR on Sarvam, with a fake client: no network."""

import socket
from types import SimpleNamespace

import openai
import pytest

from knowledge import facts, ocr, sarvam
from knowledge.config import ReadError
from knowledge.extract import PDF, Page

PRICE_LIST = [Page(1, "19 kg commercial cylinder: Rs 1850 including delivery.\nSunday: closed.")]


def fake_client(monkeypatch, reply):
    calls = []

    def call(**request):
        calls.append(request)
        return reply(request)

    completions = SimpleNamespace(parse=call, create=call)
    monkeypatch.setattr(
        sarvam, "client", lambda: SimpleNamespace(chat=SimpleNamespace(completions=completions))
    )
    monkeypatch.setattr(facts, "CLAUDE", False)
    monkeypatch.setattr(ocr, "CLAUDE", False)
    return calls


def test_facts_on_sarvam_keep_only_quotes_found_in_the_document(monkeypatch):
    found = facts.FoundFacts(
        facts=[
            facts.Fact(
                kind="price",
                subject="19 kg cylinder",
                value="Rs 1850",
                quote="Rs 1850 including delivery",
                page=1,
            ),
            facts.Fact(
                kind="hours", subject="Monday", value="closed", quote="Monday: closed", page=1
            ),  # invented
        ]
    )
    calls = fake_client(
        monkeypatch,
        lambda _: SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(parsed=found))]),
    )

    kept = facts.find_facts(PRICE_LIST, "prices.txt")

    assert [f.subject for f in kept] == ["19 kg cylinder"]
    assert calls[0]["response_format"] is facts.FoundFacts
    assert calls[0]["messages"][0] == {"role": "system", "content": facts.PROMPT}
    assert '<document name="prices.txt">' in calls[0]["messages"][1]["content"]


def test_sarvam_running_out_of_credits_is_said_plainly(monkeypatch):
    def out_of_credits(_):
        response = SimpleNamespace(status_code=402, request=None, headers={})
        raise openai.APIStatusError("insufficient quota", response=response, body=None)

    fake_client(monkeypatch, out_of_credits)

    with pytest.raises(ReadError, match="credits have run out"):
        facts.find_facts(PRICE_LIST, "prices.txt")


def test_photos_go_to_sarvams_vision_model_and_scanned_pdfs_are_refused_clearly(monkeypatch):
    calls = fake_client(
        monkeypatch,
        lambda _: SimpleNamespace(
            choices=[
                SimpleNamespace(finish_reason="stop", message=SimpleNamespace(content="Menu\nTea Rs 20"))
            ]
        ),
    )

    assert ocr.transcribe("image/png", b"\x89PNG...") == [Page(None, "Menu\nTea Rs 20")]
    assert calls[0]["model"] == "gemma4"
    assert calls[0]["messages"][1]["content"][0]["image_url"]["url"].startswith("data:image/png;base64,")

    with pytest.raises(ReadError, match="Upload its pages as images"):
        ocr.transcribe(PDF, b"%PDF-1.4 scanned")
    assert len(calls) == 1  # the PDF never reached the API


def test_tests_cannot_reach_real_apis():
    with pytest.raises(RuntimeError, match="never call real APIs"):
        socket.create_connection(("8.8.8.8", 443), timeout=1)
