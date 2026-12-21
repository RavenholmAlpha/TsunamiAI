"""Section-level parent-child hierarchy, parse quality diagnostics, and convention extraction."""

from __future__ import annotations

from collections.abc import Callable
import hashlib
import logging
import re
from pathlib import Path

from pypdf import PdfReader

from .normalization import normalize_for_search

DOC_ROLES = {"auto", "paper", "review", "textbook", "derivation_note"}
PARSE_QUALITIES = {"tex_source", "clean_text", "clean_pdf", "math_glyph_degraded", "scan_empty", "no_text"}

# Matches printed Roman or decimal section headings in PDFs without outline bookmarks
# (e.g., Di Piazza "I. INTRODUCTION", "V. MULTIPHOTON THOMSON AND COMPTON SCATTERING",
#  or Fedotov "5.2. Locally monochromatic approximation"), while rejecting TOC lines ending in page numbers.
PDF_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:[IVXLC]{1,6})\.\s+[A-Z][A-Za-z0-9 ,:\-()/]{3,90}"
    r"|(?:[0-9]{1,2}(?:\.[0-9]{1,2}){1,2})\.?\s+[A-Z][A-Za-z0-9 ,:\-()/]{3,90}"
    r"|[A-Z]\.\s+[A-Z][a-zA-Z0-9 ,:\-()/]{4,90}"
    r")$"
)
TOC_TRAILING_PAGE_RE = re.compile(r"(?:\.\s*\.|[ \t]{2,})[0-9]{1,3}$|\s+[0-9]{1,3}$")

TEX_HEADING_RE = re.compile(
    r"\\(?P<cmd>BiChapter|BiSection|BiSubSection|BiAppChapter|chapter|section|subsection)\*?\s*\{(?P<title>[^}]+)\}"
)
MD_HEADING_RE = re.compile(r"^(?P<hashes>#{1,4})\s+(?P<title>.+?)\s*$")


def _extract_pdf_outline(reader: PdfReader) -> list[tuple[str, int, list[str]]]:
    """Return sorted list of (title, page_1based, breadcrumb_path) from PDF outline bookmarks."""
    outline = getattr(reader, "outline", None)
    if not outline:
        return []
    items: list[tuple[str, int, list[str]]] = []

    def walk(nodes, trail: list[str]) -> None:
        last_title: str | None = None
        for node in nodes:
            if isinstance(node, list):
                sub_trail = trail + ([last_title] if last_title else [])
                walk(node, sub_trail)
            else:
                title = (getattr(node, "title", None) or "").strip()
                if not title:
                    continue
                try:
                    page_idx = reader.get_destination_page_number(node)
                except Exception:
                    page_idx = None
                if page_idx is not None and page_idx >= 0:
                    last_title = title
                    items.append((title, page_idx + 1, trail + [title]))

    try:
        walk(outline, [])
    except Exception:
        return []
    # Deduplicate same (title, page) while preserving document order
    seen: set[tuple[str, int]] = set()
    ordered: list[tuple[str, int, list[str]]] = []
    for title, pg, crumb in sorted(items, key=lambda x: x[1]):
        if (title, pg) not in seen:
            seen.add((title, pg))
            ordered.append((title, pg, crumb))
    return ordered


def _detect_pdf_parse_quality(total_pages: int, blocks: list[dict], had_font_warning: bool) -> str:
    if total_pages > 0 and not blocks:
        return "scan_empty"
    if not blocks:
        return "no_text"
    sample = " ".join(b["text"][:1000] for b in blocks[:8])
    # Detect CFF/Type1 glyph corruption (e.g. "„2𝛼 3”»", "•", excessive missing spaces)
    weird_glyphs = sum(1 for ch in sample if ch in {"„", "”", "»", "Ÿ", "•", "\ufffd"})
    long_glued_runs = len(re.findall(r"[A-Za-z]{28,}", sample))
    if had_font_warning or weird_glyphs >= 3 or long_glued_runs >= 2:
        return "math_glyph_degraded"
    return "clean_pdf"


def infer_doc_role(
    explicit_role: str | None,
    origin_kind: str,
    title: str,
    blocks: list[dict],
    section_count: int,
    total_pages: int = 0,
) -> str:
    if explicit_role and explicit_role != "auto":
        return explicit_role
    if origin_kind in {"user_derivation", "ai_draft"}:
        return "derivation_note"
    head = (title + " " + " ".join(b["text"][:600] for b in blocks[:3])).casefold()
    if total_pages >= 80 and ("chapter 1" in head or "\\chapter{" in head or "table of contents" in head):
        return "textbook"
    if (
        total_pages >= 35
        or section_count >= 15
        or any(
            kw in head
            for kw in (
                "review of",
                "advances in",
                "overview and scope of this review",
                "devoted to a review",
                "rev. mod. phys",
                "physics reports",
                "综述",
            )
        )
    ):
        return "review"
    return "paper"


