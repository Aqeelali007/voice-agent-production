"""Claims document jobs and reads each document inside its organization's row-level-security scope.

document_jobs has no RLS (ids only), so any worker can find work; everything about the document
itself is read and written after `set_config('app.org_id', ...)`, like the dashboard does."""

import logging
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass

import psycopg

from knowledge import chunk, embed, extract, facts, ocr
from knowledge.config import DATA_DIR, ReadError

log = logging.getLogger("knowledge")
MAX_ATTEMPTS = 3


@dataclass
class Job:
    id: str
    document_id: str
    organization_id: str
    attempts: int


@dataclass
class Steps:
    """The calls to outside services; tests replace them with fakes."""

    ocr: extract.OCR = ocr.transcribe
    embed: Callable[[list[str]], list[list[float]]] = embed.embed
    find_facts: Callable[[list[extract.Page], str], list[facts.Fact]] = facts.find_facts


def claim(conn: psycopg.Connection) -> Job | None:
    row = conn.execute(
        """
        update document_jobs set status = 'running', locked_at = now(), attempts = attempts + 1
        where id = (
          select id from document_jobs
          where status = 'queued' or (status = 'running' and locked_at < now() - interval '15 minutes')
          order by created_at for update skip locked limit 1)
        returning id, document_id, organization_id, attempts"""
    ).fetchone()
    return Job(*(str(v) if i < 3 else v for i, v in enumerate(row))) if row else None


@contextmanager
def in_org(conn: psycopg.Connection, organization_id: str):
    with conn.transaction():
        conn.execute("select set_config('app.org_id', %s, true)", (organization_id,))
        yield


def process(conn: psycopg.Connection, job: Job, steps: Steps | None = None) -> None:
    steps = steps or Steps()
    try:
        with in_org(conn, job.organization_id):
            row = conn.execute(
                "update documents set status = 'processing', error = null where id = %s "
                "returning storage_key, media_type, file_name",
                (job.document_id,),
            ).fetchone()
        if row is None:  # deleted meanwhile
            conn.execute("update document_jobs set status = 'done' where id = %s", (job.id,))
            return
        storage_key, media_type, file_name = row

        data = (DATA_DIR / storage_key).read_bytes()
        read = extract.extract(media_type, data, steps.ocr)
        if not read.text.strip():
            raise ReadError("No text was found in this document.")
        with in_org(
            conn, job.organization_id
        ):  # the text is saved first, so it shows even if later steps fail
            conn.execute(
                "update documents set text = %s, page_count = %s, ocr = %s where id = %s",
                (read.text, read.page_count, read.ocr, job.document_id),
            )

        passages = chunk.chunk(read.pages)
        vectors = steps.embed([p.text for p in passages])
        found = steps.find_facts(read.pages, file_name)

        with in_org(conn, job.organization_id):
            conn.execute("delete from knowledge_chunks where document_id = %s", (job.document_id,))
            conn.execute("delete from knowledge_facts where document_id = %s", (job.document_id,))
            with conn.cursor() as cur:
                cur.executemany(
                    "insert into knowledge_chunks"
                    " (organization_id, document_id, position, page, text, embedding)"
                    " values (%s, %s, %s, %s, %s, %s::vector)",
                    [
                        (job.organization_id, job.document_id, p.position, p.page, p.text, _vector(v))
                        for p, v in zip(passages, vectors, strict=True)
                    ],
                )
                cur.executemany(
                    "insert into knowledge_facts"
                    " (organization_id, document_id, kind, subject, value, quote, page)"
                    " values (%s, %s, %s, %s, %s, %s, %s)",
                    [
                        (job.organization_id, job.document_id, f.kind, f.subject, f.value, f.quote, f.page)
                        for f in found
                    ],
                )
            conn.execute(
                "update documents set status = 'ready', error = null, processed_at = now() where id = %s",
                (job.document_id,),
            )
        conn.execute("update document_jobs set status = 'done' where id = %s", (job.id,))
        log.info("read %s: %d passages, %d facts", file_name, len(passages), len(found))
    except ReadError as error:
        _fail(conn, job, str(error))
    except Exception:
        log.exception("document %s failed", job.document_id)
        _fail(conn, job, "Something went wrong reading this document. It will be retried.")


def _fail(conn: psycopg.Connection, job: Job, message: str) -> None:
    final = job.attempts >= MAX_ATTEMPTS
    with in_org(conn, job.organization_id):
        conn.execute(
            "update documents set status = %s, error = %s where id = %s",
            ("failed" if final else "queued", message, job.document_id),
        )
    conn.execute(
        "update document_jobs set status = %s, locked_at = null where id = %s",
        ("failed" if final else "queued", job.id),
    )
    log.warning("document %s: %s%s", job.document_id, message, "" if final else " (will retry)")


def _vector(values: list[float]) -> str:
    return "[" + ",".join(f"{v:.7g}" for v in values) + "]"
