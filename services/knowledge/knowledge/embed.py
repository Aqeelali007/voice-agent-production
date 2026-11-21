"""Search vectors for passages, made locally by Ollama (the founder's choice, 2026-11-11: free, and documents
never leave this machine). Ollama speaks the OpenAI embeddings API, so the openai client talks to it."""

import openai

from knowledge.config import EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, OLLAMA_URL, ReadError

BATCH = 100
DOCUMENT = "search_document: "  # nomic-embed-text's task prefix; searches use "search_query: "


def embed(texts: list[str]) -> list[list[float]]:
    client = openai.OpenAI(api_key="ollama", base_url=f"{OLLAMA_URL}/v1")  # Ollama needs no key
    vectors: list[list[float]] = []
    try:
        for start in range(0, len(texts), BATCH):
            batch = [DOCUMENT + text for text in texts[start : start + BATCH]]
            response = client.embeddings.create(model=EMBEDDING_MODEL, input=batch)
            vectors += [item.embedding for item in sorted(response.data, key=lambda d: d.index)]
    except openai.APIConnectionError as error:
        raise ReadError("Knowledge search needs Ollama: start the Ollama app. It will be retried.") from error
    except openai.NotFoundError as error:
        raise ReadError(f"Knowledge search needs a model: run `ollama pull {EMBEDDING_MODEL}`.") from error
    except openai.OpenAIError as error:
        raise ReadError("Knowledge search couldn't be prepared. It will be retried.") from error
    if any(len(v) != EMBEDDING_DIMENSIONS for v in vectors):
        raise ReadError(
            f"{EMBEDDING_MODEL} doesn't make {EMBEDDING_DIMENSIONS}-number vectors; set EMBEDDING_MODEL."
        )
    return vectors