def _make_section_id(document_id: str, file_id: str, index: int, title: str) -> str:
    payload = f"{document_id}:{file_id}:{index}:{title}"
    return "sec_" + hashlib.sha256(payload.encode("utf-8")).hexdigest()[:28]


def extract_sections_for_document(
    locate: Callable[[str], Path],
    document: dict,
    blocks: list[dict],
    explicit_doc_role: str | None = None,
) -> list[dict]:
    """Group raw blocks into logical Parent Sections across PDF, TeX, and Markdown sources.

    locate returns where a file of the document, named by its relative_path, can be read.
    """
    blocks_by_file: dict[str, list[dict]] = {}
    for b in blocks:
        blocks_by_file.setdefault(b["file_id"], []).append(b)

    raw_sections: list[dict] = []
    total_pdf_pages = 0

    for f_rec in document.get("files", []):
        if f_rec.get("role") != "source":
            continue
        file_id = f_rec["file_id"]
        rel_path = f_rec["relative_path"]
        full_path = locate(rel_path)
        suffix = full_path.suffix.lower()
        file_blocks = blocks_by_file.get(file_id, [])

        if suffix == ".pdf":
            font_warned = False

            class _WarnFilter(logging.Handler):
                def emit(self, record):
                    nonlocal font_warned
                    if "font" in record.getMessage().lower() or "encoding" in record.getMessage().lower():
                        font_warned = True

            pypdf_logger = logging.getLogger("pypdf")
            handler = _WarnFilter()
            prev_level = pypdf_logger.level
            pypdf_logger.addHandler(handler)
            try:
                reader = PdfReader(str(full_path))
                num_pages = len(reader.pages)
                total_pdf_pages += num_pages
                outline_items = _extract_pdf_outline(reader)
            finally:
                pypdf_logger.removeHandler(handler)
                pypdf_logger.setLevel(prev_level)

            quality = _detect_pdf_parse_quality(num_pages, file_blocks, font_warned)
            if not file_blocks:
                raw_sections.append(
                    {
                        "file_id": file_id,
                        "relative_path": rel_path,
                        "section_title": document["title"],
                        "section_path": [document["title"]],
                        "page_start": 1 if num_pages else None,
                        "page_end": num_pages if num_pages else None,
                        "line_start": None,
                        "line_end": None,
                        "child_block_ids": [],
                        "parse_quality": quality,
                    }
                )
                continue

            anchors: list[tuple[str, int, list[str]]] = []
            if outline_items:
                anchors = outline_items
            else:
                # Fallback: scan page lines for Roman/Decimal printed section headers
                in_contents = False
                for b in file_blocks:
                    pg = b["page_index_1based"]
                    lines = [ln.strip() for ln in b["text"].splitlines() if ln.strip()]
                    for ln in lines:
                        upper = ln.upper()
                        if upper == "CONTENTS" or upper == "TABLE OF CONTENTS":
                            in_contents = True
                            continue
                        clean_ln = normalize_for_search(ln)
                        if PDF_HEADING_RE.match(clean_ln) and not TOC_TRAILING_PAGE_RE.search(clean_ln):
                            # Leaving TOC once real numbered section heading without page number appears
                            if in_contents and re.match(r"^I\.\s+INTRODUCTION\b", clean_ln, re.IGNORECASE):
                                in_contents = False
                            if not in_contents:
                                anchors.append((clean_ln, pg, [clean_ln]))

            if not anchors:
                raw_sections.append(
                    {
                        "file_id": file_id,
                        "relative_path": rel_path,
                        "section_title": document["title"],
                        "section_path": [document["title"]],
                        "page_start": file_blocks[0]["page_index_1based"],
                        "page_end": file_blocks[-1]["page_index_1based"],
                        "line_start": None,
                        "line_end": None,
                        "child_block_ids": [b["block_id"] for b in file_blocks],
                        "parse_quality": quality,
                    }
                )
            else:
                # Include any preamble pages before first heading
                first_pg = anchors[0][1]
                pre_blocks = [b for b in file_blocks if b["page_index_1based"] < first_pg]
                if pre_blocks:
                    raw_sections.append(
                        {
                            "file_id": file_id,
                            "relative_path": rel_path,
                            "section_title": f"{document['title']} (Frontmatter)",
                            "section_path": [document["title"], "Frontmatter"],
                            "page_start": pre_blocks[0]["page_index_1based"],
                            "page_end": pre_blocks[-1]["page_index_1based"],
                            "line_start": None,
                            "line_end": None,
                            "child_block_ids": [b["block_id"] for b in pre_blocks],
                            "parse_quality": quality,
                        }
                    )
                for idx, (sec_title, start_pg, crumb) in enumerate(anchors):
                    next_pg = anchors[idx + 1][1] if idx + 1 < len(anchors) else num_pages + 1
                    # When two sections share the same page, include that page; otherwise [start_pg, next_pg - 1]
                    end_pg = max(start_pg, next_pg - 1) if next_pg > start_pg else start_pg
                    children = [
                        b["block_id"]
                        for b in file_blocks
                        if start_pg <= b["page_index_1based"] <= end_pg
                    ]
                    if not children:
                        children = [b["block_id"] for b in file_blocks if b["page_index_1based"] == start_pg]
                    raw_sections.append(
                        {
                            "file_id": file_id,
                            "relative_path": rel_path,
                            "section_title": sec_title,
                            "section_path": crumb,
                            "page_start": start_pg,
                            "page_end": end_pg,
                            "line_start": None,
                            "line_end": None,
                            "child_block_ids": children,
                            "parse_quality": quality,
                        }
                    )
        else:
            quality = "tex_source" if suffix == ".tex" else "clean_text"
            if not file_blocks:
                continue
            current_title = document["title"]
            current_crumb = [document["title"]]
            current_blocks: list[dict] = []

            def flush_text_section() -> None:
                if not current_blocks:
                    return
                raw_sections.append(
                    {
                        "file_id": file_id,
                        "relative_path": rel_path,
                        "section_title": current_title,
                        "section_path": list(current_crumb),
                        "page_start": None,
                        "page_end": None,
                        "line_start": current_blocks[0]["line_start"],
                        "line_end": current_blocks[-1]["line_end"],
                        "child_block_ids": [b["block_id"] for b in current_blocks],
                        "parse_quality": quality,
                    }
                )

            for b in file_blocks:
                first_line = b["text"].splitlines()[0].strip() if b["text"] else ""
                tex_m = TEX_HEADING_RE.search(first_line) if suffix == ".tex" else None
                md_m = MD_HEADING_RE.match(first_line) if suffix in {".md", ".markdown"} else None
                if tex_m or md_m:
                    flush_text_section()
                    if tex_m:
                        current_title = tex_m.group("title").strip()
                    else:
                        current_title = md_m.group("title").strip()
                    current_crumb = [document["title"], current_title]
                    current_blocks = [b]
                else:
                    current_blocks.append(b)
            flush_text_section()

    role = infer_doc_role(
        explicit_doc_role or document.get("doc_role"),
        document["origin_kind"],
        document["title"],
        blocks,
        len(raw_sections),
        total_pages=total_pdf_pages,
    )

    final_sections: list[dict] = []
    for idx, sec in enumerate(raw_sections):
        section_id = _make_section_id(document["document_id"], sec["file_id"], idx, sec["section_title"])
        final_sections.append(
            {
                "schema_version": 1,
                "section_id": section_id,
                "document_id": document["document_id"],
                "work_id": document["work_id"],
                "doc_role": role,
                **sec,
            }
        )
    return final_sections


