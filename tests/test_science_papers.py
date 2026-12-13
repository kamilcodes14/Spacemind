import pytest
from pypdf import PdfWriter

from src.science.papers import PaperExtractionError, extract_pdf_pages


def make_pdf():
    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    buffer = __import__("io").BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def test_pdf_page_extraction_preserves_page_numbers_and_empty_pages():
    result = extract_pdf_pages(make_pdf())
    assert result["page_count"] == 1
    assert result["pages"][0]["page_number"] == 1
    assert result["pages"][0]["extraction_status"] == "no_text"
    assert result["empty_page_numbers"] == [1]
    assert len(result["sha256"]) == 64


@pytest.mark.parametrize("content", [b"", b"not a pdf", b"%PDF-1.4 broken"])
def test_invalid_pdfs_are_rejected(content):
    with pytest.raises(PaperExtractionError):
        extract_pdf_pages(content)
