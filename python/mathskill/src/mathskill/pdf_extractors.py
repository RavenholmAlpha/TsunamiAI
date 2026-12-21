"""Pluggable local-only PDF text/formula extractor adapters.

Defaults to zero-dependency `pypdf`. Optional higher-precision local extractors
(e.g., locally installed `marker` or `mineru` CLI/Python modules) can be enabled
explicitly without any hidden network downloads.

Scientific red line: regardless of extractor precision, every PDF-derived block
remains `transcription_status = "unreviewed"` until explicitly checked by a human.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Callable

import pypdf
from pypdf import PageObject, PdfReader

from .core import MathSkillError


@dataclass(frozen=True)
class PdfExtractionResult:
    pages: list[tuple[int, str]]
    extractor_name: str
    extractor_version: str


def read_page_text(page: PageObject) -> str:
    """Return the text of a page, with U+FFFD for what is only half of a surrogate pair.

    The fonts of some PDFs map a glyph to one of its halves, which no file in UTF-8 can hold.
    """
    text = (page.extract_text() or "").strip()
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")


def _extract_with_pypdf(path: Path) -> PdfExtractionResult:
    pages: list[tuple[int, str]] = []
    for page_number, page in enumerate(PdfReader(str(path)).pages, 1):
        text = read_page_text(page)
        if text:
            pages.append((page_number, text))
    return PdfExtractionResult(
        pages=pages,
        extractor_name="pypdf",
        extractor_version=getattr(pypdf, "__version__", "unknown"),
    )


def _extract_with_marker_cli(path: Path) -> PdfExtractionResult:
    exe = shutil.which("marker_single")
    if not exe:
        raise MathSkillError(
            "Local PDF extractor 'marker' is not installed on PATH; install marker-pdf locally or use default 'pypdf'."
        )
    with tempfile.TemporaryDirectory(prefix="tsunami-sci-marker-") as tmpdir:
        proc = subprocess.run(
            [exe, str(path), "--output_dir", tmpdir, "--paginate_output"],
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode != 0:
            raise MathSkillError(f"marker_single failed: {(proc.stderr or proc.stdout).strip()[:300]}")
        md_files = sorted(Path(tmpdir).rglob("*.md"))
        if not md_files:
            return _extract_with_pypdf(path)
        raw = md_files[0].read_text(encoding="utf-8", errors="replace")
        # Marker paginate delimiter uses {page}---- markers; fall back to single block page 1
        parts = [p.strip() for p in raw.split("\n---\n") if p.strip()]
        pages = [(idx + 1, part) for idx, part in enumerate(parts)] or [(1, raw.strip())]
        return PdfExtractionResult(pages=pages, extractor_name="marker", extractor_version="local-cli")


def _extract_with_mineru_cli(path: Path) -> PdfExtractionResult:
    exe = shutil.which("magic-pdf") or shutil.which("mineru")
    if not exe:
        raise MathSkillError(
            "Local PDF extractor 'mineru' is not installed on PATH; install magic-pdf/mineru locally or use default 'pypdf'."
        )
    with tempfile.TemporaryDirectory(prefix="tsunami-sci-mineru-") as tmpdir:
        proc = subprocess.run(
            [exe, "-p", str(path), "-o", tmpdir, "-m", "auto"],
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
        if proc.returncode != 0:
            raise MathSkillError(f"mineru failed: {(proc.stderr or proc.stdout).strip()[:300]}")
        md_files = sorted(Path(tmpdir).rglob("*.md"))
        if not md_files:
            return _extract_with_pypdf(path)
        raw = md_files[0].read_text(encoding="utf-8", errors="replace").strip()
        return PdfExtractionResult(pages=[(1, raw)] if raw else [], extractor_name="mineru", extractor_version="local-cli")


_CUSTOM_EXTRACTORS: dict[str, Callable[[Path], PdfExtractionResult]] = {
    "pypdf": _extract_with_pypdf,
    "marker": _extract_with_marker_cli,
    "mineru": _extract_with_mineru_cli,
}


def register_pdf_extractor(name: str, fn: Callable[[Path], PdfExtractionResult]) -> None:
    """Register a local PDF/formula extraction adapter (e.g., local VLM hook in tests/extensions)."""
    _CUSTOM_EXTRACTORS[name.strip().lower()] = fn


def list_pdf_extractors() -> list[dict[str, object]]:
    return [
        {"name": "pypdf", "available": True, "default": True},
        {"name": "marker", "available": bool(shutil.which("marker_single")), "default": False},
        {"name": "mineru", "available": bool(shutil.which("magic-pdf") or shutil.which("mineru")), "default": False},
    ]


def extract_pdf_pages(path: Path, extractor: str = "pypdf") -> PdfExtractionResult:
    key = (extractor or "pypdf").strip().lower()
    fn = _CUSTOM_EXTRACTORS.get(key)
    if fn is None:
        raise MathSkillError(f"Unknown PDF extractor '{extractor}'; supported: {sorted(_CUSTOM_EXTRACTORS)}")
    return fn(path)
