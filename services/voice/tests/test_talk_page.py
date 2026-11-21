from fastapi import FastAPI
from fastapi.testclient import TestClient

from voice.talk_page import add_talk_page


def test_the_runtime_page_points_to_the_dashboard():
    app = FastAPI()
    add_talk_page(app)
    page = TestClient(app).get("/client/")
    assert page.status_code == 200 and "Test" in page.text and "dashboard" in page.text
