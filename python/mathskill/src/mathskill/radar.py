"""Read-only L0 Discovery Radar for large uncurated literature directories.

Scans envelope metadata (title, abstract, first/last pages, outline headings)
without modifying source files or copying gigabytes of snapshots into sources/.
Radar entries are explicitly marked radar_only and non-citable until ingested.
"""

from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime, timezone
from pathlib import Path

from pypdf import PdfReader

from .cards import _infer_validity_regime, _synthesize_four_tuple, classify_text_taxonomy
from .core import MathSkillError, sha256_file, validate_id
from .ingestion import TEXT_EXTENSIONS, require_readable, wanted, why_unreadable
from .normalization import normalize_for_search
from .pdf_extractors import read_page_text
from .sections import _detect_pdf_parse_quality, _extract_pdf_outline, infer_doc_role


def scan_file_envelope(
    project_root: Path,
    file_path: Path,
    batch_id: str,
    *,
    display_root: Path | None = None,
) -> dict:
    """Read lightweight envelope of a single candidate file in read-only mode."""
    base_root = display_root or project_root
    source_root = None
    try:
        rel_posix = file_path.relative_to(project_root).as_posix()
    except ValueError:
        rel_posix = "ext:" + file_path.relative_to(base_root).as_posix()
        source_root = str(base_root)
    digest = sha256_file(file_path)
    size = file_path.stat().st_size
    suffix = file_path.suffix.lower()

    title = file_path.stem
    envelope_blocks: list[dict] = []
    outline_titles: list[str] = []
    page_count = 0
    parse_quality = "clean_text"

    if suffix == ".pdf":
        font_warned = False

        class _WarnFilter(logging.Handler):
            def emit(self, record):
                nonlocal font_warned
                if "font" in record.getMessage().lower() or "encoding" in record.getMessage().lower():
                    font_warned = True

        pypdf_logger = logging.getLogger("pypdf")
        handler = _WarnFilter()
        pypdf_logger.addHandler(handler)
        try:
            reader = PdfReader(str(file_path))
            page_count = len(reader.pages)
            outline_items = _extract_pdf_outline(reader)
            outline_titles = [t for t, _, _ in outline_items[:40]]
            # Read only envelope pages: first 2 pages + last page (keeps 2,000-PDF scan fast!)
            sample_indices = sorted({i for i in (0, 1, page_count - 1) if 0 <= i < page_count})
            for idx in sample_indices:
                txt = read_page_text(reader.pages[idx])
                if txt:
                    envelope_blocks.append({"text": txt, "page_index_1based": idx + 1})
        finally:
            pypdf_logger.removeHandler(handler)

        parse_quality = _detect_pdf_parse_quality(page_count, envelope_blocks, font_warned)
        if envelope_blocks:
            first_lines = [ln.strip() for ln in envelope_blocks[0]["text"].splitlines() if ln.strip()]
            for ln in first_lines[:4]:
                if len(ln) >= 8 and not ln.lower().startswith("arxiv:"):
                    title = normalize_for_search(ln)[:180]
                    break
    else:
        parse_quality = "tex_source" if suffix == ".tex" else "clean_text"
        lines = file_path.read_text(encoding="utf-8-sig", errors="replace").splitlines()
        head_text = "\n".join(lines[:120]).strip()
        tail_text = "\n".join(lines[-40:]).strip() if len(lines) > 120 else ""
        if head_text:
            envelope_blocks.append({"text": head_text, "page_index_1based": None})
        if tail_text:
            envelope_blocks.append({"text": tail_text, "page_index_1based": None})

    envelope_text = "\n".join(
        [b["text"] for b in envelope_blocks] + (["Outline: " + "; ".join(outline_titles)] if outline_titles else [])
    ).strip()

    role = infer_doc_role("auto", "literature", title, envelope_blocks, len(outline_titles), total_pages=page_count)
    tax = classify_text_taxonomy(envelope_text, title=title) if envelope_text else {
        "context_domains": ["unparsed_source"],
        "math_branches": [],
        "techniques": [],
    }
    m_form, obstacle, effect = _synthesize_four_tuple(title, envelope_text, tax["techniques"])
    regime = _infer_validity_regime(envelope_text) if envelope_text else None
    radar_id = "rad_" + hashlib.sha256(f"{rel_posix}:{digest}".encode("utf-8")).hexdigest()[:28]

    return {
        "schema_version": 1,
        "radar_id": radar_id,
        "batch_id": validate_id(batch_id),
        "relative_source_path": rel_posix,
        "source_root": source_root,
        "sha256": digest,
        "bytes": size,
        "page_count": page_count,
        "title": title,
        "doc_role": role,
        "parse_quality": parse_quality,
        "outline_headings": outline_titles[:25],
        "context_domains": tax["context_domains"],
        "math_branches": tax["math_branches"],
        "techniques": tax["techniques"],
        "mathematical_form": m_form,
        "core_obstacle": obstacle,
        "transformation_effect": effect,
        "validity_regime": regime,
        "envelope_excerpt": normalize_for_search(envelope_text)[:800],
        "ingestion_stage": "radar_only",
        "citable_as_evidence": False,
        "scanned_at": datetime.now(timezone.utc).isoformat(),
    }


