"""Text out of uploaded files. Local parsers for files with a text layer; scanned PDFs and images go
to an OCR function (Claude vision in production, a fake in tests)."""

import csv
import io
from collections.abc import Callable
from dataclasses import dataclass

import openpyxl
from docx import Document
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from knowledge.config import ReadError

PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
IMAGES = {"image/png", "image/jpeg"}

# Below this many characters per page a PDF is treated as scanned and read with OCR.
# shortcut: one decision for the whole PDF; PDFs that mix text and scanned pages lose the scanned ones.
SCANNED_CHARS_PER_PAGE = 25
MAX_SPREADSHEET_ROWS = 5000


@dataclass
class Page:
    number: int | None  # None for formats without pages
    text: str


@dataclass
class Extracted:
    pages: list[Page]
    page_count: int | None
    ocr: bool

    @property
    def text(self) -> str:
        return "\n\n".join(p.text for p in self.pages if p.text.strip())


OCR = Callable[[str, bytes], list[Page]]


def extract(media_type: str, data: bytes, ocr: OCR) -> Extracted:
    if media_type == PDF:
        return _pdf(data, ocr)
    if media_type in IMAGES:
        return Extracted(ocr(media_type, data), None, ocr=True)
    if media_type == DOCX:
        return Extracted([Page(None, _docx(data))], None, ocr=False)
    if media_type == XLSX:
        return Extracted([Page(None, _xlsx(data))], None, ocr=False)
    if media_type in ("text/plain", "text/csv"):
        text = data.decode("utf-8-sig")
        if media_type == "text/csv":
            text = "\n".join(" | ".join(row) for row in csv.reader(io.StringIO(text)) if any(row))
        return Extracted([Page(None, text)], None, ocr=False)
    raise ReadError("This type of file can't be read.")


def _pdf(data: bytes, ocr: OCR) -> Extracted:
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise ReadError("This PDF is password-protected. Upload a copy without a password.")
        pages = [Page(i + 1, page.extract_text() or "") for i, page in enumerate(reader.pages)]
    except PdfReadError as error:
        raise ReadError("This PDF is damaged and couldn't be read.") from error
    count = len(pages)
    if count and sum(len(p.text.strip()) for p in pages) / count < SCANNED_CHARS_PER_PAGE:
        return Extracted(ocr(PDF, data), count, ocr=True)
    return Extracted(pages, count, ocr=False)


def _docx(data: bytes) -> str:
    doc = Document(io.BytesIO(data))
    parts = [p.text for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells]
            if any(cells):
                parts.append(" | ".join(cells))
    return "\n".join(parts)


def _xlsx(data: bytes) -> str:
    book = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    parts = []
    for sheet in book.worksheets:
        parts.append(f"Sheet: {sheet.title}")
        for i, row in enumerate(sheet.iter_rows(values_only=True)):
            if i >= MAX_SPREADSHEET_ROWS:
                parts.append(f"(more than {MAX_SPREADSHEET_ROWS} rows; the rest was not read)")
                break
            cells = ["" if v is None else str(v) for v in row]
            if any(c.strip() for c in cells):
                parts.append(" | ".join(cells).rstrip(" |"))
    return "\n".join(parts)
