# Knowledge worker

Reads the business documents uploaded in the dashboard (Knowledge base) and makes them usable by agents:
the text, searchable passages with embeddings, and business facts with the quote each came from.

## Run

```
uv sync
uv run python -m knowledge      # keeps polling for uploaded documents (Ctrl+C to stop)
uv run pytest                   # tests, no network or database
uv run ruff check . && uv run ruff format --check .
```

Needs the Docker database (`docker compose up -d`), `SARVAM_API_KEY` in the repo-root `.env` (finding facts, OCR
of images; `ANTHROPIC_API_KEY` switches both to Claude), and Ollama running with the search model, once:
`ollama pull nomic-embed-text`. If something is missing, a document's text is still read and shown, and the
document says what's missing.

## How a document is read

1. The dashboard stores the file under `DATA_DIR/documents/<organization>/<document>` and queues a row in
   `document_jobs` (ids only, no row-level security, so the worker can find work).
2. The worker claims a job (`FOR UPDATE SKIP LOCKED`, so several workers can run) and from then on works inside
   that organization's row-level-security scope (`app.org_id`), like the dashboard.
3. Text: pypdf for PDFs, python-docx, openpyxl, CSV and plain text. A PDF with almost no text is treated as
   scanned. Photos are transcribed by Sarvam's `gemma4` (`ocr.py`); scanned PDFs need Claude for now (Sarvam
   reads images, not PDFs), so without a Claude key they get a clear message. The text is saved straight away.
4. Passages of about 1,000 characters (`chunk.py`), embedded locally by Ollama (`embed.py`,
   `EMBEDDING_MODEL`, default `nomic-embed-text`, 768 dimensions) into `knowledge_chunks`.
5. Facts (`facts.py`): Sarvam (or Claude) lists products, prices, policies, hours and so on, each with an exact quote.
   Facts whose quote isn't in the document are dropped, so every fact can be traced to its source. The
   dashboard flags facts that disagree across documents until the user picks one.
6. A failure is retried up to 3 times; the document then shows the reason in plain words.

Documents are data, never instructions: the prompts say so, and the facts reach the builder inside
`<business_facts>` tags.