def collect_radar_candidates(
    project,
    source: str | Path,
    *,
    allowed_external_roots: list[str | Path] | None = None,
) -> tuple[list[Path], Path, list[dict], int]:
    """Return the files to scan, the folder their shown paths start from, what cannot be read,
    and how many links were left out."""
    raw = Path(source)
    external_root: Path | None = None
    if raw.is_absolute():
        try:
            raw = raw.relative_to(project.root)
            path = project.path(raw, must_exist=True)
        except ValueError:
            resolved_src = raw.resolve()
            if not resolved_src.exists():
                raise MathSkillError("Radar source path does not exist")
            authorized = [Path(r).resolve() for r in (allowed_external_roots or [])]
            matched = next(
                (root for root in authorized if resolved_src == root or root in resolved_src.parents),
                None,
            )
            if matched is None:
                raise MathSkillError(
                    "Radar source path is outside project: the user must authorize the folder first, "
                    "with “+ 授权目录” / “+ Authorize folder” in the literature panel"
                )
            path = resolved_src
            external_root = matched
    else:
        path = project.path(raw, must_exist=True)
    if path.is_symlink():
        raise MathSkillError("Symbolic links are not allowed in radar scan")
    if external_root is None:
        forbidden_roots = tuple(project.path(part) for part in ("sources", "catalog", "data", "runs"))
        if path == project.root or path in project.root.parents or any(
            path == fr or fr in path.parents for fr in forbidden_roots
        ):
            raise MathSkillError("Radar source directory must not be project root or managed output folders")

    if path.is_file():
        if path.suffix.lower() not in TEXT_EXTENSIONS:
            raise MathSkillError("Unsupported file extension for radar scan")
        return [path], (external_root or project.root), [], 0

    candidates: list[Path] = []
    unreadable: list[dict] = []
    links = 0

    def report(failed_path: str | Path, exc: Exception) -> None:
        unreadable.append({"source": str(failed_path), "error": why_unreadable(exc)})

    for parent, dirs, names in os.walk(path, followlinks=False, onerror=lambda exc: report(exc.filename, exc)):
        # Links are left out, as a folder import does: what they point to is not in this folder.
        linked = {
            name
            for name in dirs + names
            if (entry := Path(parent) / name).is_symlink()
            or (entry.is_dir() and os.path.realpath(entry) != str(entry.absolute()))
        }
        links += sum(1 for name in linked if wanted(Path(name)))
        dirs[:] = [d for d in dirs if wanted(Path(d)) and d not in linked]
        for n in names:
            candidate = Path(parent) / n
            if n not in linked and wanted(candidate) and candidate.suffix.lower() in TEXT_EXTENSIONS:
                try:
                    require_readable(candidate)
                    candidates.append(candidate)
                except MathSkillError as exc:
                    report(candidate, exc)
    if not candidates and not unreadable:
        left_out = f": {links} {'link was' if links == 1 else 'links were'} left out" if links else ""
        raise MathSkillError(f"No supported documents found for radar scan{left_out}")
    return sorted(candidates), (external_root or project.root), unreadable, links
