import pytest

from knowledge.chunk import chunk
from knowledge.config import ReadError
from knowledge.extract import DOCX, PDF, XLSX, Page, extract
from knowledge.facts import Fact, grounded
from knowledge.ocr import split_pages
from tests import files


def no_ocr(media_type: str, data: bytes) -> list[Page]:
    raise AssertionError("OCR should not be needed")


def fake_ocr(media_type: str, data: bytes) -> list[Page]:
    return [Page(1, f"OCR text of a {media_type}")]


class TestExtract:
    def test_a_text_pdf_is_read_page_by_page_without_ocr(self):
        pages = [
            "19 kg commercial cylinder: Rs 1850 including delivery",
            "Delivery in two days within Hyderabad",
        ]
        read = extract(PDF, files.pdf(pages), no_ocr)
        assert (read.page_count, read.ocr) == (2, False)
        assert [p.number for p in read.pages] == [1, 2]
        assert "19 kg commercial cylinder: Rs 1850" in read.pages[0].text
        assert "Delivery in two days" in read.text

    def test_a_pdf_without_text_is_scanned_and_goes_to_ocr(self):
        read = extract(PDF, files.blank_pdf(3), fake_ocr)
        assert (read.page_count, read.ocr) == (3, True)
        assert read.text == "OCR text of a application/pdf"

    def test_images_go_to_ocr(self):
        read = extract("image/png", b"\x89PNG...", fake_ocr)
        assert read.ocr and read.text == "OCR text of a image/png"

    def test_a_password_protected_pdf_is_refused_with_a_reason(self):
        with pytest.raises(ReadError, match="password"):
            extract(PDF, files.encrypted_pdf(), no_ocr)

    def test_a_damaged_pdf_is_refused_with_a_reason(self):
        with pytest.raises(ReadError, match="damaged"):
            extract(PDF, b"%PDF-1.4\nnonsense", no_ocr)

    def test_docx_paragraphs_and_tables(self):
        data = files.docx(["మా ధరలు", "Open all week"], [["Size", "Price"], ["19 kg", "1850"]])
        assert extract(DOCX, data, no_ocr).text == "మా ధరలు\nOpen all week\nSize | Price\n19 kg | 1850"

    def test_xlsx_rows_with_the_sheet_name(self):
        data = files.xlsx([["Size", "Price"], ["19 kg", 1850], [None, None], ["5 kg", 650]])
        assert extract(XLSX, data, no_ocr).text == "Sheet: Prices\nSize | Price\n19 kg | 1850\n5 kg | 650"

    def test_csv_and_text(self):
        assert extract("text/csv", b"size,price\n19,1850\n", no_ocr).text == "size | price\n19 | 1850"
        assert extract("text/plain", "﻿నమస్కారం".encode(), no_ocr).text == "నమస్కారం"


class TestChunk:
    def test_paragraphs_are_packed_up_to_the_size_and_never_cross_pages(self):
        pages = [Page(1, "a" * 400 + "\n\n" + "b" * 400 + "\n\n" + "c" * 400), Page(2, "d" * 10)]
        chunks = chunk(pages, size=1000)
        assert [(c.position, c.page, len(c.text)) for c in chunks] == [(0, 1, 802), (1, 1, 400), (2, 2, 10)]

    def test_a_long_paragraph_is_cut_at_a_space(self):
        words = " ".join(["cylinder"] * 300)  # ~2,700 characters
        chunks = chunk([Page(None, words)], size=1000)
        assert all(len(c.text) <= 1000 for c in chunks)
        assert " ".join(c.text for c in chunks) == words


class TestFacts:
    def fact(self, quote: str, value: str = "Rs 1850") -> Fact:
        return Fact(kind="price", subject="19 kg cylinder", value=value, quote=quote, page=1)

    def test_only_facts_quoted_from_the_document_are_kept(self):
        text = "Price list\n19 kg  cylinder:   Rs 1850 incl. delivery\nClosed on Sundays"
        kept = grounded(
            [
                self.fact("19 kg cylinder: rs 1850 incl. delivery"),  # same words, other spacing and case
                self.fact("A 19 kg cylinder costs 1850 rupees"),  # paraphrase: not in the document
                self.fact("19 kg cylinder: Rs 1850 incl. delivery"),  # duplicate fact
            ],
            text,
        )
        assert [f.quote for f in kept] == ["19 kg cylinder: rs 1850 incl. delivery"]

    def test_ocr_page_markers_split_the_transcription(self):
        pages = split_pages("--- page 1 ---\nధరలు\n--- page 2 ---\nTimings")
        assert [(p.number, p.text) for p in pages] == [(1, "ధరలు"), (2, "Timings")]
        assert [(p.number, p.text) for p in split_pages("just text")] == [(None, "just text")]
