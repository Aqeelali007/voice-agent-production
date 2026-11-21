"""Tests never reach real APIs (they spend the founder's credits): connections outside this machine fail."""

import socket

import pytest

LOCAL = ("127.0.0.1", "::1", "localhost")


@pytest.fixture(autouse=True)
def no_outside_network(monkeypatch):
    real_connect = socket.socket.connect

    def connect(self, address):
        host = address[0] if isinstance(address, tuple) else address
        if host not in LOCAL:
            raise RuntimeError(f"Tests never call real APIs ({host}): use a fake client.")
        return real_connect(self, address)

    monkeypatch.setattr(socket.socket, "connect", connect)
