"""Turn source files into catalog records and index rows, without opening the search index.

This module is what a worker process runs. Do not import LanceDB or PyArrow here: that would
make each of the many worker processes several times slower to start.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timezone
import faulthandler
import functools
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

from . import workers
from .cards import card_structural_text, extract_section_cards, validate_method_card
from .core import MathSkillError, Project, read_json, read_jsonl, sha256_file
from .ingestion import TEXT_EXTENSIONS, extract
from .normalization import tokenize_for_fts
from .radar import scan_file_envelope
from .sections import extract_conventions, extract_sections_for_document

EXTRACTOR_VERSION = "1.0"


def compute_block_id(chunk_without_id: dict) -> str:
    body = {k: v for k, v in chunk_without_id.items() if k != "block_id"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:32]


def block_index_rows(document: dict, sections: list[dict], blocks: list[dict]) -> list[dict]:
    """Project verbatim blocks into rows for the rebuildable block index."""
    title = document["title"]
    section_title_by_block: dict[str, str] = {}
    for section in sections:
        for block_id in section.get("child_block_ids", []):
            section_title_by_block.setdefault(block_id, section.get("section_title", ""))
    rows = []
    for block in blocks:
        section_title = section_title_by_block.get(block["block_id"], "")
        header = f"{title}\n{section_title}" if section_title and section_title != title else title
        rows.append(
            {
                "block_id": block["block_id"],
                "document_id": block["document_id"],
                "work_id": document["work_id"],
                "title": title,
                "text": block["text"],
                "search_tokens": tokenize_for_fts(f"{header}\n{block['text']}"),
            }
        )
    return rows


def card_index_rows(cards: list[dict]) -> list[dict]:
    """Project validated method cards into rows for the rebuildable card index."""
    rows = []
    for card in cards:
        structural_text = card_structural_text(card)
        rows.append(
            {
                "card_id": card["card_id"],
                "document_id": card["document_id"],
                "work_id": card["work_id"],
                "section_id": card["section_id"] or "",
                "section_title": card["section_title"],
                "doc_role": card["doc_role"],
                "structural_text": structural_text,
                "search_tokens": tokenize_for_fts(structural_text + "\n" + card["section_title"]),
            }
        )
    return rows


def prepare_document(request: dict) -> dict:
    """Copy a source into request["stage"] and extract everything its import will publish.

    The staged copies have short names of their own, because their final path may be nearly as
    long as Windows allows; "staged_files" in the result maps the final relative paths to them.
    """
    stage = Path(request["stage"])
    document_id = request["document_id"]
    doc_role = request["doc_role"]

    records: list[dict] = []
    staged_files: dict[str, str] = {}
    stage.mkdir(exist_ok=True)
    for number, item in enumerate(request["files"]):
        relative_path = (Path("sources") / document_id / item["path"]).as_posix()
        staged_files[relative_path] = f"{number}{Path(item['path']).suffix}"
        target = stage / staged_files[relative_path]
        shutil.copyfile(item["source"], target)
        with target.open("r+b") as copy:
            os.fsync(copy.fileno())
        if sha256_file(target) != item["sha256"] or target.stat().st_size != item["bytes"]:
            raise MathSkillError("source changed during ingestion")
        records.append(
            {
                "file_id": hashlib.sha256((item["path"] + item["sha256"]).encode()).hexdigest()[:32],
                "relative_path": relative_path,
                "sha256": item["sha256"],
                "bytes": item["bytes"],
                "role": "source" if target.suffix.lower() in TEXT_EXTENSIONS else "attachment",
                "file_version": None,
                "availability": "present",
            }
        )

    def locate(relative_path: str) -> Path:
        return stage / staged_files[relative_path]

    blocks = _extract_blocks(locate, document_id, records, request["origin_kind"])
    plain_text = TEXT_EXTENSIONS - {".pdf"}  # a PDF without text may be a scanned paper
    if not blocks and all(Path(item["path"]).suffix.lower() in plain_text for item in request["files"]):
        raise MathSkillError("The file is empty")

    document = {
        "schema_version": 1,
        "extractor_version": EXTRACTOR_VERSION,
        "document_id": document_id,
        "work_id": request["work_id"] or document_id,
        "title": request["title"],
        "version_label": request["version_label"],
        "relations": request["relations"] or [],
        "origin_kind": request["origin_kind"],
        "files": records,
        "block_count": len(blocks),
        "external_processing_allowed": False,
        "registered_at": datetime.now(timezone.utc).isoformat(),
    }
    if doc_role is not None and doc_role != "auto":
        document["doc_role"] = doc_role

    sections = extract_sections_for_document(locate, document, blocks, explicit_doc_role=doc_role)
    cards: list[dict] = []
    if request["extract_cards"]:
        cards = _section_cards(document, sections, blocks, Path(request["library"]))
    blocks_by_id = {block["block_id"]: block for block in blocks}
    valid_cards = [validate_method_card(card, {document_id: document}, blocks_by_id) for card in cards]
    return {
        "document": document,
        "staged_files": staged_files,
        "blocks": blocks,
        "sections": sections,
        "conventions": extract_conventions(document, blocks),
        "cards": cards,
        "block_rows": block_index_rows(document, sections, blocks),
        "card_rows": card_index_rows(valid_cards),
    }


def _extract_blocks(
    locate: Callable[[str], Path], document_id: str, records: list[dict], origin_kind: str
) -> list[dict]:
    """Extract the files of a document into blocks, each identified by its content."""
    blocks = []
    for record in records:
        for chunk in extract(locate(record["relative_path"]), document_id, record, origin_kind):
            chunk["block_id"] = compute_block_id(chunk)
            blocks.append(chunk)
    return blocks


def _section_cards(document: dict, sections: list[dict], blocks: list[dict], library: Path) -> list[dict]:
    cards = extract_section_cards(document, sections, blocks, project_root=library)
    return sorted(cards, key=lambda card: card["card_id"])


def _stored_document(request: dict) -> tuple[Project, dict, list[dict]]:
    library = Project(request["library"])
    document_id = request["document_id"]
    document = read_json(library.path(f"catalog/documents/{document_id}.json", must_exist=True))
    blocks = read_jsonl(library.path(f"catalog/blocks/{document_id}.jsonl", must_exist=True))
    return library, document, blocks


def _blocks_of_source(library: Project, document: dict) -> list[dict]:
    locate = functools.partial(library.path, must_exist=True)
    return _extract_blocks(locate, document["document_id"], document["files"], document["origin_kind"])


def verify_document(request: dict) -> dict:
    """Extract a stored document again: its block catalog must be what its source says."""
    library, document, blocks = _stored_document(request)
    extracted = _blocks_of_source(library, document)
    return {"unaltered": blocks == extracted and len(blocks) == document["block_count"]}


def extract_stored_document(request: dict) -> dict:
    """Extract the blocks of a stored document again, for one whose block catalog is lost."""
    library = Project(request["library"])
    document = read_json(library.path(f"catalog/documents/{request['document_id']}.json", must_exist=True))
    return {"blocks": _blocks_of_source(library, document)}


def rederive_cards(request: dict) -> dict:
    """Derive the method cards of a stored document again."""
    library, document, blocks = _stored_document(request)
    return {"cards": _section_cards(document, request["sections"], blocks, library.root)}


def scan_lead(request: dict) -> dict:
    """Read the envelope of a file that stays outside the library."""
    return scan_file_envelope(
        Path(request["library"]),
        Path(request["path"]),
        request["batch_id"],
        display_root=Path(request["display_root"]),
    )


ACTIONS = {
    "prepare": prepare_document,
    "verify": verify_document,
    "extract": extract_stored_document,
    "rederive_cards": rederive_cards,
    "scan": scan_lead,
}


def main() -> int:
    """Answer the one request on stdin with one JSON response on stdout."""
    # Whoever started this process normally stops it; this is for when they cannot any more.
    faulthandler.dump_traceback_later(workers.TIMEOUT_SECONDS + workers.ORPHAN_GRACE_SECONDS, exit=True)
    if hasattr(os, "nice"):
        os.nice(10)  # leave the computer responsive while many of these run
    # PDF libraries may print; keep stdout for the response alone.
    response_stream = os.fdopen(os.dup(1), "w", encoding="ascii")
    os.dup2(2, 1)
    try:
        request = json.loads(sys.stdin.read())
        response = {"ok": True, "result": ACTIONS[request["action"]](request)}
    except Exception as exc:
        response = {"ok": False, "error": str(exc) or type(exc).__name__}
    with response_stream:
        json.dump(response, response_stream)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
