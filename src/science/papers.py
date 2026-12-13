"""Page-aware PDF text extraction for scientific-paper provenance.

This module extracts evidence locations; it does not claim semantic section
understanding or validate scientific claims.
"""
from __future__ import annotations

import hashlib
import io
from dataclasses import asdict, dataclass
from typing import Any

from pypdf import PdfReader


MAX_PDF_BYTES = 30 * 1024 * 1024
MAX_PDF_PAGES = 500


class PaperExtractionError(ValueError):
    """Raised when a PDF is invalid or exceeds extraction safety limits."""


@dataclass(frozen=True)
class ExtractedPage:
    page_number: int
    text: str
    character_count: int
    extraction_status: str


def extract_pdf_pages(content: bytes) -> dict[str, Any]:
    """Extract each PDF page separately and preserve page-level provenance."""
    if not isinstance(content, bytes) or not content:
        raise PaperExtractionError("The PDF is empty.")
    if len(content) > MAX_PDF_BYTES:
        raise PaperExtractionError("PDF exceeds the 30 MiB processing limit.")
    if not content.startswith(b"%PDF-"):
        raise PaperExtractionError("The uploaded file is not a PDF.")
    checksum = hashlib.sha256(content).hexdigest()
    try:
        reader = PdfReader(io.BytesIO(content), strict=True)
        if reader.is_encrypted:
            raise PaperExtractionError("Encrypted PDFs are not supported.")
        page_count = len(reader.pages)
        if page_count < 1:
            raise PaperExtractionError("The PDF contains no pages.")
        if page_count > MAX_PDF_PAGES:
            raise PaperExtractionError(f"PDFs are limited to {MAX_PDF_PAGES} pages.")
        pages: list[dict[str, Any]] = []
        for index, page in enumerate(reader.pages, start=1):
            try:
                text = (page.extract_text() or "").strip()
                status = "extracted" if text else "no_text"
            except Exception:
                text = ""
                status = "extraction_error"
            pages.append(asdict(ExtractedPage(
                page_number=index,
                text=text,
                character_count=len(text),
                extraction_status=status,
            )))
    except PaperExtractionError:
        raise
    except Exception as exc:
        raise PaperExtractionError("The PDF could not be parsed safely.") from exc

    return {
        "schema": "spacemind.paper-pages.v1",
        "sha256": checksum,
        "size_bytes": len(content),
        "page_count": page_count,
        "pages": pages,
        "empty_page_numbers": [p["page_number"] for p in pages if p["extraction_status"] != "extracted"],
        "limitations": [
            "Text extraction is not OCR; scanned image-only pages are reported as no_text.",
            "Section labels, equations, tables, and reading order may require specialized parsing.",
            "Page references are 1-based PDF page indices and may differ from printed page labels.",
            "Extracted text is source material, not a verified scientific conclusion.",
        ],
    }
