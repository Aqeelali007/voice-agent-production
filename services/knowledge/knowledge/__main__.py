"""Run the knowledge worker: `uv run python -m knowledge` (keeps polling for uploaded documents)."""

import logging
import time

import psycopg

from knowledge.config import DATABASE_URL
from knowledge.worker import claim, process

IDLE_SECONDS = 2


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("knowledge").info("waiting for documents")
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        while True:
            job = claim(conn)
            if job is None:
                time.sleep(IDLE_SECONDS)
                continue
            process(conn, job)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
