"""Conservative source-text extraction with stable file/page/line anchors."""

from __future__ import annotations

import re
import stat
import sys
from pathlib import Path

from .core import MathSkillError
from .pdf_extractors import extract_pdf_pages

TEXT_EXTENSIONS = {".md", ".markdown", ".txt", ".tex", ".pdf"}
SKIP_PARTS = {"cache", "__pycache__", ".git", ".venv", "fonts", "font"}


def wanted(path: Path) -> bool:
    return not any(part.lower() in SKIP_PARTS for part in path.parts) and not path.name.lower().endswith(("_zone.identifier", ":zone.identifier"))


def why_unreadable(exc: Exception) -> str:
    """Return what to tell the user about a file or folder that could not be read."""
    if not isinstance(exc, OSError):
        return str(exc)
    if sys.platform == "darwin" and isinstance(exc, PermissionError):
        return (
            f"{exc.strerror}. macOS may be denying access: allow it for this app in System Settings > "
            "Privacy & Security > Files and Folders, then try again"
        )
    return exc.strerror or str(exc)


def require_readable(path: Path) -> None:
    """Raise unless path is a file that can be opened; opening a pipe would wait for ever."""
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise MathSkillError("Not a regular file")
        with path.open("rb"):
            pass
    except OSError as exc:
        raise MathSkillError(why_unreadable(exc)) from exc


def extract(
    path: Path,
    document_id: str,
    file_record: dict,
    origin_kind: str,
    *,
    pdf_extractor: str = "pypdf",
) -> list[dict]:
    suffix = path.suffix.lower()
    if suffix not in TEXT_EXTENSIONS:
        return []
    common = {
        "document_id": document_id,
        "file_id": file_record["file_id"],
        "file_sha256": file_record["sha256"],
        "relative_path": file_record["relative_path"],
        "origin_kind": origin_kind,
        "transcription_status": "unreviewed" if suffix == ".pdf" else "not_applicable",
        "derivation_status": "not_assessed",
        "source_locator_status": "available",
        "schema_version": 1,
    }
    chunks = []
    if suffix == ".pdf":
        extracted = extract_pdf_pages(path, extractor=pdf_extractor)
        for page_number, text in extracted.pages:
            cleaned = (text or "").strip()
            if cleaned:
                chunks.append(
                    {
                        **common,
                        "transcription_status": "unreviewed",
                        "extractor_name": extracted.extractor_name,
                        "extractor_version": extracted.extractor_version,
                        "text": cleaned,
                        "page_index_1based": page_number,
                        "line_start": None,
                        "line_end": None,
                        "tex_label": None,
                    }
                )
    else:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
        starts = []
        math_environment = None
        for i, line in enumerate(lines):
            if not line.strip():
                continue
            tex_heading = suffix == ".tex" and re.search(
                r"\\(?:Bi(?:Sub)*Section\*?|(?:sub)*section\*?|chapter\*?)\s*\{", line)
            begin = re.search(r"\\begin\{(equation\*?|align\*?|gather\*?|displaymath)\}", line) if suffix == ".tex" else None
            if math_environment is None and (i == 0 or not lines[i - 1].strip() or tex_heading or begin):
                starts.append(i)
            if begin and math_environment is None:
                math_environment = begin.group(1)
            if math_environment and re.search(r"\\end\{" + re.escape(math_environment) + r"\}", line):
                math_environment = None
        boundaries = sorted(set(starts + [len(lines)]))
        for start, end in zip(boundaries, boundaries[1:]):
            text = "\n".join(lines[start:end]).strip()
            if text:
                label = re.search(r"\\label\{([^}]+)\}", text)
                chunks.append({**common, "text": text, "page_index_1based": None,
                               "line_start": start + 1, "line_end": end,
                               "tex_label": label.group(1) if label else None})
    return chunks
