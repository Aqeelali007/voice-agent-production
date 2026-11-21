"""Splitting text into passages for search: paragraphs packed up to a size, never across pages."""

import re
from dataclasses import dataclass

from knowledge.extract import Page

SIZE = 1000  # characters per passage, roughly 200-300 tokens


@dataclass
class Chunk:
    position: int
    page: int | None
    text: str


def chunk(pages: list[Page], size: int = SIZE) -> list[Chunk]:
    chunks: list[Chunk] = []
    for page in pages:
        current = ""
        for piece in _pieces(page.text, size):
            if current and len(current) + 2 + len(piece) > size:
                chunks.append(Chunk(len(chunks), page.number, current))
                current = piece
            else:
                current = f"{current}\n\n{piece}" if current else piece
        if current:
            chunks.append(Chunk(len(chunks), page.number, current))
    return chunks


def _pieces(text: str, size: int):
    """Paragraphs, with any paragraph longer than `size` cut at the last space before the limit."""
    for paragraph in re.split(r"\n\s*\n", text):
        paragraph = paragraph.strip()
        while len(paragraph) > size:
            cut = paragraph.rfind(" ", 0, size)
            cut = cut if cut > size // 2 else size
            yield paragraph[:cut].strip()
            paragraph = paragraph[cut:].strip()
        if paragraph:
            yield paragraph