def extract_conventions(document: dict, blocks: list[dict]) -> dict:
    """Extract document-level unit, metric, coordinate, and parameter conventions."""
    natural_units = False
    metric_signature: str | None = None
    coordinates: set[str] = set()
    parameters: set[str] = set()
    anchor_ids: list[str] = []

    for b in blocks:
        norm = normalize_for_search(b["text"])
        lower = norm.casefold()
        matched = False

        if re.search(r"(?:hbar|\\hbar|\u0127)\s*=\s*c\s*=\s*1|natural\s+units|自然单位", norm, re.IGNORECASE):
            natural_units = True
            matched = True

        if metric_signature is None:
            m_diag = re.search(
                r"diag\s*\(\s*([+-]?1\s*,\s*[+-]?1\s*,\s*[+-]?1\s*,\s*[+-]?1)\s*\)",
                norm,
                re.IGNORECASE,
            )
            if m_diag:
                metric_signature = f"diag({re.sub(r'\\s+', ' ', m_diag.group(1))})"
                matched = True
            elif re.search(r"\(\+\s*,\s*-\s*,\s*-\s*,\s*-\)|\(\+---\)", norm):
                metric_signature = "(+, -, -, -)"
                matched = True
            elif re.search(r"\(-\s*,\s*\+\s*,\s*\+\s*,\s*\+\)|\(-\+\+\+\)", norm):
                metric_signature = "(-, +, +, +)"
                matched = True

        if any(k in lower for k in ("lightfront", "light-front", "light-cone", "光前坐标")):
            coordinates.add("lightfront")
            matched = True
        if any(k in lower for k in ("vortex", "azimuthal", "cylindrical", "涡旋", "方位角")):
            coordinates.add("cylindrical_vortex")

        for pat, label in (
            (r"\bxi\b|\\xi\b|ξ", "xi"),
            (r"\ba_?0\b|𝑎0", "a_0"),
            (r"\bchi\b|\\chi\b|𝜒", "chi"),
            (r"\beta\b|\\eta\b|η", "eta"),
        ):
            if re.search(pat, norm):
                parameters.add(label)

        if matched and b["block_id"] not in anchor_ids and len(anchor_ids) < 5:
            anchor_ids.append(b["block_id"])

    return {
        "schema_version": 1,
        "document_id": document["document_id"],
        "status": "extracted_unverified",
        "natural_units": natural_units,
        "metric_signature": metric_signature,
        "coordinates": sorted(coordinates),
        "dimensionless_parameters": sorted(parameters),
        "anchor_block_ids": anchor_ids,
    }
