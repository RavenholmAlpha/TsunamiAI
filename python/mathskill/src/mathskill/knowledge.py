"""Immutable source catalog, dual-track method projections, L0 radar, and LanceDB search."""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable, Collection, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import AbstractContextManager, contextmanager, suppress
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import errno
import filecmp
import functools
import hashlib
import itertools
import json
import math
import operator
import os
import re
import shutil
import struct
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import lancedb
try:
    from lancedb.index import FTS
except ImportError:
    FTS = None
import pyarrow as pa
import pyarrow.parquet as pq

from .cards import (
    card_structural_text,
    extract_section_cards,
    validate_method_card,
)
from .core import (
    RESERVED_NAMES,
    SETTINGS,
    InvalidId,
    MathSkillError,
    atomic_json,
    jsonl_line,
    portable_relpath,
    read_json,
    read_jsonl,
    read_jsonl_lines,
    sha256_file,
    validate_id,
)
from .formulas import formulas_in
from .ingestion import TEXT_EXTENSIONS, require_readable, wanted, why_unreadable
from .normalization import query_tokens, tokenize_for_fts
from .physics_terms import in_english, translated_terms, with_english
from .preparation import (
    EXTRACTOR_VERSION,
    block_index_rows,
    card_index_rows,
    compute_block_id,
    prepare_document,
    rederive_cards,
)
from .radar import collect_radar_candidates
from .relevance import Question, main_text
from .retrieval import rrf_fuse, score_router_channels
from .reviews import check_review
from .sections import DOC_ROLES, extract_conventions, extract_sections_for_document
from .workers import TaskCancelled, TaskControl, run_in_workers

ANN_INDEX_THRESHOLD = 20_000
JSONL_COMPAT_ROW_LIMIT = 256
SUPPORTED_SOURCE_SUFFIXES = TEXT_EXTENSIONS
# A batch import publishes finished papers in groups, so they are searchable (and safe from
# a crash) long before the last one is extracted.
COMMIT_DOCUMENTS = 64
COMMIT_INTERVAL_SECONDS = 5.0
ABANDONED_STAGING_SECONDS = 24 * 3600
# So many damaged papers and files are named in the statistics of a library.
MAX_LISTED_FAULTS = 50
IGNORED_BATCH_DIRS = {".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv"}


def safe_document_id_for_path(
    source_path: Path,
    existing_ids: set[str],
    *,
    content_sha256: str | None = None,
) -> str:
    """Derive a cross-platform valid document_id from any filename (including Unicode/CJK)."""
    stem = source_path.stem
    ascii_slug = re.sub(r"[^A-Za-z0-9_.-]+", "-", stem).strip(".-").lower()
    if ascii_slug and ascii_slug.split(".")[0] in RESERVED_NAMES:
        ascii_slug = f"doc-{ascii_slug}"
    suffix_hash = (
        content_sha256[:8]
        if content_sha256
        else hashlib.sha256(str(source_path.name).encode("utf-8")).hexdigest()[:8]
    )
    if not ascii_slug or not re.match(r"^[A-Za-z0-9]", ascii_slug):
        base = f"doc-{suffix_hash}"
    elif ascii_slug != stem.lower():
        # Preserve human-readable ASCII prefix while avoiding CJK slug collisions
        base = f"{ascii_slug[:48]}-{suffix_hash[:6]}"
    else:
        base = ascii_slug[:60].rstrip(".")
    # Two IDs that differ only in capitals name the same files on most Macs and on Windows.
    taken = {existing.casefold() for existing in existing_ids}
    candidate = base
    counter = 2
    while candidate.casefold() in taken:
        candidate = f"{base[:50]}-{counter}"
        counter += 1
    return validate_id(candidate)

FTS_CONFIG = (
    FTS(
        with_position=False,
        base_tokenizer="whitespace",
        lower_case=True,
        stem=False,
        remove_stop_words=False,
        ascii_folding=False,
    )
    if FTS is not None
    else None
)


@dataclass(frozen=True)
class VectorKind:
    """What a set of vectors belongs to, and where it is kept."""

    label: str
    id_key: str
    folder: str  # below catalog/
    table_prefix: str


VECTOR_KINDS = {
    "blocks": VectorKind("", "block_id", "vectors", "vectors_"),
    "cards": VectorKind("card ", "card_id", "card-vectors", "card_vectors_"),
    "radar": VectorKind("radar ", "radar_id", "radar-vectors", "radar_vectors_"),
}


class DamagedLibrary(MathSkillError):
    """The stored files or the index are not what they should be."""


REBUILD_REPAIRS = "rebuild the index to repair it"
IMPORT_AGAIN = "import the paper again from your copy"
PUT_BACK_OR_IMPORT = f"put the original file back in its place, or {IMPORT_AGAIN}"
# What can be wrong with one file of a library, and what its user can do about it.
FAULTS = {
    # A paper with one of these is set aside: it is neither searched nor cited until it is whole again.
    "record_unreadable": ("the record of the paper cannot be read", REBUILD_REPAIRS),
    "record_missing": ("the record of the paper is missing", REBUILD_REPAIRS),
    "source_missing": ("the stored source file is missing", PUT_BACK_OR_IMPORT),
    "source_changed": ("the stored source file was changed", PUT_BACK_OR_IMPORT),
    "source_unreadable": ("the stored source file cannot be opened", "allow access to the file"),
    "source_name": (
        "an earlier version stored the source file under a name that cannot be used",
        IMPORT_AGAIN,
    ),
    "blocks_missing": ("the text blocks of the paper are missing", REBUILD_REPAIRS),
    "blocks_unreadable": ("the text blocks of the paper cannot be read", REBUILD_REPAIRS),
    "blocks_mismatch": ("the text blocks are not those of the paper's record", REBUILD_REPAIRS),
    # These leave every paper in use.
    "stray_file": ("the file belongs to no paper of the library and is ignored", "delete it if you do not need it"),
    "cards_unreadable": (
        "some method cards cannot be read and are left out",
        "rebuild the index to drop them (a copy of the file is kept), then extract the method cards again",
    ),
    "cards_missing": (
        "method cards of the paper are missing",
        "rebuild the index to extract them again; those that the AI wrote cannot be brought back",
    ),
    "radar_unreadable": (
        "some radar entries cannot be read and are left out",
        "rebuild the index to drop them (a copy of the file is kept), then scan their folder again",
    ),
    "radar_missing": (
        "radar entries are missing",
        "scan their folder again, or rebuild the index if you do not need them",
    ),
    "outline_unreadable": ("the file cannot be read; what it holds is derived again when needed", REBUILD_REPAIRS),
    "profile_unreadable": (
        "the embedding profile cannot be read, so its vectors are not used",
        "save the profile again, or delete the file if you do not need it",
    ),
    "vectors_unreadable": ("vectors are missing or cannot be read", REBUILD_REPAIRS),
    "settings_unreadable": ("the settings of the library cannot be read, so the usual ones are used", REBUILD_REPAIRS),
    "review_unreadable": (
        "the review cannot be read and does not count",
        "rebuild the index to drop it (a copy of the file is kept), then review the block again",
    ),
}
# Only the index tells of what their file has lost: it was emptied or deleted.
MISSING_ENTRIES = ("cards_missing", "radar_missing")
# Said instead of each of them if the system does not let the file be opened: it need not be damaged.
CANNOT_BE_OPENED = ("the file cannot be opened", "allow access to the file")


def _fault(problem: str, file: str, document_id: str | None = None, detail: str = "", **more) -> dict:
    """Describe what is wrong with one file, which is named relative to the library."""
    said, advice = CANNOT_BE_OPENED if more.get("unreadable") else FAULTS[problem]
    return {
        **({"document_id": document_id} if document_id else {}),
        "file": file,
        "problem": problem,
        "message": f"{said} ({detail})" if detail else said,
        "advice": advice,
        **more,
    }


def _unreadable(problem: str, file: str, document_id: str | None, refused: MathSkillError) -> dict:
    """Describe a file that could not be read, and mark it if the system did not even let it be opened."""
    reason = refused.__cause__ or refused
    # Arrow reports what is wrong with the content as an OSError without a number.
    locked = isinstance(reason, OSError) and reason.errno is not None and not isinstance(reason, IsADirectoryError)
    return _fault(problem, file, document_id, str(reason), **({"unreadable": True} if locked else {}))


def _require_opened(faults: Iterable[dict]) -> None:
    """Refuse a write that would replace a file nobody could open: what it holds would be lost."""
    for fault in faults:
        if fault.get("unreadable"):
            raise MathSkillError(f"Nothing was written, to keep what {fault['file']} holds: {fault['message']}")


@dataclass(frozen=True)
class Faults:
    """Single files that an examination found unusable; the library works without them."""

    set_aside: list[dict]  # papers that are out of use, each with the file that is the reason
    problems: list[dict]  # files that are left out as a whole or in part

    @property
    def paper_ids(self) -> set[str]:
        return {paper["document_id"] for paper in self.set_aside}

    def names(self) -> set[tuple]:
        return {(fault.get("document_id"), fault["file"], fault["problem"]) for fault in self.set_aside + self.problems}

    def lacking_cards(self, document_ids: Collection[str]) -> list[dict]:
        """Return the faults of those of these papers that have lost method cards."""
        return [f for f in self.problems if f["problem"] == "cards_missing" and f["document_id"] in document_ids]

    def without(self, files: Collection[str]) -> Faults:
        """Return the faults that are left when these files have been written again."""
        return Faults(self.set_aside, [fault for fault in self.problems if fault["file"] not in files])

    def may_return(self, kind: str, row: dict) -> bool:
        """Whether an index row or a vector belongs to something that is left out until it is repaired."""
        if kind == "radar":
            return any(fault["problem"] in ("radar_unreadable", "radar_missing") for fault in self.problems)
        waiting = self.paper_ids
        if kind == "cards":
            waiting |= {
                fault["document_id"] for fault in self.problems if fault["problem"] in ("cards_unreadable", "cards_missing")
            }
        return row.get("document_id") in waiting

    def issues(self) -> list[str]:
        papers = [f"paper set aside: {p['document_id']}: {p['file']}: {p['message']}" for p in self.set_aside]
        return papers + [f"{p['file']}: {p['message']}" for p in self.problems]


NO_FAULTS = Faults([], [])


@dataclass(frozen=True)
class Damage:
    """What was found wrong with a library, so that not every read has to check it again."""

    reason: str
    state: dict | None
    index_only: bool  # the catalog can be read, only the index does not match it
    free_space: int | None = None  # what was left on the disk if it was too full for a repair


@dataclass(frozen=True)
class Catalog:
    """Everything of a library that can be used, read once, and what cannot."""

    documents: dict[str, dict]
    blocks: dict[str, tuple[dict, dict]]  # each block with its document record
    sections: dict[str, list[dict]]  # by document
    cards: list[dict]
    radar: list[dict]
    owners: dict[str, dict[str, str]]  # the paper of everything that can have a vector, by kind and ID
    vectors: list[tuple[dict, str, list[dict]]]  # of each profile and kind
    faults: Faults

    def current(self, kind: str, vectors: list[dict]) -> list[dict]:
        """Return the vectors of what is there; a change or a missing paper leaves others behind."""
        owners, id_key = self.owners[kind], VECTOR_KINDS[kind].id_key
        return [v for v in vectors if owners.get(v[id_key]) == v.get("document_id", "")]

    def block_rows(self) -> list[dict]:
        by_document: dict[str, list[dict]] = {document_id: [] for document_id in self.documents}
        for document, block in self.blocks.values():
            by_document[document["document_id"]].append(block)
        return [
            row
            for document_id, blocks in by_document.items()
            for row in block_index_rows(self.documents[document_id], self.sections[document_id], blocks)
        ]


class SharedCardId(MathSkillError):
    """Method cards of different documents have the same ID."""


class AlreadyStored(MathSkillError):
    """The library has a paper with exactly this content."""

    def __init__(self, document: dict):
        super().__init__(f"The library already has this paper: {document['document_id']}")
        self.document = document


def _content(document: dict) -> tuple[str, ...]:
    """Return what makes a paper the same as another one, whatever its files are called."""
    return tuple(sorted(file["sha256"] for file in document["files"]))


def own_card_id(card_id: str, document_id: str) -> str:
    """Return the ID a card gets instead of one that a card of another document already has."""
    return f"{card_id[:90]}-{hashlib.sha256(document_id.encode('utf-8')).hexdigest()[:8]}"


def _reads_library(method: Callable) -> Callable:
    """Repeat a read that failed with the library locked: another kernel may have changed it meanwhile."""

    @functools.wraps(method)
    def read(self: KnowledgeBase, *args, **kwargs):
        try:
            return method(self, *args, **kwargs)
        except (DamagedLibrary, InvalidId):
            raise
        except Exception:  # LanceDB raises RustPanic, which is none of the usual ones
            with self.project.lock():
                try:
                    return method(self, *args, **kwargs)
                except Exception as exc:
                    failure = _index_failure(exc)
                    if failure is None:
                        raise
                    # A table is damaged though nothing says that it changed: have the library
                    # examined before its next use, so that it says so until it is rebuilt.
                    self._manifest_state_path().unlink(missing_ok=True)
                    raise DamagedLibrary(f"catalog/index integrity failed; run verify/rebuild ({failure})") from exc

    return read


def _index_failure(exc: Exception) -> str | None:
    """Return what LanceDB said if it could not read a table, without the source paths of its message."""
    text = str(exc)
    if type(exc).__name__ == "RustPanic":
        return "unreadable index table"
    if "lance" not in text.lower():
        return None
    return f"unreadable index table: {text.split(', /', 1)[0].rsplit(': ', 1)[-1][:120]}"


def _is_readable(path: Path) -> bool:
    """Whether all of a file can be read: one on a failing disk can still be opened."""
    try:
        sha256_file(path)
        return True
    except OSError:
        return False


def _summarize(items: list[str], limit: int = 5) -> str:
    """Join the first few items so an error stays readable for a library of thousands."""
    extra = len(items) - limit
    return ", ".join(items[:limit]) + (f" and {extra} more" if extra > 0 else "")


def _is_record(document) -> bool:
    """Whether a document record has what every use of it relies on."""
    return (
        isinstance(document, dict)
        and all(isinstance(document.get(key), str) for key in ("document_id", "work_id", "title", "origin_kind"))
        and type(document.get("block_count")) is int
        and isinstance(document.get("files"), list)
        and all(
            isinstance(record, dict)
            and all(isinstance(record.get(key), str) for key in ("file_id", "relative_path", "sha256"))
            and type(record.get("bytes")) is int
            for record in document["files"]
        )
    )


def _already_ingested(path: Path, document_id: str) -> dict:
    return {"source": str(path), "document_id": document_id, "reason": "already_ingested"}


def _digests(paths: list[Path], should_stop: Callable[[], bool]) -> Iterator[tuple[Path, str | Exception]]:
    """Hash files in parallel but yield them in order; end early once should_stop returns true."""
    pool = ThreadPoolExecutor(max_workers=8)
    try:
        for path, digest in [(path, pool.submit(sha256_file, path)) for path in paths]:
            # A cloud file may first have to be downloaded, which must not delay a cancellation.
            while not should_stop() and not wait([digest], timeout=0.5).done:
                pass
            if should_stop():
                return
            error = digest.exception()
            yield path, digest.result() if error is None else error
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def _table_names(db) -> list[str]:
    if hasattr(db, "list_tables"):
        names: list[str] = []
        page_token = None
        while True:
            listed = db.list_tables(page_token=page_token, limit=1000)
            names.extend(listed.tables if hasattr(listed, "tables") else listed)
            page_token = getattr(listed, "page_token", None)
            if not page_token:
                break
        return names
    return list(db.table_names(limit=None))  # by default LanceDB 0.25 lists only ten


def _create_fts_index(tbl, column: str = "search_tokens") -> None:
    """Create a native BM25 FTS index across LanceDB 0.25.x and 0.41.x."""
    if FTS_CONFIG is not None:
        try:
            tbl.create_index(column, config=FTS_CONFIG, replace=True)
            return
        except (TypeError, ValueError, AttributeError):
            pass
    tbl.create_fts_index(
        column,
        use_tantivy=False,
        with_position=False,
        base_tokenizer="whitespace",
        lower_case=True,
        stem=False,
        remove_stop_words=False,
        ascii_folding=False,
        replace=True,
    )


class _BlockOwnerView:
    """Lightweight mapping view exposing block_id -> {'document_id': doc_id} without parsing block JSONL files."""

    def __init__(self, block_to_doc: dict[str, str]):
        self._block_to_doc = block_to_doc

    def __contains__(self, block_id: object) -> bool:
        return isinstance(block_id, str) and block_id in self._block_to_doc

    def __getitem__(self, block_id: str) -> dict[str, str]:
        return {"document_id": self._block_to_doc[block_id]}


class _LazyBlocks:
    """On-demand per-document block loader backed by a cached block_id -> document_id index."""

    def __init__(self, kb: KnowledgeBase, doc_map: dict[str, dict], block_to_doc: dict[str, str]):
        self._kb = kb
        self._doc_map = doc_map
        self._block_to_doc = block_to_doc
        self._loaded_docs: dict[str, list[dict]] = {}
        self._loaded_blocks: dict[str, tuple[dict, dict]] = {}

    def __contains__(self, block_id: object) -> bool:
        return isinstance(block_id, str) and block_id in self._block_to_doc

    def doc_blocks(self, document_id: str) -> list[dict]:
        if document_id not in self._loaded_docs:
            doc = self._doc_map[document_id]
            blocks = self._kb._read_blocks(document_id)
            self._loaded_docs[document_id] = blocks
            for block in blocks:
                self._loaded_blocks[block["block_id"]] = (doc, block)
        return self._loaded_docs[document_id]

    def get(self, block_id: str) -> tuple[dict, dict] | None:
        doc_id = self._block_to_doc.get(block_id)
        if doc_id is None or doc_id not in self._doc_map:
            return None
        if block_id not in self._loaded_blocks:
            self.doc_blocks(doc_id)
        return self._loaded_blocks.get(block_id)

    def __getitem__(self, block_id: str) -> tuple[dict, dict]:
        item = self.get(block_id)
        if item is None:
            raise KeyError(block_id)
        return item

    def first_block(self, document_id: str) -> dict:
        return self.doc_blocks(document_id)[0]

    def values(self, document_id: str | None = None) -> Iterator[tuple[dict, dict]]:
        doc_ids = [document_id] if document_id is not None else list(self._doc_map)
        for did in doc_ids:
            if did in self._doc_map:
                doc = self._doc_map[did]
                for block in self.doc_blocks(did):
                    yield (doc, block)


class KnowledgeBase:
    def __init__(self, project):
        self.project = project
        self.root = project.root
        self._state_lock = threading.RLock()
        self._damage: Damage | None = None
        self._examined: tuple[tuple[int, int] | None, Faults] | None = None
        self._in_doubt = False  # a file cannot be read any more, though nothing says that it changed
        self._block_doc_index: tuple[tuple[tuple[int, int] | None, frozenset[str]], dict[str, str]] | None = None

    def _documents(self):
        return self.project.path("catalog/documents")

    def _blocks(self):
        return self.project.path("catalog/blocks")

    def _sections_dir(self):
        return self.project.path("catalog/sections")

    def _conventions_dir(self):
        return self.project.path("catalog/conventions")

    def _cards_dir(self):
        return self.project.path("catalog/method-cards")

    def _radar_file(self):
        return self.project.path("catalog/radar/entries.jsonl")

    def _index(self):
        return self.project.path("data/lancedb")

    def _doc(self, document_id):
        validate_id(document_id)
        return self.project.path("catalog/documents/" + document_id + ".json")

    def _block_file(self, document_id):
        validate_id(document_id)
        return self.project.path("catalog/blocks/" + document_id + ".jsonl")

    def _section_file(self, document_id):
        validate_id(document_id)
        return self.project.path("catalog/sections/" + document_id + ".jsonl")

    def _convention_file(self, document_id):
        validate_id(document_id)
        return self.project.path("catalog/conventions/" + document_id + ".json")

    def _card_file(self, document_id):
        validate_id(document_id)
        return self.project.path("catalog/method-cards/" + document_id + ".jsonl")

    def _snapshot(self, document_id):
        validate_id(document_id)
        return self.project.path("sources/" + document_id)

    def _read_blocks(self, document_id):
        path = self._block_file(document_id)
        if not path.is_file():
            raise MathSkillError(f"missing block catalog for {document_id}")
        return self._read_sound_file(lambda: read_jsonl(path))

    def _read_sound_file(self, read: Callable[[], list]) -> list:
        """Read a file that the last examination found sound, or have the library examined before its next use."""
        try:
            return read()
        except MathSkillError:
            with self._state_lock:
                self._in_doubt = True
            raise

    def _invalidate_block_index(self) -> None:
        with self._state_lock:
            self._block_doc_index = None

    def _block_doc_map(self, doc_map: dict[str, dict]) -> dict[str, str]:
        """Return cached block_id -> document_id mapping for active documents without full JSONL re-parsing."""
        version = (self._saved_state_version(), frozenset(doc_map))
        with self._state_lock:
            cached = self._block_doc_index
            if cached is not None and cached[0] == version:
                return cached[1]
        mapping: dict[str, str] | None = None
        if not doc_map:
            mapping = {}
        elif self._is_current():
            try:
                db = self._db()
                if "blocks" in _table_names(db):
                    rows = self._table_rows(db, "blocks", ["block_id", "document_id"])
                    candidate = {
                        row["block_id"]: row["document_id"]
                        for row in rows
                        if row["document_id"] in doc_map
                    }
                    expected_count = sum(int(d.get("block_count", 0)) for d in doc_map.values())
                    if len(candidate) == expected_count:
                        mapping = candidate
            except Exception:
                mapping = None
        if mapping is None:
            mapping = {
                b["block_id"]: did
                for did in doc_map
                for b in self._read_blocks(did)
            }
        with self._state_lock:
            self._block_doc_index = (version, mapping)
        return mapping

    def _lazy_blocks(
        self, documents: list[dict] | None = None, *, document_id: str | None = None
    ) -> _LazyBlocks:
        docs = self.list_documents() if documents is None else documents
        doc_map = {d["document_id"]: d for d in docs}
        if document_id is not None:
            if document_id not in doc_map:
                return _LazyBlocks(self, {}, {})
            single_doc = doc_map[document_id]
            single_blocks = self._read_blocks(document_id)
            lazy = _LazyBlocks(
                self,
                {document_id: single_doc},
                {b["block_id"]: document_id for b in single_blocks},
            )
            lazy._loaded_docs[document_id] = single_blocks
            for b in single_blocks:
                lazy._loaded_blocks[b["block_id"]] = (single_doc, b)
            return lazy
        return _LazyBlocks(self, doc_map, self._block_doc_map(doc_map))

    @staticmethod
    def _write_jsonl_atomic(path: Path, rows: list[dict]) -> None:
        path.parent.mkdir(exist_ok=True)
        fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                for row in rows:
                    handle.write(jsonl_line(row))
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp, path)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)

    def _all(self):
        return list(self._blocks_by_id(self.list_documents()).values())

    def _blocks_by_id(self, documents: list[dict]) -> dict[str, tuple[dict, dict]]:
        """Return every block of the documents, each with its document record."""
        return {b["block_id"]: (d, b) for d in documents for b in self._read_blocks(d["document_id"])}

    def list_documents(self):
        """Return the records of the papers in use: not of those that are set aside."""
        documents, unusable, _ = self._read_records()
        self._leave_out(unusable)
        set_aside = self._faults().paper_ids
        return [d for d in documents if d["document_id"] not in set_aside]

    def _read_records(self) -> tuple[list[dict], list[dict], list[dict]]:
        """Read catalog/documents: the records, the papers whose record is unusable, and stray files."""
        documents: list[dict] = []
        unusable: list[dict] = []
        strays: list[dict] = []
        if not self._documents().exists():
            self.project.require_folder()
            return documents, unusable, strays
        for candidate in sorted(self._documents().glob("*.json")):
            file = "catalog/documents/" + candidate.name
            try:
                validate_id(candidate.stem)
            except MathSkillError:
                strays.append(_fault("stray_file", file))
                continue
            path = self.project.path(file, must_exist=True)
            if path.is_symlink():
                raise MathSkillError("invalid document catalog path")
            try:
                document = read_json(path)
            except MathSkillError as exc:
                unusable.append(_unreadable("record_unreadable", file, candidate.stem, exc))
                continue
            keys = ("schema_version", "extractor_version")
            versions = [document.get(key) for key in keys] if isinstance(document, dict) else [None, None]
            if None not in versions and versions != [1, EXTRACTOR_VERSION]:
                raise MathSkillError("unsupported or malformed document catalog; explicit migration required")
            if None in versions or not _is_record(document):
                unusable.append(_fault("record_unreadable", file, candidate.stem, "it is incomplete"))
            elif document["document_id"] != candidate.stem:
                strays.append(_fault("stray_file", file))
            else:
                documents.append(document)
        return documents, unusable, strays

    def _faults(self) -> Faults:
        """Return the single files that the last examination of the library found unusable."""
        saved_state = self._saved_state_version()
        with self._state_lock:
            if self._examined is None or self._examined[0] != saved_state:
                saved = self._saved_library_state() or {}
                self._examined = (saved_state, Faults(saved.get("set_aside", []), saved.get("problems", [])))
            return self._examined[1]

    def _leave_out(self, faults: list[dict]) -> None:
        """Have the library examined before its next use if no examination has named what a read leaves out."""
        if not faults:
            return
        known = self._faults().names()
        if not Faults([], faults).names() <= known:
            with self._state_lock:
                self._in_doubt = True

    def _note_faults(self, faults: Faults) -> None:
        """Keep what an examination found until the saved state changes: it cannot always be saved."""
        version = self._saved_state_version()
        with self._state_lock:
            self._examined = (version, faults)

    def _note_whole(self, *files: Path) -> None:
        """Note that files were written again as a whole, which ends what was wrong with them."""
        with self._state_lock:
            self._note_faults(self._faults().without({self._relative(file) for file in files}))

    def _saved_state_version(self) -> tuple[int, int] | None:
        try:
            saved = self._manifest_state_path().stat()
        except OSError:
            return None
        return (saved.st_mtime_ns, saved.st_size)

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def _taken_ids(self) -> set[str]:
        """Return every ID that names a paper or files of one, whether it is in use or not."""
        taken: set[str] = set()
        for folder in ("catalog/documents", "catalog/blocks", "sources"):
            entries = self.project.path(folder).glob("*")
            taken.update(entry.name if folder == "sources" else entry.stem for entry in entries)
        return taken

    def _keep_copy(self, path: Path) -> str:
        """Copy a damaged file to where such files are kept; return the place of the copy.

        The file itself stays until another takes its place at once, so that a kill in between
        does not lose what of it can be used. A folder in the place of a file has to make room.
        """
        folder = self.project.path("catalog/damaged") / path.parent.relative_to(self.root).name
        self.project.make_folder(folder)
        target = folder / path.name
        number = 1
        while target.exists():
            if path.is_file() and target.is_file() and filecmp.cmp(path, target, shallow=False):
                return self._relative(target)  # of a repair that was cut short
            number += 1
            target = folder / f"{path.stem}-{number}{path.suffix}"
        if path.is_dir():
            os.replace(path, target)
            return self._relative(target)
        fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=folder)
        try:
            with os.fdopen(fd, "wb") as copy, path.open("rb") as damaged:
                shutil.copyfileobj(damaged, copy)
                copy.flush()
                os.fsync(copy.fileno())
            os.replace(temp, target)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)
        return self._relative(target)

    @_reads_library
    def list_blocks(self, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        self._assert_ready(needs_index=False)
        if document_id is not None:
            docs = {d["document_id"]: d for d in self.list_documents()}
            if document_id not in docs:
                return []
            doc = docs[document_id]
            return [self._hit(doc, b, "catalog") for b in self._read_blocks(document_id)]
        return [
            self._hit(d, b, "catalog")
            for d, b in self._all()
        ]

    def _input_files(
        self,
        source,
        *,
        allow_external_source: bool = False,
        allowed_external_roots: Collection[str | Path] | None = None,
    ):
        raw = Path(source).expanduser()
        if allow_external_source:
            if not raw.exists() or raw.is_symlink():
                raise MathSkillError("source does not exist or is a symbolic link")
            path = raw.resolve(strict=True)
            if allowed_external_roots is not None and not path.is_relative_to(self.root):
                authorized: list[Path] = []
                for root in allowed_external_roots:
                    if isinstance(root, (str, Path)) and str(root).strip():
                        with suppress(OSError):
                            authorized.append(Path(root).expanduser().resolve())
                if not any(path == root or root in path.parents for root in authorized):
                    raise MathSkillError(
                        "source path is outside project and not under any allowed_external_roots; "
                        "authorize the folder first"
                    )
        else:
            if raw.is_absolute():
                # self.root is resolved, but the caller may name the project through a link
                # (on macOS /var and /tmp are links into /private).
                located = raw if raw.is_relative_to(self.root) else raw.resolve()
                try:
                    raw = located.relative_to(self.root)
                except ValueError as exc:
                    raise MathSkillError("source is outside project") from exc
            path = self.project.path(raw, must_exist=True)
            if not path.exists() or path.is_symlink():
                raise MathSkillError("source does not exist or is a symbolic link")
        if (
            path == self.root
            or path in self.root.parents
            or any(
                path == self.project.path(part) or self.project.path(part) in path.parents
                for part in ("sources", "catalog", "data", "runs")
            )
        ):
            raise MathSkillError("source directory contains project output")
        if not path.is_file() and not path.is_dir():
            raise MathSkillError("source must be a regular file or directory")
        if path.is_file():
            if path.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
                raise MathSkillError("unsupported source file")
            if not path.stat().st_size:
                raise MathSkillError("The file is empty")
            return path, [path]
        files = []

        def refuse(exc: OSError) -> None:
            raise MathSkillError(f"cannot read {exc.filename}: {why_unreadable(exc)}") from exc

        for parent, dirs, names in os.walk(path, followlinks=False, onerror=refuse):
            for name in dirs + names:
                entry = Path(parent) / name
                if entry.is_symlink() or (entry.is_dir() and os.path.realpath(entry) != str(entry.absolute())):
                    raise MathSkillError(f"linked source path is not allowed: {entry}")
            dirs[:] = [d for d in dirs if wanted(Path(d))]
            files.extend(Path(parent) / n for n in names if wanted(Path(n)))
        if not files:
            raise MathSkillError("source package has no usable files")
        for file in files:
            try:
                require_readable(file)
            except MathSkillError as exc:
                raise MathSkillError(f"cannot read {file}: {exc}") from exc
        return path, sorted(files)

    def content_of(
        self,
        source,
        *,
        allow_external_source: bool = False,
        allowed_external_roots: Collection[str | Path] | None = None,
    ) -> tuple[str, ...]:
        """Return what tells a paper from others; a file that has to be downloaded first takes long."""
        files = self._input_files(
            source,
            allow_external_source=allow_external_source,
            allowed_external_roots=allowed_external_roots,
        )[1]
        return tuple(sorted(sha256_file(file) for file in files))

    def place_for(
        self,
        source,
        content: tuple[str, ...],
        document_id: str | None = None,
        *,
        allow_external_source: bool = False,
        allowed_external_roots: Collection[str | Path] | None = None,
    ) -> tuple[str, dict | None]:
        """Return the ID for a paper that is to be imported.

        This is the ID of the paper in use that has exactly this content, with its record, so that
        nothing is stored twice; otherwise the ID asked for, or one that nothing in the library has.
        """
        path, _ = self._input_files(
            source,
            allow_external_source=allow_external_source,
            allowed_external_roots=allowed_external_roots,
        )
        for document in self.list_documents():
            if _content(document) == content:
                return document["document_id"], document
        return document_id or safe_document_id_for_path(path, self._taken_ids()), None

    def ingest(
        self,
        source,
        document_id,
        title=None,
        origin_kind="literature",
        *,
        work_id=None,
        version_label=None,
        relations=None,
        doc_role=None,
        rebuild_index=True,
        allow_external_source: bool = False,
        allowed_external_roots: Collection[str | Path] | None = None,
        auto_extract_cards: bool = False,
        control: TaskControl = TaskControl(),
    ):
        """Import a file or folder as one document; call refresh_search_index() after the last one."""
        validate_id(document_id)
        if work_id is not None:
            validate_id(work_id)
        if version_label is not None and (not isinstance(version_label, str) or not version_label.strip()):
            raise MathSkillError("version_label must be nonempty text")
        if doc_role is not None and doc_role not in DOC_ROLES:
            raise MathSkillError(f"doc_role must be one of {sorted(DOC_ROLES)}")
        if relations is not None:
            if not isinstance(relations, list) or any(
                not isinstance(item, dict)
                or set(item) != {"type", "target_document_id"}
                or not isinstance(item["type"], str)
                or not item["type"].strip()
                for item in relations
            ):
                raise MathSkillError("relations must contain type and target_document_id")
            for item in relations:
                validate_id(item["target_document_id"])
        if origin_kind not in {"literature", "user_derivation", "ai_draft"}:
            raise MathSkillError("invalid origin_kind")
        source_path, files = self._input_files(
            source,
            allow_external_source=allow_external_source,
            allowed_external_roots=allowed_external_roots,
        )
        if source_path.is_file():
            relpaths = [portable_relpath(Path(source_path.name))]
        else:
            relpaths = [portable_relpath(f.relative_to(source_path)) for f in files]
        manifest = [(rel.as_posix(), sha256_file(f), f.stat().st_size) for rel, f in zip(relpaths, files)]
        if len({row[0].casefold() for row in manifest}) != len(manifest):
            raise MathSkillError("duplicate input paths")
        identity = {
            "work_id": work_id,
            "version_label": version_label,
            "relations": relations,
            "origin_kind": origin_kind,
            "title": title,
            "doc_role": None if doc_role == "auto" else doc_role,
        }
        existing = control.run_exclusive(lambda: self._existing_import(document_id, manifest, identity))
        if existing is not None:
            if auto_extract_cards and not self._card_file(document_id).is_file():
                self.extract_method_cards(document_id, control=control)
            return existing
        with self._staging() as stage:
            request = self._preparation_request(
                document_id,
                stage=stage,
                files=list(zip(files, manifest)),
                title=title or source_path.stem,
                origin_kind=origin_kind,
                work_id=work_id,
                version_label=version_label,
                relations=relations,
                doc_role=doc_role,
                extract_cards=auto_extract_cards,
            )
            prepared = self._prepare(request, control)

            def publish() -> None:
                control.raise_if_stopped()
                with self._writing():
                    failures = self._publish_locked([(prepared, stage)], update_index=rebuild_index)
                if failures:
                    raise failures[document_id]

            control.run_exclusive(publish)
        return prepared["document"]

    def _existing_import(self, document_id: str, manifest: list[tuple], identity: dict) -> dict | None:
        """Return the stored document if this exact import was done before; refuse a conflict."""
        with self._writing():
            if not self._doc(document_id).exists():
                self._require_unused_paths(document_id)
                return None
            current = read_json(self._doc(document_id))
            stored = [
                (
                    Path(f["relative_path"]).relative_to(Path("sources") / document_id).as_posix(),
                    f["sha256"],
                    f["bytes"],
                )
                for f in current["files"]
            ]
            if stored != manifest:
                raise MathSkillError("document_id already identifies different bytes; choose a new version ID")
            if not self._document_integrity(current):
                return None  # publishing it puts its source files back
            if any(value is not None and value != current.get(key) for key, value in identity.items()):
                raise MathSkillError("document_id already has different metadata")
            return current

    @staticmethod
    def _prepare(request: dict, control: TaskControl) -> dict:
        """Prepare one document; PDF parsers get a process of their own, since they can hang."""
        if not any(item["path"].lower().endswith(".pdf") for item in request["files"]):
            return prepare_document(request)
        for _, outcome in run_in_workers({request["document_id"]: request}, control.should_stop):
            if isinstance(outcome, Exception):
                raise outcome
            return outcome
        raise TaskCancelled("cancelled")

    def _preparation_request(
        self,
        document_id: str,
        *,
        stage: Path,
        files: list[tuple[Path, tuple[str, str, int]]],
        title: str,
        origin_kind: str,
        doc_role: str | None,
        extract_cards: bool,
        work_id: str | None = None,
        version_label: str | None = None,
        relations: list[dict] | None = None,
    ) -> dict:
        return {
            "action": "prepare",
            "library": str(self.root),
            "stage": str(stage),
            "document_id": document_id,
            "files": [
                {"source": str(source), "path": name, "sha256": digest, "bytes": size}
                for source, (name, digest, size) in files
            ],
            "title": title,
            "origin_kind": origin_kind,
            "work_id": work_id,
            "version_label": version_label,
            "relations": relations,
            "doc_role": doc_role,
            "extract_cards": extract_cards,
        }

    @contextmanager
    def _staging(self) -> Iterator[Path]:
        """Yield a private directory on the library's volume, so publishing is a rename."""
        for abandoned in self.project.path("data").glob("staging-*"):
            try:
                last_used = abandoned.stat().st_mtime
            except FileNotFoundError:  # another import has just finished
                continue
            if time.time() - last_used > ABANDONED_STAGING_SECONDS:
                shutil.rmtree(abandoned, ignore_errors=True)
        stage = self.project.path("data/staging-" + uuid.uuid4().hex[:8])
        with self._naming_the_folder():
            self.project.make_folder(stage)
            try:
                yield stage
            finally:
                shutil.rmtree(stage, ignore_errors=True)

    def _require_unused_paths(self, document_id: str) -> None:
        snapshot = self._snapshot(document_id)
        if snapshot.exists() or snapshot.is_symlink():
            raise MathSkillError("snapshot path already exists without a catalog record")
        if self._block_file(document_id).exists() or self._block_file(document_id).is_symlink():
            raise MathSkillError("block catalog path already exists without a document record")

    def _unfinished_write_file(self) -> Path:
        return self.project.path("data/unfinished-write.json")

    def _mark_unfinished_write(self, document_ids: Collection[str] = (), *, replaces_tables: bool = False) -> None:
        """Have the next user of the library finish this write if it is cut short."""
        self._require_library()
        note = {"document_ids": list(document_ids), "replaces_tables": replaces_tables}
        atomic_json(self._unfinished_write_file(), note)

    def _clear_unfinished_write(self) -> None:
        self._unfinished_write_file().unlink(missing_ok=True)

    def _bring_index_up_to_date(self) -> None:
        if not self._fast_manifest_matches():
            self._rebuild_locked()

    @contextmanager
    def _changing_catalog(self) -> Iterator[None]:
        """Change catalog files, and the index to match, as one step of an index that was up to date."""
        self._mark_unfinished_write()
        yield
        self._invalidate_block_index()
        self._write_manifest_state()
        self._clear_unfinished_write()

    def _publish_locked(
        self, prepared: list[tuple[dict, Path]], *, update_index: bool = True
    ) -> dict[str, Exception]:
        """Publish prepared documents and their index rows; return the ones left out, and why."""
        if update_index:
            self._bring_index_up_to_date()
        stored = {_content(document): document for document in self.list_documents()}
        without_source = self._papers_without_source()
        unreadable = self._papers_that_cannot_be_opened()
        self._mark_unfinished_write([item["document"]["document_id"] for item, _ in prepared])
        failures: dict[str, Exception] = {}
        published: list[dict] = []
        brought_back = False
        for item, stage in prepared:
            try:
                content = _content(item["document"])
                if content in unreadable:
                    raise MathSkillError(unreadable[content])
                if content in without_source:
                    self._put_source_back(without_source[content], item, stage)
                    stored[content] = without_source.pop(content)
                    brought_back = True
                if content in stored:  # perhaps by another import since this one began
                    raise AlreadyStored(stored[content])
                self._publish_document(item, stage)
                published.append(item)
            except Exception as exc:
                failures[item["document"]["document_id"]] = exc
        if update_index and brought_back:
            self._rebuild_locked()
        elif update_index:
            try:
                self._append_rows("blocks", [row for item in published for row in item["block_rows"]])
                self._append_rows("method_cards", [row for item in published for row in item["card_rows"]])
            except Exception:
                for item in published:
                    self._remove_document_files(item["document"]["document_id"])
                raise
            self._write_manifest_state()
        self._invalidate_block_index()
        self._clear_unfinished_write()
        return failures

    def _papers_that_cannot_be_opened(self) -> dict[tuple[str, ...], str]:
        """Return by their content what to say of papers that would be stored twice as soon as their files open again."""
        return {
            _content(read_json(self._doc(paper["document_id"]))): f"The library has this paper as {paper['document_id']}: "
            f"{paper['message']}; {paper['advice']}"
            for paper in self._faults().set_aside
            if paper["problem"] in ("source_unreadable", "blocks_unreadable") and paper.get("unreadable")
        }

    def _papers_without_source(self) -> dict[tuple[str, ...], dict]:
        """Return the papers that are set aside because a source file is missing or changed, by their content."""
        records = [
            read_json(self._doc(paper["document_id"]))
            for paper in self._faults().set_aside
            if paper["problem"] in ("source_missing", "source_changed")
        ]
        return {_content(document): document for document in records}

    def bring_back(self, content: Collection[str], control: TaskControl = TaskControl()) -> bool:
        """Repair the papers that are set aside if one of them has such a file, which would be stored twice."""

        def index() -> set[str]:
            with self._writing():
                self._bring_index_up_to_date()  # which also notices what has been damaged since
            return self._files_of_broken_papers()

        if control.run_exclusive(index).isdisjoint(content):
            return False
        self._repair_papers([], control)
        control.run_exclusive(index)
        return True

    def _files_of_broken_papers(self) -> set[str]:
        """Return the digests of the files of papers that are set aside though a rebuild can repair them."""
        digests: set[str] = set()
        for paper in self._faults().set_aside:
            if paper["problem"].startswith(("record_", "blocks_")) and not paper.get("unreadable"):
                for file in self._snapshot(paper["document_id"]).rglob("*"):
                    if file.is_file() and not file.name.startswith("."):
                        with suppress(OSError):
                            digests.add(sha256_file(file))
        return digests

    def _put_source_back(self, document: dict, prepared: dict, stage: Path) -> None:
        """Give a paper that is set aside its source files again, from an import of the same files."""
        staged: dict[str, list[Path]] = {}
        for file in prepared["document"]["files"]:
            staged.setdefault(file["sha256"], []).append(stage / prepared["staged_files"][file["relative_path"]])
        for file in document["files"]:
            target = self.project.path(file["relative_path"])
            if target.exists():
                if target.is_file() and sha256_file(target) == file["sha256"]:
                    continue
                self._keep_copy(target)
            self.project.make_folder(target.parent)
            os.replace(staged[file["sha256"]].pop(), target)

    def _publish_document(self, prepared: dict, stage: Path) -> None:
        document = prepared["document"]
        document_id = document["document_id"]
        if self._doc(document_id).exists():
            raise MathSkillError("document_id was taken by another import")
        self._require_unused_paths(document_id)
        try:
            # The immutable bytes are committed before any citation-bearing metadata, and the
            # document record last: a document that is listed is complete.
            for relative_path, staged_name in prepared["staged_files"].items():
                target = self.project.path(relative_path)
                self.project.make_folder(target.parent)
                (stage / staged_name).rename(target)
            self._write_jsonl_atomic(self._block_file(document_id), prepared["blocks"])
            self._write_jsonl_atomic(self._section_file(document_id), prepared["sections"])
            atomic_json(self._convention_file(document_id), prepared["conventions"])
            if prepared["cards"]:
                self._write_jsonl_atomic(self._card_file(document_id), prepared["cards"])
            atomic_json(self._doc(document_id), document)
            if self._damaged_documents([document]):
                raise MathSkillError("document could not be read back after import")
        except Exception:
            self._remove_document_files(document_id)
            raise

    def _remove_document_files(self, document_id: str) -> None:
        """Undo one unfinished import; never call this for a document that was listed before."""
        try:
            for path in (
                self._doc(document_id),
                self._block_file(document_id),
                self._section_file(document_id),
                self._convention_file(document_id),
                self._card_file(document_id),
            ):
                path.unlink(missing_ok=True)
        finally:
            shutil.rmtree(self._snapshot(document_id), ignore_errors=True)

    @contextmanager
    def _writing(self) -> Iterator[None]:
        """Hold the library lock, after finishing a write that was cut short before."""
        with self._naming_the_folder(), self.project.lock():
            if self._undo_unfinished_imports():
                self._rebuild_locked()
            yield

    @contextmanager
    def _naming_the_folder(self) -> Iterator[None]:
        """Say in a sentence, with its folder, that the library could not be written, or is not there."""
        try:
            yield
            self._require_library()
        except Exception as exc:
            self._require_library()
            if not isinstance(exc, (OSError, RuntimeError)):
                raise
            text = str(exc)
            # LanceDB reports the system's refusal as text, between the paths of its sources.
            in_library = isinstance(exc, OSError) and str(exc.filename or "").startswith(str(self.root))
            is_full = getattr(exc, "errno", None) == errno.ENOSPC  # which names no file if it is open already
            if not in_library and not is_full and "lance" not in text.lower():
                raise
            if is_full or "No space left on device" in text:
                reason = "No space left on device"
            elif isinstance(exc, PermissionError) or "Permission denied" in text or "Read-only file system" in text:
                reason = "Permission denied"
            elif "Operation not supported" in text:  # what LanceDB needs of a disk, ExFAT does not have
                reason = "Operation not supported"
            else:
                raise
            raise self.project.cannot_write(reason) from exc

    def _require_library(self) -> None:
        """Refuse to go on if the folder was moved away, so that the library does not come back empty."""
        if self.project.path("mathskill.json").exists() or self.project.path("catalog").exists():
            return
        index = self._index()
        if index.exists():
            # LanceDB makes every folder that it writes to; this is what it made at the old place.
            shutil.rmtree(index, ignore_errors=True)
            for folder in (index.parent, self.root):
                with suppress(OSError):  # there is something else in it
                    folder.rmdir()
        raise MathSkillError(f"The library folder does not exist: {self.root}")

    def _undo_unfinished_imports(self) -> bool:
        """Remove papers whose import was cut short; return whether the index needs a rebuild."""
        unfinished = self._unfinished_write_file()
        if not unfinished.exists():
            return False
        try:
            write = read_json(unfinished)
            document_ids = write["document_ids"]
        except (MathSkillError, KeyError, TypeError):
            # The marker itself is damaged: the rebuild names what an import left behind.
            write, document_ids = {}, []
        for document_id in document_ids:
            if not self._doc(document_id).exists():
                self._remove_document_files(document_id)
        if not write.get("replaces_tables", True) and self._fast_manifest_matches():
            self._clear_unfinished_write()  # it had not changed anything yet, or all of it is undone
            return False
        return True

    def _append_rows(self, table_name: str, rows: list[dict]) -> None:
        db = self._db()
        if table_name not in _table_names(db):
            self._write_projection(table_name, rows)
        elif rows:
            db.open_table(table_name).add(rows)

    def _write_projection(self, table_name: str, rows: list[dict]) -> None:
        """Replace one rebuildable table and its full-text index."""
        with self._replacing_index(table_name):
            if rows:
                table = self._replace_table(table_name, rows)
                _create_fts_index(table, "search_tokens")
                self._optimize(table)
            else:
                self._delete_table(table_name)

    def _replace_table(self, table_name: str, rows: list[dict]):
        try:
            return self._db().create_table(table_name, data=rows, mode="overwrite")
        except Exception:
            # LanceDB reads a table before it overwrites it, and cannot if the table is damaged.
            self._delete_table(table_name)
            return self._db().create_table(table_name, data=rows)

    def _delete_table(self, table_name: str) -> None:
        folder = self._index() / f"{table_name}.lance"
        if folder.exists():
            shutil.rmtree(folder)

    def _delete_from_projection(self, table_name: str, where_expr: str) -> None:
        """Delete matching rows from a rebuildable LanceDB table, removing the table if empty."""
        db = self._db()
        if table_name not in _table_names(db):
            return
        with self._replacing_index(table_name):
            table = db.open_table(table_name)
            table.delete(where_expr)
            if table.count_rows() == 0:
                self._delete_table(table_name)
            else:
                self._optimize(table)

    def delete_document(self, document_id: str) -> dict:
        """Delete a document, its blocks, sections, conventions, method cards, snapshot, vectors, and index rows."""
        validate_id(document_id)
        with self._writing():
            self._bring_index_up_to_date()
            doc_path = self._doc(document_id)
            faults = self._faults()
            exists_in_faults = document_id in faults.paper_ids
            if not doc_path.exists() and not exists_in_faults:
                raise MathSkillError(f"Unknown document_id: {document_id}")

            block_ids: set[str] = set()
            if self._block_file(document_id).is_file():
                with suppress(MathSkillError):
                    block_ids = {
                        b["block_id"]
                        for b in read_jsonl(self._block_file(document_id))
                        if isinstance(b, dict) and isinstance(b.get("block_id"), str)
                    }
            card_ids: set[str] = set()
            if self._card_file(document_id).is_file():
                with suppress(MathSkillError):
                    raw_cards, _ = read_jsonl_lines(self._card_file(document_id))
                    card_ids = {
                        c["card_id"]
                        for c in raw_cards
                        if isinstance(c, dict) and isinstance(c.get("card_id"), str)
                    }

            for kind, id_set in (("blocks", block_ids), ("cards", card_ids)):
                for item_id, owner in self._vector_owners(kind).items():
                    if owner == document_id:
                        id_set.add(item_id)

            remaining_faults = Faults(
                [p for p in faults.set_aside if p.get("document_id") != document_id],
                [p for p in faults.problems if p.get("document_id") != document_id],
            )

            self._mark_unfinished_write()
            self._drop_vectors("blocks", block_ids)
            self._drop_vectors("cards", card_ids)
            self._remove_document_files(document_id)
            self._delete_from_projection("blocks", f"document_id = '{document_id}'")
            self._delete_from_projection("method_cards", f"document_id = '{document_id}'")
            self._invalidate_block_index()
            self._write_manifest_state(remaining_faults)
            self._clear_unfinished_write()
            return {
                "ok": True,
                "deleted": True,
                "document_id": document_id,
                "removed_blocks": len(block_ids),
                "removed_cards": len(card_ids),
            }

    def refresh_search_index(self, should_stop: Callable[[], bool] = lambda: False) -> None:
        """Merge the papers added since the last time into the full-text index.

        They are found without this, but LanceDB ranks them too high until then. It takes seconds in
        a large library; others can read it and add papers meanwhile.
        """
        for table_name in ("blocks", "method_cards"):
            if should_stop() or table_name not in _table_names(self._db()):
                continue
            with self._naming_the_folder(), self._replacing_index(table_name):
                try:
                    table = self._db().open_table(table_name)
                    index = table.index_stats("search_tokens_idx")
                    if index is not None and index.num_unindexed_rows:
                        self._optimize(table)
                except Exception as exc:  # a damaged table; reading it says so
                    print(f"could not refresh {table_name}: {exc}", file=sys.stderr)

    def _replacing_index(self, table_name: str) -> AbstractContextManager[None]:
        """Keep a table from being merged and replaced at once; adding rows meanwhile is safe."""
        self._require_library()
        return self.project.lock(f"data/.{table_name}.lock")

    @staticmethod
    def _optimize(table) -> None:
        """Merge added rows into the index of a table while keeping recent snapshots safe for concurrent readers."""
        try:
            table.optimize(cleanup_older_than=timedelta(minutes=5))
        except Exception as exc:  # the rows are stored; only ranking and disk space suffer
            print(f"could not optimize {table.name}: {exc}", file=sys.stderr)

    def batch_ingest(
        self,
        sources: list[str | Path],
        *,
        doc_role: str = "auto",
        origin_kind: str = "literature",
        allow_external_source: bool = True,
        allowed_external_roots: Collection[str | Path] | None = None,
        auto_extract_cards: bool = True,
        control: TaskControl = TaskControl(),
    ) -> dict:
        """Import files or folders, skipping papers the library already has.

        Papers are extracted in parallel and published in groups, so an import that is cancelled
        or cut short keeps what it has finished, and running it again continues from there.
        """
        if not isinstance(sources, list) or not sources:
            raise MathSkillError("sources must be a non-empty list of file or directory paths")
        if origin_kind not in {"literature", "user_derivation", "ai_draft"}:
            raise MathSkillError("invalid origin_kind")
        if doc_role not in DOC_ROLES:
            raise MathSkillError(f"doc_role must be one of {sorted(DOC_ROLES)}")

        if allowed_external_roots is not None:
            authorized: list[Path] = []
            for root in allowed_external_roots:
                if isinstance(root, (str, Path)) and str(root).strip():
                    with suppress(OSError):
                        authorized.append(Path(root).expanduser().resolve())
            for raw_src in sources:
                p = Path(str(raw_src)).expanduser()
                if p.exists() and not p.is_symlink():
                    resolved_src = p.resolve(strict=True)
                    if not resolved_src.is_relative_to(self.root) and not any(
                        resolved_src == root or root in resolved_src.parents for root in authorized
                    ):
                        raise MathSkillError(
                            "source path is outside project and not under any allowed_external_roots; "
                            "authorize the folder first"
                        )

        discovered, failed, left_out = self._discover_sources(sources)
        ingested: list[dict] = []
        skipped: list[dict] = []
        duplicates: list[dict] = []
        progress = {"phase": "scanning", "total": len(discovered), "done": 0}

        def report() -> None:
            control.on_progress(
                {**progress, "ingested": len(ingested), "skipped": len(skipped), "failed": len(failed)}
            )

        def ids_by_digest() -> dict[str, str]:
            documents = self.list_documents()
            return {d["files"][0]["sha256"]: d["document_id"] for d in documents if len(d.get("files") or []) == 1}

        with self._writing():
            # Also how a stale index gets repaired: import the same folder again.
            self._bring_index_up_to_date()
            id_by_digest = ids_by_digest()
            used_ids = self._taken_ids()
        broken = self._files_of_broken_papers()
        with self._staging() as staging:
            # Name every paper first: they finish in any order, and their IDs must not depend on it.
            requests: dict[str, dict] = {}
            paths_by_id: dict[str, list[Path]] = {}
            stages: dict[str, Path] = {}
            for path, digest in _digests(discovered, control.should_stop):
                try:
                    if isinstance(digest, Exception):
                        raise digest
                    self._input_files(
                        path,
                        allow_external_source=allow_external_source,
                        allowed_external_roots=allowed_external_roots,
                    )
                    if digest in broken and self.bring_back([digest], control):
                        broken = set()
                        id_by_digest = ids_by_digest() | id_by_digest
                    document_id = id_by_digest.get(digest)
                    if document_id in paths_by_id:
                        paths_by_id[document_id].append(path)
                    elif document_id is not None:
                        skipped.append(_already_ingested(path, document_id))
                        progress["done"] += 1
                    else:
                        document_id = safe_document_id_for_path(path, used_ids, content_sha256=digest)
                        name = portable_relpath(Path(path.name)).as_posix()
                        stages[document_id] = staging / str(len(stages))
                        requests[document_id] = self._preparation_request(
                            document_id,
                            stage=stages[document_id],
                            files=[(path, (name, digest, path.stat().st_size))],
                            title=path.stem,
                            origin_kind=origin_kind,
                            doc_role=doc_role,
                            extract_cards=auto_extract_cards,
                        )
                        used_ids.add(document_id)
                        id_by_digest[digest] = document_id
                        paths_by_id[document_id] = [path]
                except Exception as exc:
                    failed.append({"source": str(path), "error": why_unreadable(exc)})
                    progress["done"] += 1
                report()

            def settle(document_id: str, outcome: dict | Exception) -> None:
                """Record what became of a paper and of the copies of it in this import."""
                first, *copies = paths_by_id[document_id]
                if isinstance(outcome, AlreadyStored):
                    stored_id = outcome.document["document_id"]
                    skipped.extend(_already_ingested(path, stored_id) for path in (first, *copies))
                elif isinstance(outcome, Exception):
                    failed.extend({"source": str(path), "error": str(outcome)} for path in (first, *copies))
                else:
                    ingested.append(
                        {
                            "document_id": document_id,
                            "title": outcome["document"]["title"],
                            "block_count": outcome["document"]["block_count"],
                            "cards_created": len(outcome["cards"]),
                            "source": str(first),
                        }
                    )
                    duplicates.extend(
                        {"source": str(path), "document_id": document_id, "duplicate_of": str(first)}
                        for path in copies
                    )
                progress["done"] += 1 + len(copies)
                shutil.rmtree(stages[document_id], ignore_errors=True)

            def publish(ready: dict[str, dict]) -> None:
                def locked() -> dict[str, Exception]:
                    with self._writing():
                        return self._publish_locked([(item, stages[key]) for key, item in ready.items()])

                failures = control.run_exclusive(locked)
                for document_id, prepared in ready.items():
                    settle(document_id, failures.get(document_id, prepared))

            progress["phase"] = "extracting"
            report()
            ready: dict[str, dict] = {}
            last_publish = time.monotonic()
            for document_id, outcome in run_in_workers(requests, control.should_stop):
                if isinstance(outcome, Exception):
                    self._require_library()
                    settle(document_id, outcome)
                else:
                    ready[document_id] = outcome
                if len(ready) >= COMMIT_DOCUMENTS or (
                    ready and time.monotonic() - last_publish >= COMMIT_INTERVAL_SECONDS
                ):
                    publish(ready)
                    ready = {}
                    last_publish = time.monotonic()
                report()
            if ready:
                publish(ready)
                report()

        cancelled = progress["done"] < progress["total"]
        if not cancelled:
            progress["phase"] = "indexing"
            report()
            self.refresh_search_index(control.should_stop)
        return {
            "ingested": ingested,
            "skipped": skipped,
            "duplicates": duplicates,
            "failed": failed,
            "left_out": [
                {"kind": kind, "count": count}
                for kind, count in sorted(left_out.items(), key=lambda item: (-item[1], item[0]))
            ],
            "ingested_count": len(ingested),
            "skipped_count": len(skipped),
            "duplicate_count": len(duplicates),
            "failed_count": len(failed),
            "left_out_count": left_out.total(),
            "blocks_added": sum(item["block_count"] for item in ingested),
            "cards_created": sum(item["cards_created"] for item in ingested),
            "cancelled": cancelled,
        }

    @staticmethod
    def _discover_sources(sources: list[str | Path]) -> tuple[list[Path], list[dict], Counter[str]]:
        """List the importable files below the given paths, and the paths that cannot be used.

        Also count, by extension or as "symlink", what the folders hold besides: other types and links.
        """
        discovered: list[Path] = []
        failed: list[dict] = []
        left_out: Counter[str] = Counter()
        seen_paths: set[str] = set()

        def fail(path: str | Path, exc: Exception) -> None:
            failed.append({"source": str(path), "error": why_unreadable(exc)})

        def add(path: Path) -> None:
            key = str(path.resolve()).casefold()
            if key in seen_paths:
                return
            seen_paths.add(key)
            try:
                require_readable(path)
                if not path.stat().st_size:
                    raise MathSkillError("The file is empty")
                discovered.append(path)
            except (MathSkillError, OSError) as exc:
                fail(path, exc)

        for raw_source in sources:
            try:
                path = Path(str(raw_source)).expanduser()
                if not path.exists() or path.is_symlink():
                    failed.append(
                        {"source": str(raw_source), "error": "Source does not exist or is a symbolic link"}
                    )
                    continue
                resolved = path.resolve(strict=True)
                if not resolved.is_dir():
                    if resolved.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
                        failed.append(
                            {"source": str(raw_source), "error": f"Unsupported file type: {resolved.suffix}"}
                        )
                        continue
                    add(resolved)
                else:
                    for parent, dirs, names in os.walk(
                        resolved, followlinks=False, onerror=lambda exc: fail(exc.filename, exc)
                    ):
                        visible = sorted(d for d in dirs if not d.startswith(".") and d not in IGNORED_BATCH_DIRS)
                        dirs[:] = [d for d in visible if not (Path(parent) / d).is_symlink()]
                        if len(dirs) < len(visible):
                            left_out["symlink"] += len(visible) - len(dirs)
                        for name in sorted(names):
                            file_path = Path(parent) / name
                            if name.startswith("."):
                                continue
                            if file_path.is_symlink():
                                left_out["symlink"] += 1
                            elif file_path.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
                                left_out[file_path.suffix.lower()] += 1
                            else:
                                add(file_path)
            except Exception as exc:
                fail(raw_source, exc)
        return discovered, failed, left_out

    def _document_integrity(self, document):
        for record in document["files"]:
            try:
                path = self.project.path(record["relative_path"])
                if (
                    not path.is_file()
                    or path.is_symlink()
                    or sha256_file(path) != record["sha256"]
                    or path.stat().st_size != record["bytes"]
                ):
                    return False
            except (OSError, MathSkillError):
                return False
        return True

    @staticmethod
    def _blocks_match(document: dict, blocks: list) -> bool:
        """Check block self-hashes, file hashes, and counts without re-running PDF/TeX parsers."""
        try:
            if len(blocks) != document["block_count"]:
                return False
            file_map = {f["file_id"]: f for f in document["files"]}
            for block in blocks:
                fid = block.get("file_id")
                if (
                    fid not in file_map
                    or block.get("document_id") != document["document_id"]
                    or block.get("relative_path") != file_map[fid]["relative_path"]
                    or block.get("file_sha256") != file_map[fid]["sha256"]
                    or block.get("block_id") != compute_block_id(block)
                ):
                    return False
            return True
        except (AttributeError, TypeError, KeyError):
            return False

    def _examine_document(self, document: dict) -> tuple[dict | None, list[dict]]:
        """Compare a paper with its record; return what is wrong with it, or else its blocks."""
        document_id = document["document_id"]
        for record in document["files"]:
            file = record["relative_path"]
            try:
                path = self.project.path(file)
            except MathSkillError:
                return _fault("source_name", file, document_id), []
            try:
                if path.is_symlink() or not path.is_file():
                    return _fault("source_missing", file, document_id), []
                if path.stat().st_size != record["bytes"] or sha256_file(path) != record["sha256"]:
                    return _fault("source_changed", file, document_id), []
            except OSError as exc:
                return _fault("source_unreadable", file, document_id, why_unreadable(exc), unreadable=True), []
        path = self._block_file(document_id)
        file = self._relative(path)
        try:
            if not path.is_file():
                return _fault("blocks_missing", file, document_id), []
            blocks, unreadable = read_jsonl_lines(path)
        except OSError as exc:  # its folder is closed
            return _fault("blocks_unreadable", file, document_id, why_unreadable(exc), unreadable=True), []
        except MathSkillError as exc:
            return _unreadable("blocks_unreadable", file, document_id, exc), []
        if unreadable:
            number, reason = unreadable[0]
            return _fault("blocks_unreadable", file, document_id, f"line {number}: {reason}"), []
        if not self._blocks_match(document, blocks):
            return _fault("blocks_mismatch", file, document_id), []
        return None, blocks

    def _examine_papers(self) -> tuple[dict[str, tuple[dict, list[dict]]], list[dict], list[dict]]:
        """Compare every paper with its record.

        Return the sound papers, each with its blocks, the papers to set aside, and the stray files.
        """
        documents, set_aside, strays = self._read_records()
        sound: dict[str, tuple[dict, list[dict]]] = {}
        for document in documents:
            fault, blocks = self._examine_document(document)
            if fault is None:
                sound[document["document_id"]] = (document, blocks)
            else:
                set_aside.append(fault)
        recorded = set(sound) | {paper["document_id"] for paper in set_aside}
        # Blocks or sources without a record are a paper whose record is lost, other files are not.
        for folder in ("catalog/blocks", "sources", "catalog/sections", "catalog/conventions", "catalog/method-cards"):
            for path in sorted(self.project.path(folder).glob("*")):
                name = path.name if folder == "sources" else path.stem
                if name in recorded or path.name.startswith("."):
                    continue
                is_paper = folder == "catalog/blocks" or (folder == "sources" and path.is_dir())
                try:
                    validate_id(name)
                except MathSkillError:
                    is_paper = False
                if is_paper:
                    set_aside.append(_fault("record_missing", f"catalog/documents/{name}.json", name))
                    recorded.add(name)
                else:
                    strays.append(_fault("stray_file", f"{folder}/{path.name}"))
        return sound, sorted(set_aside, key=operator.itemgetter("document_id")), strays

    def _load_catalog(self) -> Catalog:
        """Read everything of the library that can be used, and note what cannot."""
        with self._state_lock:
            self._in_doubt = False
        sound, set_aside, problems = self._examine_papers()
        sections: dict[str, list[dict]] = {}
        for document_id, (document, document_blocks) in sound.items():
            problems.extend(self._stored_outline(document_id)[2])
            sections[document_id] = self._ensure_sections_and_conventions(document, document_blocks)[0]
        documents = {document_id: document for document_id, (document, _) in sound.items()}
        blocks = {b["block_id"]: (d, b) for d, document_blocks in sound.values() for b in document_blocks}
        cards, card_faults = self._read_cards(documents, {block_id: b for block_id, (_, b) in blocks.items()})
        radar, radar_faults = self._read_radar()
        profiles, profile_faults = self._read_profiles()
        owners = {
            "blocks": {block_id: b["document_id"] for block_id, (_, b) in blocks.items()},
            "cards": {c["card_id"]: c["document_id"] for c in cards},
            "radar": {r["radar_id"]: "" for r in radar},
        }
        incomplete = card_faults + radar_faults
        files = {fault["file"] for fault in incomplete}
        missing = [fault for fault in self._missing_entries(documents, owners) if fault["file"] not in files]
        problems += incomplete + missing + profile_faults
        vectors = []
        for profile in profiles:
            for kind in VECTOR_KINDS:
                rows, vector_faults = self._read_vectors(profile, kind, owners[kind])
                vectors.append((profile, kind, rows))
                problems += vector_faults
        return Catalog(documents, blocks, sections, cards, radar, owners, vectors, Faults(set_aside, problems))

    def _missing_entries(self, documents: dict[str, dict], owners: dict[str, dict[str, str]]) -> list[dict]:
        """Return the faults of the card files and the radar file that lack what the index has of them."""
        if self._unfinished_write_file().exists():
            return []  # it is the index that is not up to date
        try:
            db = self._db()
            indexed = self._table_rows(db, "method_cards", ["card_id", "document_id"])
            lacking = Counter(row["document_id"] for row in indexed if row["card_id"] not in owners["cards"])
            entries = sum(row["radar_id"] not in owners["radar"] for row in self._table_rows(db, "radar", ["radar_id"]))
        except (OSError, RuntimeError, ValueError):
            return []  # a damaged table is said of the index
        faults = {
            self._relative(self._card_file(did)): self._missing_cards(did, count)
            for did, count in sorted(lacking.items())
            if did in documents
        }
        if entries:
            file = self._relative(self._radar_file())
            faults[file] = _fault("radar_missing", file, None, str(entries), missing=entries)
        # A rebuild makes the index forget them; they are missing for as long as their file is as it was.
        for noted in self._faults().problems:
            if noted["problem"] in MISSING_ENTRIES and noted["file"] not in faults and self._is_unchanged(noted["file"]):
                faults[noted["file"]] = noted
        return list(faults.values())

    def _missing_cards(self, document_id: str, count: int) -> dict:
        return _fault("cards_missing", self._relative(self._card_file(document_id)), document_id, str(count), missing=count)

    def _is_unchanged(self, file: str) -> bool:
        """Whether a tracked file is as it was when the state of the library was saved."""
        saved = (self._saved_library_state() or {}).get("files", {}).get(file)
        try:
            now = (self.root / file).stat()
        except FileNotFoundError:
            return saved is None
        return saved == [now.st_size, now.st_mtime_ns]

    def _db(self):
        self._require_library()
        self.project.make_folder(self._index())
        return lancedb.connect(str(self._index()))

    # --- Sections & Conventions ---

    def _stored_outline(self, document_id: str) -> tuple[list[dict] | None, dict | None, list[dict]]:
        """Return the stored sections and conventions of a document, None for what there is none of, and the faults."""
        sections = conventions = None
        faults: list[dict] = []
        path = self._section_file(document_id)
        if path.exists():
            try:
                sections, unreadable = read_jsonl_lines(path)
                detail = f"line {unreadable[0][0]}: {unreadable[0][1]}" if unreadable else "it is empty"
                if unreadable or not sections:
                    sections = None
                    faults.append(_fault("outline_unreadable", self._relative(path), document_id, detail))
            except MathSkillError as exc:
                faults.append(_unreadable("outline_unreadable", self._relative(path), document_id, exc))
        path = self._convention_file(document_id)
        if path.exists():
            try:
                conventions = read_json(path)
            except MathSkillError as exc:
                faults.append(_unreadable("outline_unreadable", self._relative(path), document_id, exc))
        return sections, conventions, faults

    def _ensure_sections_and_conventions(self, document: dict, blocks: list[dict] | None = None) -> tuple[list[dict], dict]:
        """Return the sections and conventions of a document; what is not stored, or unreadable, is derived."""
        doc_id = document["document_id"]
        sections, conventions, _ = self._stored_outline(doc_id)
        if sections is None or conventions is None:
            if blocks is None:
                blocks = self._read_blocks(doc_id)
            if sections is None:
                sections = extract_sections_for_document(
                    self.project.path, document, blocks, explicit_doc_role=document.get("doc_role")
                )
            if conventions is None:
                conventions = extract_conventions(document, blocks)
        return sections, conventions

    @_reads_library
    def read_outlines(self, document_ids: Collection[str] | None = None) -> tuple[list[dict], dict[str, dict]]:
        """Return the sections, and the conventions of each document by its ID."""
        wanted_ids = None if document_ids is None else {validate_id(document_id) for document_id in document_ids}
        self._assert_ready(needs_index=False)
        sections: list[dict] = []
        conventions: dict[str, dict] = {}
        for d in self.list_documents():
            if wanted_ids is None or d["document_id"] in wanted_ids:
                document_sections, conventions[d["document_id"]] = self._ensure_sections_and_conventions(d)
                sections.extend(document_sections)
        return sections, conventions

    def list_sections(self, document_id: str | None = None) -> list[dict]:
        return self.read_outlines(None if document_id is None else [document_id])[0]

    def get_conventions(self, document_id: str) -> dict:
        conventions = self.read_outlines([document_id])[1]
        if document_id not in conventions:
            raise MathSkillError(f"Unknown document_id: {document_id}")
        return conventions[document_id]

    # --- Objective Method Cards ---

    def _read_all_cards_raw(self, valid_docs: dict[str, dict], valid_blocks: dict[str, dict]) -> list[dict]:
        cards, faults = self._read_cards(valid_docs, valid_blocks)
        self._leave_out(faults)
        return cards

    def _read_cards(self, valid_docs: dict[str, dict], valid_blocks: dict[str, dict]) -> tuple[list[dict], list[dict]]:
        """Return the method cards that can be used, and the card files that are left out in part."""
        cards: list[dict] = []
        faults: list[dict] = []
        if not self._cards_dir().exists():
            return cards, faults
        seen_ids: set[str] = set()
        for candidate in sorted(self._cards_dir().glob("*.jsonl")):
            doc_id = candidate.stem
            if doc_id not in valid_docs:
                continue  # of a paper that is set aside, or a stray file; the examination names both
            file = "catalog/method-cards/" + candidate.name
            path = self.project.path(file, must_exist=True)
            if path.is_symlink():
                raise MathSkillError("Invalid method-card catalog path")
            try:
                raw_cards, unreadable = read_jsonl_lines(path)
            except MathSkillError as exc:
                faults.append(_unreadable("cards_unreadable", file, doc_id, exc))
                continue
            reasons = [f"line {number}: {reason}" for number, reason in unreadable]
            for raw_card in raw_cards:
                try:
                    validated = validate_method_card(raw_card, valid_docs, valid_blocks)
                    if validated["document_id"] != doc_id:
                        raise MathSkillError(f"card {validated['card_id']} names another document")
                except MathSkillError as exc:
                    reasons.append(str(exc))
                    continue
                if validated["card_id"] in seen_ids:
                    raise SharedCardId(f"Duplicate method card ID {validated['card_id']} in document {doc_id}")
                seen_ids.add(validated["card_id"])
                cards.append(validated)
            if reasons:
                faults.append(_fault("cards_unreadable", file, doc_id, _summarize(reasons, 2)))
        return cards, faults

    def _derived_cards(self, document: dict, blocks: dict[str, dict]) -> list[dict]:
        """Extract the method cards of a stored paper again."""
        sections, _ = self._ensure_sections_and_conventions(document)
        request = {"library": str(self.root), "document_id": document["document_id"], "sections": sections}
        documents = {document["document_id"]: document}
        return [validate_method_card(card, documents, blocks) for card in rederive_cards(request)["cards"]]

    def _separate_shared_card_ids(self) -> None:
        """Give a card its own ID if an earlier version stored it under the ID of another paper's card.

        The card that has vectors keeps the ID, or else the one of the first paper.
        """
        owners = self._vector_owners("cards")
        for path in sorted(self._cards_dir().glob("*.jsonl")):
            cards, unreadable = read_jsonl_lines(path)
            cards = [card for card in cards if isinstance(card, dict) and isinstance(card.get("card_id"), str)]
            shared = [card for card in cards if owners.setdefault(card["card_id"], path.stem) != path.stem]
            for card in shared:
                card["card_id"] = own_card_id(card["card_id"], path.stem)
            if shared:
                if unreadable:
                    self._keep_copy(path)
                self._write_jsonl_atomic(path, sorted(cards, key=lambda card: card["card_id"]))

    @_reads_library
    def list_method_cards(self, document_id: str | None = None) -> list[dict]:
        if document_id is not None:
            validate_id(document_id)
        self._assert_ready(needs_index=False)
        docs = self.list_documents()
        doc_map = {d["document_id"]: d for d in docs}
        if document_id is not None:
            if document_id not in doc_map:
                return []
            single_blocks = {b["block_id"]: b for b in self._read_blocks(document_id)}
            return self._read_all_cards_raw({document_id: doc_map[document_id]}, single_blocks)
        cards = self._read_all_cards_raw(doc_map, _BlockOwnerView(self._block_doc_map(doc_map)))
        return cards

    def extract_method_cards(
        self, document_id: str | None = None, *, control: TaskControl = TaskControl()
    ) -> list[dict]:
        """Extract deterministic section-level 4-tuple MethodCards while preserving AI-authored cards."""
        if document_id is not None:
            validate_id(document_id)

        def requests_for_stored_documents() -> tuple[dict[str, dict], dict[str, dict]]:
            documents = self.list_documents()
            if document_id is not None:
                documents = [d for d in documents if d["document_id"] == document_id]
                if not documents:
                    raise MathSkillError(f"Unknown document_id: {document_id}")
            damaged = self._damaged_documents(documents)
            if damaged:
                raise MathSkillError(f"Integrity failed before extracting method cards for {_summarize(damaged)}")
            requests = {}
            conventions = {}
            for d in documents:
                sections, conventions[d["document_id"]] = self._ensure_sections_and_conventions(d)
                requests[d["document_id"]] = {
                    "action": "rederive_cards",
                    "library": str(self.root),
                    "document_id": d["document_id"],
                    "sections": sections,
                }
            return requests, conventions

        requests, conventions = control.run_exclusive(requests_for_stored_documents)
        cards_by_document: dict[str, list[dict]] = {}
        for did, outcome in self._run_for_documents(requests, "extracting", control):
            if isinstance(outcome, Exception):
                raise MathSkillError(f"could not extract method cards for {did}: {outcome}") from outcome
            cards_by_document[did] = outcome["cards"]

        def store() -> list[dict]:
            created: list[dict] = []
            outdated: set[str] = set()
            with self._writing():
                self._bring_index_up_to_date()
                docs, blocks = self._catalog()
                stored, damaged = self._read_cards({did: docs[did] for did in cards_by_document}, blocks)
                outlines = [fault for did in cards_by_document for fault in self._stored_outline(did)[2]]
                _require_opened(damaged + outlines)
                outdated |= self._unreadable_cards(damaged + self._faults().lacking_cards(cards_by_document), stored)
                previous: dict[str, list[dict]] = {did: [] for did in cards_by_document}
                for card in stored:
                    previous[card["document_id"]].append(card)
                final_cards: dict[str, list[dict]] = {}
                for did, cards in cards_by_document.items():
                    merged = {c["card_id"]: c for c in cards}
                    # Preserve any explicitly curated ai_draft cards on the same document
                    merged.update({c["card_id"]: c for c in previous[did] if c["origin_kind"] == "ai_draft"})
                    final_cards[did] = sorted(merged.values(), key=lambda c: c["card_id"])
                    outdated |= self._outdated_cards(previous[did], final_cards[did])
                with self._changing_catalog():
                    for fault in damaged + outlines:
                        self._keep_copy(self.project.path(fault["file"]))
                    # First, so that a write that is cut short leaves no vector of a text that is gone.
                    self._drop_vectors("cards", outdated)
                    for did, final_doc_cards in final_cards.items():
                        self._write_jsonl_atomic(self._section_file(did), requests[did]["sections"])
                        atomic_json(self._convention_file(did), conventions[did])
                        self._write_jsonl_atomic(self._card_file(did), final_doc_cards)
                        self._note_whole(self._section_file(did), self._convention_file(did), self._card_file(did))
                        created.extend(final_doc_cards)
                    self._write_projection("method_cards", card_index_rows(self._read_all_cards_raw(docs, blocks)))
            return created

        control.on_progress({"phase": "indexing", "total": len(requests), "done": len(requests)})
        return control.run_exclusive(store)

    @staticmethod
    def _run_for_documents(
        requests: dict[str, dict], phase: str, control: TaskControl
    ) -> Iterator[tuple[str, dict | Exception]]:
        """Run one request per document, report progress, and raise TaskCancelled when stopped."""
        done = 0
        control.on_progress({"phase": phase, "total": len(requests), "done": done})
        for document_id, outcome in run_in_workers(requests, control.should_stop):
            yield document_id, outcome
            done += 1
            control.on_progress({"phase": phase, "total": len(requests), "done": done})
        if done < len(requests):
            raise TaskCancelled("cancelled")

    def _catalog(self) -> tuple[dict[str, dict], dict[str, dict]]:
        """Return all documents and all blocks by their IDs."""
        documents = self.list_documents()
        blocks = {block_id: block for block_id, (_, block) in self._blocks_by_id(documents).items()}
        return {d["document_id"]: d for d in documents}, blocks

    def save_method_card(self, payload: dict) -> dict:
        with self._writing():
            self._bring_index_up_to_date()
            return self._save_card_locked(payload, *self._catalog())

    def delete_method_card(self, card_id: str, document_id: str | None = None) -> dict:
        """Delete a single MethodCard from its document's card catalog, vectors, and search index."""
        validate_id(card_id)
        if document_id is not None:
            validate_id(document_id)
        with self._writing():
            self._bring_index_up_to_date()
            target_doc_id: str | None = None
            target_cards: list[dict] = []

            candidate_paths = (
                [self._card_file(document_id)]
                if document_id is not None
                else (sorted(self._cards_dir().glob("*.jsonl")) if self._cards_dir().exists() else [])
            )
            for path in candidate_paths:
                if not path.is_file():
                    continue
                if path.is_symlink():
                    raise MathSkillError("Invalid method-card catalog path")
                raw_cards, unreadable = read_jsonl_lines(path)
                if any(isinstance(c, dict) and c.get("card_id") == card_id for c in raw_cards):
                    if unreadable:
                        self._keep_copy(path)
                    target_doc_id = path.stem
                    target_cards = [
                        c for c in raw_cards if not (isinstance(c, dict) and c.get("card_id") == card_id)
                    ]
                    break

            if target_doc_id is None:
                raise MathSkillError(f"Unknown method card: {card_id}")

            card_path = self._card_file(target_doc_id)
            with self._changing_catalog():
                self._drop_vectors("cards", {card_id})
                if target_cards:
                    self._write_jsonl_atomic(card_path, sorted(target_cards, key=lambda c: str(c.get("card_id", ""))))
                else:
                    card_path.unlink(missing_ok=True)
                self._note_whole(card_path)
                self._delete_from_projection("method_cards", f"card_id = '{card_id}'")
            return {
                "ok": True,
                "deleted": True,
                "card_id": card_id,
                "document_id": target_doc_id,
            }

    delete_card = delete_method_card

    def _save_card_locked(self, payload: dict, docs: dict[str, dict], blocks: dict[str, dict]) -> dict:
        validated = validate_method_card(payload, docs, blocks)
        doc_id = validated["document_id"]
        usable, faults = self._read_cards(docs, blocks)
        damaged = [fault for fault in faults if fault["document_id"] == doc_id]
        _require_opened(damaged)
        lacking = self._faults().lacking_cards([doc_id])
        cards = {c["card_id"]: c for c in (self._derived_cards(docs[doc_id], blocks) if lacking else [])}
        cards.update({c["card_id"]: c for c in usable})
        self._require_own_card_id(validated["card_id"], doc_id, cards)
        outdated = self._outdated_cards([cards.get(validated["card_id"], validated)], [validated])
        outdated |= self._unreadable_cards(damaged + lacking, list(cards.values()))
        cards[validated["card_id"]] = validated
        own = sorted((c for c in cards.values() if c["document_id"] == doc_id), key=lambda c: c["card_id"])
        with self._changing_catalog():
            # First, so that a write that is cut short leaves no vector of a text that is gone.
            self._drop_vectors("cards", outdated)
            if damaged:
                self._keep_copy(self._card_file(doc_id))
            self._write_jsonl_atomic(self._card_file(doc_id), own)
            self._note_whole(self._card_file(doc_id))
            self._write_projection("method_cards", card_index_rows(list(cards.values())))
        return validated

    @staticmethod
    def _outdated_cards(before: list[dict], after: list[dict]) -> set[str]:
        """Return the IDs of the cards that are gone or whose text changed."""
        texts = {c["card_id"]: card_structural_text(c) for c in after}
        return {c["card_id"] for c in before if card_structural_text(c) != texts.get(c["card_id"])}

    def _unreadable_cards(self, damaged: list[dict], usable: list[dict]) -> set[str]:
        """Return the IDs of the cards that only their vectors still tell of, in the damaged files."""
        vectors = self._vector_owners("cards") if damaged else {}
        documents = {fault["document_id"] for fault in damaged}
        return {card_id for card_id, owner in vectors.items() if owner in documents} - {c["card_id"] for c in usable}

    @staticmethod
    def _require_own_card_id(card_id: str, document_id: str, cards: dict[str, dict]) -> None:
        owner = cards[card_id]["document_id"] if card_id in cards else document_id
        if owner != document_id:
            raise MathSkillError(
                f"Method card ID {card_id} already belongs to document {owner}. To change that card, pass its "
                "document_id and anchor_block_ids; for a new card, leave card_id out or choose another one"
            )

    def save_distilled_card(self, payload: dict) -> dict:
        """Save an ai_draft 4-tuple MethodCard, auto-creating an immutable derivation note when unanchored."""
        if not isinstance(payload, dict):
            raise MathSkillError("Method card must be a JSON object")
        with self._writing():
            self._bring_index_up_to_date()
            return self._save_distilled_card_locked(payload, *self._catalog())

    def _save_distilled_card_locked(self, payload: dict, docs: dict[str, dict], blocks: dict[str, dict]) -> dict:
        card_id = payload.get("card_id")
        if not isinstance(card_id, str) or not card_id.strip():
            card_id = None
        doc_id = payload.get("document_id")
        anchors = payload.get("anchor_block_ids") if isinstance(payload.get("anchor_block_ids"), list) else []
        known = [bid for bid in anchors if isinstance(bid, str) and bid in blocks]
        if known and all(blocks[bid]["document_id"] != doc_id for bid in known):
            doc_id = blocks[known[0]]["document_id"]  # its pages say which paper a card is of
        valid_anchors = [bid for bid in known if blocks[bid]["document_id"] == doc_id]
        if not (isinstance(doc_id, str) and doc_id in docs and valid_anchors):
            # Preserve immutable provenance: snapshot the distilled note as a real ai_draft document
            title = str(payload.get("title") or payload.get("section_title") or "Distilled Scientific Method").strip()
            m_form = str(payload.get("mathematical_form") or "").strip()
            obstacle = str(payload.get("core_obstacle") or "").strip()
            effect = str(payload.get("transformation_effect") or "").strip()
            regime = str(payload.get("validity_regime") or "").strip()
            domains = [str(x).strip() for x in (payload.get("context_domains") or []) if str(x).strip()]
            branches = [str(x).strip() for x in (payload.get("math_branches") or []) if str(x).strip()]
            techs = [str(x).strip() for x in (payload.get("techniques") or []) if str(x).strip()]
            note_lines = [
                f"# {title}",
                "",
                "## Distilled 4-Tuple Method Card (AI Draft)",
                "",
                f"- **Mathematical Form**: {m_form}",
                f"- **Core Obstacle**: {obstacle}",
                f"- **Transformation Effect**: {effect}",
            ]
            if regime:
                note_lines.append(f"- **Validity Regime**: {regime}")
            if domains:
                note_lines.append(f"- **Context Domains**: {', '.join(domains)}")
            if branches:
                note_lines.append(f"- **Math Branches**: {', '.join(branches)}")
            if techs:
                note_lines.append(f"- **Techniques**: {', '.join(techs)}")
            note_body = "\n".join(note_lines) + "\n"
            digest = hashlib.sha256(note_body.encode("utf-8")).hexdigest()
            note_doc_id = f"note-{digest[:12]}"
            if card_id is not None:
                cards = {c["card_id"]: c for c in self._read_all_cards_raw(docs, blocks)}
                self._require_own_card_id(card_id, note_doc_id, cards)
            if note_doc_id not in docs:
                with tempfile.TemporaryDirectory(prefix="tsunami-note-") as tmp_dir:
                    note_path = Path(tmp_dir) / f"{note_doc_id}.md"
                    note_path.write_text(note_body, encoding="utf-8")
                    try:
                        self.ingest(
                            str(note_path),
                            note_doc_id,
                            title=title,
                            origin_kind="ai_draft",
                            doc_role="derivation_note",
                            allow_external_source=True,
                            auto_extract_cards=False,
                        )
                    except AlreadyStored as held:  # the user imported the note that an earlier card made
                        note_doc_id = held.document["document_id"]
            doc_id = note_doc_id
            docs[doc_id] = read_json(self._doc(doc_id))
            note_blocks = self._read_blocks(doc_id)
            blocks.update({b["block_id"]: b for b in note_blocks})
            valid_anchors = [b["block_id"] for b in note_blocks][:3]

        seed = hashlib.sha256(
            f"{doc_id}|{payload.get('mathematical_form', '')}|{payload.get('core_obstacle', '')}".encode("utf-8")
        ).hexdigest()[:12]
        context_domains = payload.get("context_domains")
        if not isinstance(context_domains, list) or not [x for x in context_domains if isinstance(x, str) and x.strip()]:
            context_domains = ["general_physics_mathematics"]
        math_branches = payload.get("math_branches")
        if not isinstance(math_branches, list) or not [x for x in math_branches if isinstance(x, str) and x.strip()]:
            math_branches = ["general_applied_mathematics"]
        techniques = payload.get("techniques")
        if not isinstance(techniques, list):
            techniques = []

        normalized_payload = {
            **payload,
            "card_id": card_id or f"mc_{seed}",
            "document_id": doc_id,
            "section_title": str(payload.get("section_title") or payload.get("title") or doc_id).strip(),
            "origin_kind": payload.get("origin_kind") if payload.get("origin_kind") in {"ai_draft", "heuristic_index"} else "ai_draft",
            "is_citation_evidence": False,
            "anchor_block_ids": valid_anchors,
            "context_domains": context_domains,
            "math_branches": math_branches,
            "techniques": techniques,
        }
        return self._save_card_locked(normalized_payload, docs, blocks)

    @_reads_library
    def stats(self) -> dict:
        """Compute lightweight Knowledge Base growth metrics for UI & diagnostics."""
        index_damage = None
        try:
            self._assert_ready()
        except DamagedLibrary:
            with self._state_lock:
                damage = self._damage
            if damage is None or not damage.index_only:
                raise  # the catalog itself cannot be read, so there is nothing to count
            index_damage = damage.reason
        docs = self.list_documents()
        blocks_count = sum(int(d.get("block_count", 0)) for d in docs)
        doc_map = {d["document_id"]: d for d in docs}
        cards = self._read_all_cards_raw(doc_map, _BlockOwnerView(self._block_doc_map(doc_map))) if docs else []
        radar = self._read_radar_raw()
        faults = self._with_others(self._faults())
        profiles = [profile["profile_id"] for profile in self.list_profiles()]
        embedded_blocks = 0
        for pid in profiles:
            try:
                embedded_blocks = max(embedded_blocks, len(self.stored_vector_ids(pid, "blocks")))
            except Exception:
                pass
        domains = sorted({dom for c in cards for dom in c.get("context_domains", []) if isinstance(dom, str) and dom})
        branches = sorted({b for c in cards for b in c.get("math_branches", []) if isinstance(b, str) and b})
        techniques = {t for c in cards for t in c.get("techniques", []) if isinstance(t, str) and t}
        return {
            "documents": len(docs),
            "blocks": blocks_count,
            "method_cards": len(cards),
            "heuristic_cards": sum(1 for c in cards if c.get("origin_kind") == "heuristic_index"),
            "distilled_cards": sum(1 for c in cards if c.get("origin_kind") == "ai_draft"),
            "radar_entries": len(radar),
            "domains": domains,
            "math_branches": branches,
            "techniques_count": len(techniques),
            "profiles": profiles,
            "embedded_blocks": embedded_blocks,
            "set_aside": faults.set_aside[:MAX_LISTED_FAULTS],
            "set_aside_count": len(faults.set_aside),
            "problems": faults.problems[:MAX_LISTED_FAULTS],
            "problems_count": len(faults.problems),
            "index_damage": index_damage,
        }

    # --- L0 Read-Only Discovery Radar ---

    def _read_radar_raw(self) -> list[dict]:
        entries, faults = self._read_radar()
        self._leave_out(faults)
        return entries

    def _read_radar(self) -> tuple[list[dict], list[dict]]:
        """Return the radar entries that can be used, and the fault of the radar file if some cannot."""
        path = self._radar_file()
        if not path.exists():
            return [], []
        if path.is_symlink():
            raise MathSkillError("Invalid radar catalog path")
        file = self._relative(path)
        try:
            rows, unreadable = read_jsonl_lines(path)
        except MathSkillError as exc:
            return [], [_unreadable("radar_unreadable", file, None, exc)]
        reasons = [f"line {number}: {reason}" for number, reason in unreadable]
        entries = []
        seen: set[str] = set()
        shown = ("radar_id", "batch_id", "relative_source_path", "title", "doc_role", "parse_quality")
        for row in rows:
            if (
                not isinstance(row, dict)
                or not all(isinstance(row.get(key), str) for key in shown)
                or row["radar_id"] in seen
                or row.get("citable_as_evidence") is not False
            ):
                reasons.append("malformed entry")
                continue
            seen.add(row["radar_id"])
            entries.append(row)
        return entries, [_fault("radar_unreadable", file, detail=_summarize(reasons, 2))] if reasons else []

    def _radar_rows(self, entries: list[dict]) -> list[dict]:
        return [
            {
                "radar_id": r["radar_id"],
                "batch_id": r["batch_id"],
                "relative_source_path": r["relative_source_path"],
                "title": r["title"],
                "doc_role": r["doc_role"],
                "parse_quality": r["parse_quality"],
                "search_tokens": tokenize_for_fts(
                    f"{r['title']}\n{card_structural_text(r)}\n{r.get('envelope_excerpt', '')}"
                ),
            }
            for r in entries
        ]

    def radar_scan(
        self,
        source: str | Path,
        batch_id: str = "default",
        *,
        allowed_external_roots: list[str | Path] | None = None,
        control: TaskControl = TaskControl(),
    ) -> dict:
        validate_id(batch_id)
        candidates, display_root, failed, links = collect_radar_candidates(
            self.project, source, allowed_external_roots=allowed_external_roots
        )
        requests = {
            str(path): {
                "action": "scan",
                "library": str(self.root),
                "path": str(path),
                "batch_id": batch_id,
                "display_root": str(display_root),
            }
            for path in candidates
        }
        scanned: list[dict] = []
        done = 0
        for path, outcome in run_in_workers(requests, control.should_stop):
            if isinstance(outcome, Exception):
                failed.append({"source": path, "error": str(outcome)})
            else:
                scanned.append(outcome)
            done += 1
            control.on_progress(
                {"phase": "extracting", "total": len(requests), "done": done, "failed": len(failed)}
            )

        def store() -> int:
            with self._writing():
                self._bring_index_up_to_date()
                stored, damaged = self._read_radar()
                _require_opened(damaged)
                places = {(item["source_root"], item["relative_source_path"]) for item in scanned}
                paths = {path for _, path in places}

                def is_scanned_again(entry: dict) -> bool:
                    path = entry["relative_source_path"]
                    # Entries of earlier versions do not tell which folder they are from.
                    return (entry["source_root"], path) in places if "source_root" in entry else path in paths

                entries = {r["radar_id"]: r for r in stored if not is_scanned_again(r)}
                entries.update({item["radar_id"]: item for item in scanned})
                merged = sorted(entries.values(), key=lambda r: r["relative_source_path"])
                with self._changing_catalog():
                    self._drop_vectors("radar", self._vector_owners("radar").keys() - {r["radar_id"] for r in merged})
                    if damaged:
                        self._keep_copy(self._radar_file())
                    self._write_jsonl_atomic(self._radar_file(), merged)
                    self._note_whole(self._radar_file())
                    self._write_projection("radar", self._radar_rows(merged))
                return len(merged)

        total_entries = control.run_exclusive(store)
        qualities: dict[str, int] = {}
        for item in scanned:
            q = item["parse_quality"]
            qualities[q] = qualities.get(q, 0) + 1
        return {
            "batch_id": batch_id,
            "scanned_files": len(scanned),
            "total_radar_entries": total_entries,
            "parse_quality_counts": qualities,
            "snapshots_copied": 0,
            "failed": failed,
            "left_out": [{"kind": "symlink", "count": links}] if links else [],
            "left_out_count": links,
            "cancelled": done < len(requests),
        }

    @_reads_library
    def list_radar(self, batch_id: str | None = None) -> list[dict]:
        if batch_id is not None:
            validate_id(batch_id)
        self._assert_ready(needs_index=False)
        entries = self._read_radar_raw()
        if batch_id is not None:
            entries = [e for e in entries if e["batch_id"] == batch_id]
        return entries

    # --- Vectors (Blocks, Method Cards & Radar) ---

    def _vector_path(self, profile_id: str, kind: str, suffix: str) -> Path:
        validate_id(profile_id)
        return self.project.path(f"catalog/{VECTOR_KINDS[kind].folder}/{profile_id}{suffix}")

    def _manifest_state_path(self):
        return self.project.path("catalog/.manifest-state.json")

    @staticmethod
    def _write_vectors_parquet_atomic(path: Path, rows: list[dict], key_col: str, dimension: int) -> None:
        path.parent.mkdir(exist_ok=True)
        schema = pa.schema(
            [
                pa.field(key_col, pa.string()),
                pa.field("document_id", pa.string()),
                pa.field("vector", pa.list_(pa.float32(), dimension)),
            ]
        )
        table = pa.Table.from_pydict(
            {
                key_col: [r[key_col] for r in rows],
                "document_id": [r.get("document_id", "") for r in rows],
                "vector": [r["vector"] for r in rows],
            },
            schema=schema,
        )
        fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
        os.close(fd)
        try:
            pq.write_table(table, temp, compression="zstd")
            with open(temp, "r+b") as handle:
                os.fsync(handle.fileno())
            os.replace(temp, path)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)

    def _vector_catalog(self, profile_id: str, kind: str) -> Path | None:
        jpath = self._vector_path(profile_id, kind, ".jsonl")
        ppath = self._vector_path(profile_id, kind, ".parquet")
        # Prefer Parquet unless legacy JSONL exists and was modified more recently (e.g. manual edit/tamper)
        if ppath.exists() and (not jpath.exists() or ppath.stat().st_mtime_ns >= jpath.stat().st_mtime_ns):
            return ppath
        return jpath if jpath.exists() else None

    def _vector_rows(self, profile_id: str, kind: str, columns: list[str] | None = None) -> list[dict]:
        """Return the stored vectors. Their table has the same ones, and stands in for a damaged file."""
        if self._vector_fault(profile_id, kind) is not None:
            return self._table_rows(self._db(), self._vector_table(profile_id, kind), columns)
        return self._read_sound_file(lambda: self._read_vector_file(profile_id, kind, columns))

    def _vector_fault(self, profile_id: str, kind: str) -> dict | None:
        files = {self._relative(self._vector_path(profile_id, kind, suffix)) for suffix in (".parquet", ".jsonl")}
        return next((fault for fault in self._faults().problems if fault["file"] in files), None)

    def _read_vector_file(self, profile_id: str, kind: str, columns: list[str] | None = None) -> list[dict]:
        path = self._vector_catalog(profile_id, kind)
        if path is None:
            if kind == "blocks":  # exists from the moment a profile is saved
                raise MathSkillError("missing durable vector catalog")
            return []
        if path.suffix == ".jsonl":
            return read_jsonl(path)
        try:
            if path.is_dir():  # which Arrow would read as a set of files
                raise IsADirectoryError(errno.EISDIR, os.strerror(errno.EISDIR))
            return pq.read_table(path, columns=columns).to_pylist()
        except (OSError, pa.ArrowException) as exc:
            raise MathSkillError(f"Cannot read {path}: {exc}") from exc

    def _read_vectors(self, profile: dict, kind: str, owners: dict[str, str]) -> tuple[list[dict], list[dict]]:
        """Return the vectors of a profile, and the fault of their file if it cannot be read or lacks some.

        What it lacks of the things that are there (owners) is taken from the table of the index.
        """
        profile_id, id_key = profile["profile_id"], VECTOR_KINDS[kind].id_key
        refused = None
        try:
            vectors = self._read_vector_file(profile_id, kind)
            if not self._are_vectors(vectors, id_key, profile["dimension"]):
                raise MathSkillError("it holds something other than the vectors of the profile")
        except MathSkillError as exc:
            vectors, refused = [], exc
        held = {vector[id_key] for vector in vectors}
        lacking: set[str] = set()
        try:
            indexed = self._table_rows(self._db(), self._vector_table(profile_id, kind), [id_key, "document_id"])
            lacking = {row[id_key] for row in indexed if owners.get(row[id_key]) == row["document_id"]} - held
            if lacking:
                rows = self._table_rows(self._db(), self._vector_table(profile_id, kind))
                vectors += [row for row in rows if row[id_key] in lacking and len(row["vector"]) == profile["dimension"]]
        except (OSError, RuntimeError, ValueError):
            pass  # the table is damaged as well, which is said of the index
        if refused is None and not lacking:
            return vectors, []
        path = self._vector_catalog(profile_id, kind) or self._vector_path(profile_id, kind, ".parquet")
        refused = refused or MathSkillError(f"{len(lacking)} of them are missing")
        return vectors, [_unreadable("vectors_unreadable", self._relative(path), None, refused)]

    @staticmethod
    def _are_vectors(rows: list, id_key: str, dimension: int) -> bool:
        """Whether each row is a finite float32 vector of this dimension under an ID of its own."""
        layout = struct.Struct(f"<{dimension}f")
        try:
            return len({row[id_key] for row in rows}) == len(rows) and all(
                list(layout.unpack(layout.pack(*row["vector"]))) == row["vector"] and math.isfinite(sum(row["vector"]))
                for row in rows
            )
        except (KeyError, TypeError, OverflowError, struct.error):
            return False

    def read_reviews(self) -> tuple[list[dict], list[dict]]:
        """Return the reviews in the order they were recorded, and the faults of those that cannot be read."""
        reviews: dict[str, dict] = {}  # a copy of a file under another name is the same review
        faults: list[dict] = []
        for path in sorted(self.project.path("catalog/reviews").glob("*.json")):
            if path.name.startswith("."):
                continue
            file = "catalog/reviews/" + path.name
            try:
                review = read_json(self.project.path(file, must_exist=True))
                check_review(review)
                if review.get("schema_version") != 1 or not all(
                    isinstance(review.get(key), str) for key in ("review_id", "recorded_at", "file_sha256")
                ):
                    raise MathSkillError("Unsupported review schema")
            except MathSkillError as exc:
                fault = _unreadable("review_unreadable", file, None, exc)
                with suppress(OSError):
                    if told := re.search(rb'"block_id"\s*:\s*"([\w.-]+)"', path.read_bytes()):
                        fault["block_id"] = told[1].decode()
                faults.append(fault)
                continue
            reviews[review["review_id"]] = review
        return sorted(reviews.values(), key=lambda r: (r["recorded_at"], r["review_id"])), faults

    def _with_others(self, faults: Faults) -> Faults:
        """Add the faults of the reviews and of the settings.

        The index does not depend on them, so an examination leaves them out.
        """
        others = self.read_reviews()[1]
        try:
            self.project.read_settings()
        except MathSkillError as exc:
            others.append(_unreadable("settings_unreadable", "mathskill.json", None, exc))
        return Faults(faults.set_aside, faults.problems + others)

    def stored_vector_ids(self, profile_id: str, kind: str) -> set[str]:
        """Return the IDs of the blocks, cards or radar entries that have a vector in the profile."""
        id_key = VECTOR_KINDS[kind].id_key
        return {row[id_key] for row in self._vector_rows(profile_id, kind, [id_key])}

    def _vector_owners(self, kind: str) -> dict[str, str]:
        """Return the paper of everything that has a vector in any profile, by its ID."""
        id_key = VECTOR_KINDS[kind].id_key
        return {
            row[id_key]: row.get("document_id", "")
            for profile in self.list_profiles()
            for row in self._vector_rows(profile["profile_id"], kind, [id_key, "document_id"])
        }

    def _write_vector_catalog(self, profile: dict, kind: str, rows: list[dict]) -> None:
        profile_id = profile["profile_id"]
        damaged = self._vector_fault(profile_id, kind)
        if damaged is not None:
            _require_opened([damaged])
            if (path := self.project.path(damaged["file"])).exists():
                self._keep_copy(path)
        self._write_vectors_parquet_atomic(
            self._vector_path(profile_id, kind, ".parquet"), rows, VECTOR_KINDS[kind].id_key, profile["dimension"]
        )
        if len(rows) <= JSONL_COMPAT_ROW_LIMIT:
            self._write_jsonl_atomic(self._vector_path(profile_id, kind, ".jsonl"), rows)
        else:
            self._vector_path(profile_id, kind, ".jsonl").unlink(missing_ok=True)
        self._note_whole(*(self._vector_path(profile_id, kind, suffix) for suffix in (".parquet", ".jsonl")))

    def _write_vector_table(self, profile: dict, kind: str, rows: list[dict]) -> None:
        table_name = self._vector_table(profile["profile_id"], kind)
        if rows:
            table = self._replace_table(table_name, rows)
            self._maybe_build_ann_index(table, profile["metric"])
            self._optimize(table)
        else:
            self._delete_table(table_name)

    def _drop_vectors(self, kind: str, ids: set[str]) -> None:
        """Remove the vectors of things that are gone or have a new text."""
        id_key = VECTOR_KINDS[kind].id_key
        for profile in self.list_profiles() if ids else ():
            if ids & self.stored_vector_ids(profile["profile_id"], kind):
                rows = [row for row in self._vector_rows(profile["profile_id"], kind) if row[id_key] not in ids]
                self._write_vector_catalog(profile, kind, rows)
                self._write_vector_table(profile, kind, rows)

    def _maybe_build_ann_index(self, table, metric: str) -> None:
        try:
            if table.count_rows() < ANN_INDEX_THRESHOLD:
                return
            table.create_index(metric=metric, vector_column_name="vector", index_type="IVF_HNSW_SQ", replace=True)
        except Exception:
            try:
                table.create_index(metric=metric, vector_column_name="vector", replace=True)
            except Exception:
                pass

    def _compute_manifest_fingerprint(self) -> dict:
        """Collect O(files) stat metadata and O(tables) LanceDB row counts for fast hot-path readiness."""
        files: dict[str, list[int]] = {}
        tracked_dirs = (
            "sources",
            "catalog/documents",
            "catalog/blocks",
            "catalog/method-cards",
            "catalog/radar",
            "catalog/embedding-profiles",
            "catalog/vectors",
            "catalog/card-vectors",
            "catalog/radar-vectors",
        )
        for rel_dir in tracked_dirs:
            dpath = self.root / rel_dir
            if not dpath.exists():
                continue
            for parent, dirs, names in os.walk(dpath, followlinks=False):
                dirs.sort()
                for name in sorted(names):
                    if name.startswith("."):
                        continue
                    fp = Path(parent) / name
                    if fp.is_symlink():
                        raise MathSkillError(f"symlink in tracked catalog: {fp}")
                    st = fp.stat()
                    rel = fp.relative_to(self.root).as_posix()
                    files[rel] = [int(st.st_size), int(st.st_mtime_ns)]
                    if not st.st_mode & 0o444 and not os.access(fp, os.R_OK):
                        files[rel].append("unreadable")  # neither of the others changes with the permissions
        db = self._db()
        tables: dict[str, int | None] = {}
        for tname in sorted(_table_names(db)):
            try:
                tables[tname] = int(db.open_table(tname).count_rows())
            except Exception:
                tables[tname] = None  # damaged
        return {"schema_version": 1, "files": files, "tables": tables}

    def _write_manifest_state(self, faults: Faults | None = None) -> None:
        """Note that the index matches the papers in use; faults replace those noted before."""
        if faults is None:
            faults = self._faults()
        try:
            fp = self._compute_manifest_fingerprint()
            # Only a library with faults differs from what the first release wrote and compares.
            if faults.set_aside:
                fp["set_aside"] = faults.set_aside
            if faults.problems:
                fp["problems"] = faults.problems
            atomic_json(self._manifest_state_path(), fp)
        except Exception:
            pass
        self._note_faults(faults)
        with self._state_lock:
            self._damage = None

    def _library_state(self) -> dict | None:
        """Return the fingerprint of all tracked files and tables, or None if they are unreadable."""
        try:
            return self._compute_manifest_fingerprint()
        except Exception:
            return None

    def _saved_library_state(self) -> dict | None:
        """Return the fingerprint written when the index last matched the catalog."""
        try:
            saved = read_json(self._manifest_state_path())
        except Exception:
            return None
        return saved if isinstance(saved, dict) and saved.get("schema_version") == 1 else None

    def _fast_manifest_matches(self) -> bool:
        saved = self._saved_library_state()
        with self._state_lock:
            in_doubt = self._in_doubt
        if saved is None or in_doubt:
            return False
        faults = [*saved.pop("set_aside", []), *saved.pop("problems", [])]
        if saved != self._library_state():
            return False
        # Nothing in the state tells when a disk or a network can read a file again.
        return not any(fault.get("unreadable") and _is_readable(self.root / fault["file"]) for fault in faults)

    @staticmethod
    def _table_rows(db, name, columns: list[str] | None = None):
        if name not in _table_names(db):
            return []
        table = db.open_table(name)
        if columns is None:
            return table.to_arrow().to_pylist()
        return table.search().select(columns).limit(table.count_rows()).to_arrow().to_pylist()

    def _rebuild_locked(self, *, repair: bool = False):
        """Rebuild the index of everything that can be used.

        With repair, files that are unreadable in part are also written again without that part.
        """
        try:
            catalog = self._load_catalog()
        except SharedCardId:
            self._mark_unfinished_write()
            self._separate_shared_card_ids()
            catalog = self._load_catalog()
        repaired = self._extract_missing_cards(catalog)
        self._note_faults(catalog.faults)
        if repair:
            repaired += self._rewrite_faulty_files(catalog)

        rows = catalog.block_rows()
        card_rows = card_index_rows(catalog.cards)
        radar_rows = self._radar_rows(catalog.radar)

        # Ensure section/convention caches exist for any legacy v0.1 documents
        for did, d in catalog.documents.items():
            lacking = [path for path in (self._section_file(did), self._convention_file(did)) if not path.exists()]
            if lacking:
                secs, conv = self._ensure_sections_and_conventions(d)
                if self._section_file(did) in lacking:
                    self._write_jsonl_atomic(self._section_file(did), secs)
                if self._convention_file(did) in lacking:
                    atomic_json(self._convention_file(did), conv)

        self._mark_unfinished_write(replaces_tables=True)
        self._write_projection("blocks", rows)
        self._write_projection("method_cards", card_rows)
        self._write_projection("radar", radar_rows)
        for profile, kind, vectors in catalog.vectors:
            id_key = VECTOR_KINDS[kind].id_key
            current = catalog.current(kind, vectors)
            current_ids = {v[id_key] for v in current}
            # The vectors of what is only left out until it is repaired stay in the catalog.
            waiting = [v for v in vectors if v[id_key] not in current_ids and self._faults().may_return(kind, v)]
            kept = current + waiting
            damaged = self._vector_fault(profile["profile_id"], kind)
            if len(kept) < len(vectors) or (repair and damaged and not damaged.get("unreadable")):
                self._write_vector_catalog(profile, kind, kept)
                if damaged:
                    repaired.append({"file": damaged["file"]})
            self._write_vector_table(profile, kind, current)
        # A table of a profile that was never saved, or one LanceDB could not finish, serves nobody.
        wanted = {"blocks", "method_cards", "radar"}
        wanted.update(self._vector_table(profile["profile_id"], kind) for profile, kind, _ in catalog.vectors)
        for table_name in set(_table_names(self._db())) - wanted:
            self._delete_table(table_name)

        self._invalidate_block_index()
        self._write_manifest_state()
        self._clear_unfinished_write()
        faults = self._with_others(self._faults())
        # The index does not tell any more of what is still missing, so this is the last time that it is said.
        lost = [fault for fault in catalog.faults.problems if repair and fault["problem"] in MISSING_ENTRIES]
        return {
            "ok": True,
            "documents": len(catalog.documents),
            "blocks": len(rows),
            "method_cards": len(card_rows),
            "radar_entries": len(radar_rows),
            "repaired": repaired,
            "set_aside": faults.set_aside,
            "problems": lost + faults.problems,
        }

    def _extract_missing_cards(self, catalog: Catalog) -> list[dict]:
        """Write the card files that have lost cards again with what can be extracted from the paper."""
        repaired: list[dict] = []
        blocks = {block_id: block for block_id, (_, block) in catalog.blocks.items()}
        for fault in catalog.faults.lacking_cards(catalog.documents):
            document_id = fault["document_id"]
            own = [card for card in catalog.cards if card["document_id"] == document_id]
            derived = self._derived_cards(catalog.documents[document_id], blocks)
            found = [card for card in derived if card["card_id"] not in catalog.owners["cards"]]
            if not found:
                continue
            self._write_jsonl_atomic(self._card_file(document_id), sorted(own + found, key=lambda card: card["card_id"]))
            catalog.cards.extend(found)
            catalog.owners["cards"].update({card["card_id"]: document_id for card in found})
            catalog.faults.problems.remove(fault)
            if fault["missing"] > len(found):
                catalog.faults.problems.append(self._missing_cards(document_id, fault["missing"] - len(found)))
            repaired.append({"document_id": document_id, "file": fault["file"]})
        return repaired

    def _rewrite_faulty_files(self, catalog: Catalog) -> list[dict]:
        """Write the files again that are unreadable in part, with what of them can be used.

        Method cards, radar entries and reviews cannot be made again, so the damaged file is kept.
        """
        repaired: list[dict] = []
        for fault in self._with_others(catalog.faults).problems:
            if fault.get("unreadable") or fault["problem"] in ("stray_file", "profile_unreadable", "vectors_unreadable"):
                continue
            path = self.project.path(fault["file"])
            fix = {key: fault[key] for key in ("document_id", "file") if key in fault}
            if fault["problem"] == "cards_unreadable":
                own = [card for card in catalog.cards if card["document_id"] == fault["document_id"]]
                fix["kept"] = self._keep_copy(path)
                if own:
                    self._write_jsonl_atomic(path, sorted(own, key=lambda card: card["card_id"]))
                else:
                    path.unlink(missing_ok=True)
            elif fault["problem"] == "radar_unreadable":
                fix["kept"] = self._keep_copy(path)
                self._write_jsonl_atomic(path, sorted(catalog.radar, key=lambda r: r["relative_source_path"]))
            elif fault["problem"] == "review_unreadable":
                fix["kept"] = self._keep_copy(path)
                path.unlink(missing_ok=True)
            elif fault["problem"] == "settings_unreadable":
                fix["kept"] = self._keep_copy(path)
                atomic_json(path, SETTINGS)
            elif fault["problem"] in MISSING_ENTRIES:
                self._note_whole(path)
                continue
            else:
                document = catalog.documents[fault["document_id"]]
                sections, conventions = self._ensure_sections_and_conventions(document)
                self._keep_copy(path)
                if path == self._section_file(fault["document_id"]):
                    self._write_jsonl_atomic(path, sections)
                else:
                    atomic_json(path, conventions)
            self._note_whole(path)
            repaired.append(fix)
        return repaired

    def rebuild(self, *, control: TaskControl = TaskControl()):
        """Check every stored document against its source, repair what can be made again from what
        is stored, then rebuild the whole index.

        No single paper stops this: the result names the papers that stay set aside, and those
        whose text blocks are not what their source reads as (altered) or could not be compared.
        """
        altered, unchecked = self._compare_with_sources(control)
        repaired, failures = self._repair_papers(altered, control)
        control.on_progress({"phase": "indexing"})
        with self._naming_the_folder(), self.project.lock():
            self._undo_unfinished_imports()
            result = self._rebuild_locked(repair=True)
        mended = {fix["document_id"] for fix in repaired}
        set_aside = [
            {**paper, "not_repaired": failures[paper["document_id"]], "advice": IMPORT_AGAIN}
            if paper["document_id"] in failures
            else paper
            for paper in result["set_aside"]
        ]
        named = mended | {paper["document_id"] for paper in set_aside}
        return {
            **result,
            "repaired": repaired + result["repaired"],
            "set_aside": set_aside,
            "altered": [document_id for document_id in altered if document_id not in mended],
            "unchecked": [reason for document_id, reason in unchecked.items() if document_id not in named],
        }

    def _repair_papers(self, altered: list[str], control: TaskControl) -> tuple[list[dict], dict[str, str]]:
        """Make again what papers lack that are set aside, or whose text blocks are altered.

        Return what was repaired, and why the other papers that were tried could not be.
        """
        repaired: list[dict] = []
        failures: dict[str, str] = {}
        files: dict[str, str] = {}

        def rewrite_records() -> dict[str, dict]:
            with self.project.lock():
                self._undo_unfinished_imports()
                papers = [paper for paper in self._examine_papers()[1] if not paper.get("unreadable")]
                for paper in papers:
                    document_id = paper["document_id"]
                    files[document_id] = paper["file"]
                    if paper["problem"] in ("record_unreadable", "record_missing"):
                        failure = self._rewrite_record(document_id)
                        if failure is None:
                            repaired.append({"document_id": document_id, "file": paper["file"]})
                        else:
                            failures[document_id] = failure
            lacking_blocks = [paper["document_id"] for paper in papers if paper["problem"].startswith("blocks_")]
            files.update({document_id: f"catalog/blocks/{document_id}.jsonl" for document_id in altered})
            return {
                document_id: {"action": "extract", "library": str(self.root), "document_id": document_id}
                for document_id in [*lacking_blocks, *altered]
            }

        requests = control.run_exclusive(rewrite_records)
        if not requests:
            return repaired, failures
        for document_id, outcome in self._run_for_documents(requests, "checking", control):
            if isinstance(outcome, Exception):
                failure: str | None = str(outcome)
            else:
                failure = control.run_exclusive(
                    functools.partial(self._store_blocks_again, document_id, outcome["blocks"])
                )
            if failure is None:
                repaired.append({"document_id": document_id, "file": files[document_id]})
            else:
                failures[document_id] = failure
        return repaired, failures

    def _rewrite_record(self, document_id: str) -> str | None:
        """Write the lost record of a paper again from its stored files; return why that cannot be done."""
        snapshot = self._snapshot(document_id)
        stored = sorted(path for path in snapshot.rglob("*") if path.is_file() and not path.name.startswith("."))
        if not stored:
            return "its source files are missing as well"
        try:
            blocks = self._read_blocks(document_id)
        except MathSkillError:
            return "its text blocks cannot be read either"
        records = []
        for path in stored:
            name = path.relative_to(snapshot).as_posix()
            digest = sha256_file(path)
            records.append(
                {
                    "file_id": hashlib.sha256((name + digest).encode()).hexdigest()[:32],
                    "relative_path": f"sources/{document_id}/{name}",
                    "sha256": digest,
                    "bytes": path.stat().st_size,
                    "role": "source" if path.suffix.lower() in TEXT_EXTENSIONS else "attachment",
                    "file_version": None,
                    "availability": "present",
                }
            )
        # A copy that the Finder made of a source file belongs to none of the blocks.
        read = {block.get("file_id") for block in blocks}
        originals = {record["sha256"] for record in records if record["file_id"] in read}
        records = [record for record in records if record["file_id"] in read or record["sha256"] not in originals]
        record_file = self._doc(document_id)
        damaged = record_file.read_text(encoding="utf-8", errors="replace") if record_file.is_file() else ""

        def salvaged(key: str) -> str | None:
            """Return a text of the damaged record that can still be read."""
            match = re.search(rf'"{key}": ("(?:[^"\\]|\\.)*")', damaged)
            try:
                return json.loads(match.group(1)) if match else None
            except ValueError:
                return None

        written = datetime.fromtimestamp(self._block_file(document_id).stat().st_mtime, timezone.utc)
        document = {
            "schema_version": 1,
            "extractor_version": EXTRACTOR_VERSION,
            "document_id": document_id,
            "work_id": salvaged("work_id") or document_id,
            "title": salvaged("title") or (Path(records[0]["relative_path"]).stem if len(records) == 1 else document_id),
            "version_label": salvaged("version_label"),
            "relations": [],
            "origin_kind": blocks[0]["origin_kind"] if blocks else salvaged("origin_kind") or "literature",
            "files": records,
            "block_count": len(blocks),
            "external_processing_allowed": False,
            "registered_at": salvaged("registered_at") or written.isoformat(),
        }
        if salvaged("doc_role") in DOC_ROLES - {"auto"}:
            document["doc_role"] = salvaged("doc_role")
        if not self._blocks_match(document, blocks):
            return "its text blocks are not those of its source files"
        if record_file.exists():
            self._keep_copy(record_file)
        atomic_json(record_file, document)
        return None

    def _store_blocks_again(self, document_id: str, blocks: list[dict]) -> str | None:
        """Store the blocks extracted again from the source of a paper; return why they cannot be used."""
        with self.project.lock():
            document = read_json(self._doc(document_id))
            sections = self._stored_outline(document_id)[0] or []
            block_ids = {block["block_id"] for block in blocks}
            # Method cards, reviews and vectors name blocks by their IDs.
            if len(blocks) != document["block_count"] or not block_ids.issuperset(
                block_id for section in sections for block_id in section.get("child_block_ids", [])
            ):
                return "its source file reads differently now from when it was imported"
            path = self._block_file(document_id)
            if path.exists():
                self._keep_copy(path)
            self._write_jsonl_atomic(path, blocks)
        return None

    def _compare_with_sources(self, control: TaskControl) -> tuple[list[str], dict[str, str]]:
        """Extract every source again; return the documents whose block catalog differs, and why others failed."""
        requests = {
            d["document_id"]: {"action": "verify", "library": str(self.root), "document_id": d["document_id"]}
            for d in control.run_exclusive(self.list_documents)
        }
        altered: list[str] = []
        unchecked: dict[str, str] = {}
        for document_id, outcome in self._run_for_documents(requests, "checking", control):
            if isinstance(outcome, Exception):
                unchecked[document_id] = f"could not check {document_id}: {outcome}"
            elif not outcome["unaltered"]:
                altered.append(document_id)
        return sorted(altered), dict(sorted(unchecked.items()))

    def _damaged_documents(self, documents: list[dict]) -> list[str]:
        """Return the IDs whose source snapshot or block catalog no longer matches its record."""
        return [d["document_id"] for d in documents if self._examine_document(d)[0] is not None]

    def _inspect(self, altered: Collection[str] = ()) -> tuple[Faults | None, list[str]]:
        """Examine the library: return the single files that cannot be used, and what else is wrong."""
        issues: list[str] = []
        faults = None
        try:
            catalog = self._load_catalog()
            faults = catalog.faults
            issues.extend(f"block catalog integrity: {d}" for d in sorted(altered) if d in catalog.documents)

            def stale(kind: str, expected: list[dict], indexed: list[dict]) -> bool:
                """Whether a table lacks rows, or has others than those of what may come back."""
                id_key = VECTOR_KINDS[kind].id_key
                others = {row[id_key]: row for row in indexed}
                if len(others) < len(indexed) or any(others.pop(row[id_key], None) != row for row in expected):
                    return True
                return not all(faults.may_return(kind, row) for row in others.values())

            db = self._db()
            if stale("blocks", catalog.block_rows(), self._table_rows(db, "blocks")):
                issues.append("stale block index")
            if stale("cards", card_index_rows(catalog.cards), self._table_rows(db, "method_cards")):
                issues.append("stale method_cards index")
            if stale("radar", self._radar_rows(catalog.radar), self._table_rows(db, "radar")):
                issues.append("stale radar index")

            for profile, kind, vectors in catalog.vectors:
                table = self._table_rows(db, self._vector_table(profile["profile_id"], kind))
                if stale(kind, catalog.current(kind, vectors), table):
                    issues.append(f"stale {VECTOR_KINDS[kind].label}vector index: {profile['profile_id']}")

            for table_name in {"blocks", "method_cards", "radar"}.intersection(_table_names(db)):
                try:
                    db.open_table(table_name).search("photon", query_type="fts").limit(1).to_list()
                except Exception as exc:
                    issues.append(f"unusable search index: {table_name} ({exc})")
        except (OSError, ValueError, KeyError, RuntimeError, MathSkillError) as exc:
            issues.append(_index_failure(exc) or f"catalog/index error: {exc}")
        return faults, issues

    def verify(self, *, control: TaskControl = TaskControl()):
        """Compare every stored document with its source, and the index with the catalog."""
        try:
            altered, unchecked = self._compare_with_sources(control)
        except TaskCancelled:
            raise
        except (OSError, ValueError, KeyError):
            altered, unchecked = [], {}  # the checks below say why the catalog cannot be read
        control.on_progress({"phase": "indexing"})
        # This runs beside other requests and other kernels, and half of a write can look like
        # damage: only what is still wrong when nobody is writing is real.
        faults, issues = self._inspect(altered)
        if issues or faults != NO_FAULTS:
            with self.project.lock():
                try:
                    if self._undo_unfinished_imports():
                        self._rebuild_locked()
                except (OSError, ValueError, KeyError, RuntimeError):
                    pass  # the checks say what is wrong
                faults, issues = self._inspect(altered)
        faults = self._with_others(faults or NO_FAULTS)
        issues = faults.issues() + issues
        damaged = " ".join(issues)
        issues.extend(reason for document_id, reason in unchecked.items() if document_id not in damaged)
        return {
            "ok": not issues,
            "issues": issues,
            **({"set_aside": faults.set_aside} if faults.set_aside else {}),
            **({"problems": faults.problems} if faults.problems else {}),
        }

    def _assert_ready(self, *, needs_index: bool = True) -> None:
        """Refuse to read a damaged library, after finishing a write that was cut short before.

        Single files that cannot be used do not make a library damaged: it is read without them.
        A read of the catalog alone does not need the index either.
        """
        if self._is_current():
            return
        with self._state_lock:
            damage = self._damage
        if damage is None or not self._damage_persists(damage):
            with self.project.lock():  # another kernel may have been writing until now
                damage = self._find_damage()
                with self._state_lock:
                    self._damage = damage
        if damage is not None and (needs_index or not damage.index_only):
            raise DamagedLibrary(f"catalog/index integrity failed; run verify/rebuild ({damage.reason})")

    def _is_current(self) -> bool:
        return not self._unfinished_write_file().exists() and self._fast_manifest_matches()

    def _find_damage(self) -> Damage | None:
        faults = free_space = None
        try:
            with self._naming_the_folder():
                if self._undo_unfinished_imports():
                    self._rebuild_locked()
                if self._is_current():
                    return None
                faults, issues = self._inspect()
                if issues and faults is not None and faults.names() < self._faults().names():
                    # Something that was left out is whole again, and the index does not have it yet.
                    self._rebuild_locked()
                    return None
        except (OSError, ValueError, KeyError, RuntimeError) as exc:
            self._require_library()
            issues = [str(exc)]
            if "No space left on device" in issues[0]:
                free_space = self._free_space()
            if faults is None:
                faults, _ = self._inspect()
        if not issues:
            self._write_manifest_state(faults)
            return None
        if faults is not None:
            self._note_faults(faults)
        return Damage(_summarize(issues), self._library_state(), faults is not None, free_space)

    def _damage_persists(self, damage: Damage) -> bool:
        if damage.state is None or damage.state != self._library_state():
            return False
        # A repair takes half a minute in a large library: try it again when there is clearly more space.
        return damage.free_space is None or self._free_space() < 1.1 * damage.free_space + 1_000_000

    def _free_space(self) -> int:
        return shutil.disk_usage(self.root).free

    def _hit(self, document, block, match_type, **extra):
        return {**block, "work_id": document["work_id"], "title": document["title"], "match_type": match_type, **extra}

    @_reads_library
    def search(self, query, limit=5, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        self._assert_ready()
        return self._literal_hits(self._lazy_blocks(document_id=document_id), query, limit, document_id)

    def _literal_hits(self, blocks, query, limit, document_id=None) -> list[dict]:
        """Return the blocks with the words of the query, and then those with its English translation as a phrase."""
        # Prefer exact substrings; AND over whitespace terms is lexical only.
        needles = [query.casefold().strip()]
        if translated_terms(query):
            needles.append(in_english(query).casefold())
        needle_terms = [(translated, needle, needle.split()) for translated, needle in enumerate(needles)]

        def contains_term(text, term):
            if term in text and re.fullmatch(r"[a-z0-9_]+", term):
                return re.search(r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])", text) is not None
            return term in text

        def match_rank(raw_text: str):
            text = raw_text.casefold()
            for translated, needle, terms in needle_terms:
                if needle in text or (
                    len(terms) > 1 and not translated and all(contains_term(text, term) for term in terms)
                ):
                    return (translated, needle not in text, -sum(text.count(term) for term in terms))
            return None

        if isinstance(blocks, _LazyBlocks) and document_id is None and self._is_current():
            try:
                db = self._db()
                if "blocks" in _table_names(db):
                    tbl = db.open_table("blocks")
                    cols = tbl.search().select(["block_id", "document_id", "text"]).limit(tbl.count_rows())
                    ranked_ids: list[tuple[tuple, int, str]] = []
                    row_idx = 0
                    for batch in cols.to_batches():
                        for bid, raw_text in zip(batch["block_id"].to_pylist(), batch["text"].to_pylist()):
                            row_idx += 1
                            if bid not in blocks:
                                continue
                            score = match_rank(raw_text)
                            if score is not None:
                                ranked_ids.append((score, row_idx, bid))
                    ranked_ids.sort(key=lambda item: (item[0], item[1]))
                    return [self._hit(*blocks[bid], "lexical") for _, _, bid in ranked_ids[:limit]]
            except Exception:
                pass

        ranked = []
        iterable = blocks.values(document_id) if isinstance(blocks, _LazyBlocks) else blocks.values()
        for d, b in iterable:
            if document_id is not None and d["document_id"] != document_id:
                continue
            score = match_rank(b["text"])
            if score is not None:
                ranked.append((score, d, b))
        ranked.sort(key=lambda item: item[0])
        return [self._hit(d, b, "lexical") for _, d, b in ranked[:limit]]

    @_reads_library
    def fts_search(self, query: str, limit: int = 5, document_id: str | None = None) -> list[dict]:
        """BM25 Full-Text Search over normalized search_tokens while returning verbatim source quotes."""
        if document_id is not None:
            validate_id(document_id)
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        self._assert_ready()
        return self._fts_hits(self._lazy_blocks(document_id=document_id), query, limit, document_id)

    def _fts_hits(self, blocks, query: str, limit: int, document_id: str | None = None) -> list[dict]:
        """Return the best blocks for a query: those that print its formulas, and those that have its words."""
        formulas, rest = formulas_in(query)
        word_hits = self._word_hits(blocks, query, limit, document_id)
        asked = Question(with_english(rest, all_names=True))
        if not formulas or asked.is_instruction:
            return word_hits
        formula_hits = self._formula_hits(blocks, formulas, asked, limit, document_id)
        # The words of a formula are only letters and numbers, so a page that prints it comes first.
        rankings = [(formula_hits, 0.6), (word_hits, 0.4)]
        by_id = {hit["block_id"]: hit for ranking, _ in rankings for hit in ranking}
        fused = rrf_fuse([([hit["block_id"] for hit in ranking], weight) for ranking, weight in rankings])
        return [{**by_id[block_id], "rrf_score": round(score, 6)} for block_id, score in fused[:limit]]

    def _formula_hits(
        self, blocks, formulas: list[re.Pattern[str]], asked: Question, limit: int, document_id: str | None
    ) -> list[dict]:
        """Return the blocks that print all formulas, the most often first, if they are about what else is asked."""

        def count(text: str) -> int:
            times = [len(formula.findall(text)) for formula in formulas]
            return sum(times) if all(times) else 0

        if isinstance(blocks, _LazyBlocks) and document_id is None and self._is_current():
            try:
                db = self._db()
                if "blocks" in _table_names(db):
                    tbl = db.open_table("blocks")
                    cols = tbl.search().select(["block_id", "text"]).limit(tbl.count_rows())
                    matched_ids: list[tuple[int, str]] = []
                    for batch in cols.to_batches():
                        for bid, text in zip(batch["block_id"].to_pylist(), batch["text"].to_pylist()):
                            if bid in blocks and (times := count(text)):
                                matched_ids.append((times, bid))
                    matched_ids.sort(key=lambda item: -item[0])
                    results: list[dict] = []
                    for _, bid in matched_ids:
                        d, b = blocks[bid]
                        if count(main_text(b)) and (not asked.has_subject or asked.is_about(b)):
                            results.append(self._hit(d, b, "lexical"))
                            if len(results) >= limit:
                                break
                    return results
            except Exception:
                pass

        iterable = blocks.values(document_id) if isinstance(blocks, _LazyBlocks) else blocks.values()
        found = [
            (times, d, b)
            for d, b in iterable
            if document_id in (None, d["document_id"]) and (times := count(b["text"]))
        ]
        found.sort(key=lambda item: -item[0])
        about = (
            self._hit(d, b, "lexical")
            for _, d, b in found
            if document_id is not None or count(main_text(b)) and (not asked.has_subject or asked.is_about(b))
        )
        return list(itertools.islice(about, limit))

    def _word_hits(self, blocks, query: str, limit: int, document_id: str | None = None) -> list[dict]:
        """Return the best blocks for a query, searched in English as well if it has Chinese terms."""
        if not translated_terms(query):
            return self._bm25_hits(blocks, query, limit, document_id)
        # A term counts more the more names it has, so the ranking by first names leads.
        rankings = [
            self._bm25_hits(
                blocks, with_english(query, all_names=all_names), limit * 2, document_id, with_references=True
            )
            for all_names in (False, True)
        ]
        by_id = {hit["block_id"]: hit for ranking in reversed(rankings) for hit in ranking}
        fused = rrf_fuse(
            [([hit["block_id"] for hit in ranking], weight) for ranking, weight in zip(rankings, (0.7, 0.3))]
        )
        question = Question(with_english(query, all_names=True))
        hits: dict[str, dict] = {}
        for block_id, score in fused:
            hit = by_id[block_id]
            if document_id is None and not question.is_about(hit):
                # What a paper cites tells its subject, but the paper must have something to say about it.
                document = blocks[block_id][0]
                doc_blocks = (
                    blocks.doc_blocks(document["document_id"])
                    if isinstance(blocks, _LazyBlocks)
                    else [b for d, b in blocks.values() if d is document]
                )
                page = question.own_page(doc_blocks)
                if page is not None:
                    hit = self._hit(document, page, "fts_bm25", bm25_score=hit["bm25_score"])
                elif not question.is_name_of(document):
                    continue
            hits.setdefault(hit["block_id"], {**hit, "rrf_score": round(score, 6)})
        return list(hits.values())[:limit]

    @staticmethod
    def _only_about(query: str, hits: list[dict]) -> list[dict]:
        question = Question(with_english(query))
        return [hit for hit in hits if question.is_about(hit)]

    def _bm25_hits(
        self, blocks, query: str, limit: int, document_id: str | None = None, *, with_references: bool = False
    ) -> list[dict]:
        db = self._db()
        if "blocks" not in _table_names(db):
            return []
        q_tokens = " ".join(query_tokens(query))
        if not q_tokens:
            return []
        tbl = db.open_table("blocks")
        total = tbl.count_rows()
        candidates = max(limit * 8, 40) if document_id is None else total
        question = Question(query)
        out = []
        checked: set[str] = set()
        # For each paper of which a page was left out: its record and score if its name answers.
        named: dict[str, tuple[dict, float] | None] = {}

        def with_named() -> list[dict]:
            shown = {hit["document_id"] for hit in out}
            more = [found for paper, found in named.items() if found and paper not in shown][: limit - len(out)]
            if not more:
                return out
            if isinstance(blocks, _LazyBlocks):
                return out + [
                    self._hit(d, blocks.first_block(d["document_id"]), "fts_bm25", bm25_score=score)
                    for d, score in more
                ]
            first_pages: dict[str, dict] = {}
            for d, b in blocks.values():
                first_pages.setdefault(d["document_id"], b)
            return out + [self._hit(d, first_pages[d["document_id"]], "fts_bm25", bm25_score=score) for d, score in more]

        while True:
            q_builder = tbl.search(q_tokens, query_type="fts").select(
                ["block_id", "document_id", "search_tokens", "_score"]
            )
            if document_id is not None:
                # LanceDB misses matches when it filters before searching.
                q_builder = q_builder.where(f"document_id = '{document_id}'", prefilter=False)
            fts_rows = q_builder.limit(candidates).to_list()
            for row in fts_rows:
                bid = row["block_id"]
                if bid in checked:
                    continue
                checked.add(bid)
                if bid in blocks and (document_id is None or row["document_id"] == document_id):
                    # The words of the index tell it without reading the page when not even they answer.
                    if document_id is None and not question.is_matched_by(row["search_tokens"].split()):
                        row_doc_id = row["document_id"]
                        if row_doc_id not in named:
                            d = blocks._doc_map[row_doc_id] if isinstance(blocks, _LazyBlocks) else blocks[bid][0]
                            score = float(row.get("_score", 0.0))
                            named[row_doc_id] = (d, score) if question.is_name_of(d) else None
                        continue
                    d, b = blocks[bid]
                    if document_id is None and not question.is_about(b, with_references=with_references):
                        if d["document_id"] not in named:
                            score = float(row.get("_score", 0.0))
                            named[d["document_id"]] = (d, score) if question.is_name_of(d) else None
                        continue
                    out.append(self._hit(d, b, "fts_bm25", bm25_score=float(row.get("_score", 0.0))))
                    if len(out) >= limit:
                        return out
            if len(fts_rows) < candidates or candidates >= total:
                return with_named()
            # A name is cited on hundreds of pages of references, which rank before the pages about it.
            candidates *= 4

    @_reads_library
    def find_blocks(self, block_ids: Collection[str]) -> list[dict]:
        """Return the blocks of this library among block_ids, each backed by an intact source."""
        for block_id in block_ids:
            validate_id(block_id)
        self._assert_ready(needs_index=False)
        lazy = self._lazy_blocks()
        found = [item for block_id in block_ids if (item := lazy.get(block_id)) is not None]
        cited = {d["document_id"]: d for d, _ in found}
        changed = [document_id for document_id, d in cited.items() if not self._document_integrity(d)]
        if changed:
            raise MathSkillError(f"source snapshot integrity failed: {_summarize(changed)}")
        return [self._hit(d, b, "catalog") for d, b in found]

    @_reads_library
    def has_blocks(self, block_ids: list) -> bool:
        """Tell whether one of these is a block of this library."""
        self._assert_ready(needs_index=False)
        doc_map = {d["document_id"]: d for d in self.list_documents()}
        block_to_doc = self._block_doc_map(doc_map)
        return any(isinstance(block_id, str) and block_id in block_to_doc for block_id in block_ids)

    def get_block(self, block_id):
        found = self.find_blocks([block_id])
        if not found:
            raise MathSkillError(f"block not found: {block_id}")
        return found[0]

    def list_profiles(self) -> list[dict]:
        """Return the embedding profiles that can be used."""
        return self._read_profiles()[0]

    def _read_profiles(self) -> tuple[list[dict], list[dict]]:
        """Return the embedding profiles that can be used, and what is wrong with the other files."""
        profiles: list[dict] = []
        faults: list[dict] = []
        for path in sorted(self.project.path("catalog/embedding-profiles").glob("*.json")):
            if path.name.startswith("."):
                continue
            file = "catalog/embedding-profiles/" + path.name
            try:
                validate_id(path.stem)
            except MathSkillError:
                faults.append(_fault("stray_file", file))
                continue
            try:
                profile = read_json(self.project.path(file, must_exist=True))
                self._validate_profile(profile)
            except MathSkillError as exc:
                faults.append(_unreadable("profile_unreadable", file, None, exc))
                continue
            if profile["profile_id"] == path.stem:
                profiles.append(profile)
            else:
                faults.append(_fault("stray_file", file))
        return profiles, faults

    def _profile_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/embedding-profiles/" + profile_id + ".json")

    def get_profile(self, profile_id):
        path = self._profile_path(profile_id)
        if not path.is_file():
            raise MathSkillError("unknown vector profile")
        profile = read_json(path)
        self._validate_profile(profile)
        return profile

    def save_profile(self, profile):
        self._validate_profile(profile)
        with self._writing():
            if not self._has_profile(profile):
                self._bring_index_up_to_date()
                with self._changing_catalog():
                    self._create_profile(profile)
            return profile

    def _has_profile(self, profile: dict) -> bool:
        """Whether the profile is stored; a damaged file of it counts as none."""
        profiles, faults = self._read_profiles()
        file = self._relative(self._profile_path(profile["profile_id"]))
        _require_opened(fault for fault in faults if fault["file"] == file)
        stored = [p for p in profiles if p["profile_id"] == profile["profile_id"]]
        if stored and stored != [profile]:
            raise MathSkillError("vector profile ID has changed configuration")
        return bool(stored)

    def _create_profile(self, profile: dict) -> None:
        path = self._profile_path(profile["profile_id"])
        if path.exists():  # damaged: its vectors are used again
            self._keep_copy(path)
            atomic_json(path, profile)
            self._rebuild_locked()
            return
        # Without a profile, vectors under its ID are what a write that was cut short left behind.
        for kind in VECTOR_KINDS:
            for suffix in (".parquet", ".jsonl"):
                self._vector_path(profile["profile_id"], kind, suffix).unlink(missing_ok=True)
        self._write_jsonl_atomic(self._vector_path(profile["profile_id"], "blocks", ".jsonl"), [])
        atomic_json(path, profile)

    def _vector_table(self, profile_id: str, kind: str = "blocks") -> str:
        validate_id(profile_id)
        return VECTOR_KINDS[kind].table_prefix + hashlib.sha256(profile_id.encode()).hexdigest()[:32]

    @staticmethod
    def _distance_to_similarity(distance: float, profile: dict) -> float:
        metric = profile.get("metric", "cosine")
        if metric in {"cosine", "dot"}:
            return max(0.0, min(1.0, 1.0 - distance))
        if metric == "l2" and profile.get("normalization") == "l2":
            # On the unit sphere, squared L2 distance satisfies ||u - v||^2 = 2 * (1 - cos(u, v))
            return max(0.0, min(1.0, 1.0 - distance / 2.0))
        return max(0.0, min(1.0, 1.0 / (1.0 + max(0.0, distance))))

    @staticmethod
    def _validated_vector(vector, dimension):
        if (
            not isinstance(vector, (list, tuple))
            or len(vector) != dimension
            or not all(isinstance(x, (float, int)) and not isinstance(x, bool) and math.isfinite(x) for x in vector)
        ):
            raise MathSkillError("vector dimension or finite numeric values invalid")
        try:
            values = [struct.unpack("<f", struct.pack("<f", float(x)))[0] for x in vector]
        except (OverflowError, ValueError, TypeError) as exc:
            raise MathSkillError("vector value outside float32 range") from exc
        if not all(math.isfinite(x) for x in values):
            raise MathSkillError("vector value outside finite float32 range")
        return values

    @staticmethod
    def _validate_profile(profile):
        required = {
            "profile_id",
            "provider",
            "model",
            "revision",
            "dimension",
            "dtype",
            "metric",
            "normalization",
            "document_prefix",
            "query_prefix",
            "preprocessing_version",
        }
        if (
            not isinstance(profile, dict)
            or not required.issubset(profile)
            or type(profile["dimension"]) is not int
            or profile["dimension"] < 1
        ):
            raise MathSkillError("incomplete vector profile")
        profile_id = profile["profile_id"]
        validate_id(profile_id)
        if (
            profile["provider"] not in {"manual", "local_sentence_transformers", "local_onnx", "openai_compatible"}
            or profile["dtype"] != "float32"
            or profile["normalization"] not in {"none", "l2"}
            or profile["metric"] not in {"l2", "cosine", "dot"}
            or not all(
                isinstance(profile[k], str)
                for k in ("model", "revision", "document_prefix", "query_prefix", "preprocessing_version")
            )
            or not profile["model"]
            or not profile["revision"]
            or not profile["preprocessing_version"]
        ):
            raise MathSkillError("unsupported or incomplete vector profile")

    def _normalize_vec_for_profile(self, values: list[float], profile: dict) -> list[float]:
        norm = math.hypot(*values)
        if (profile["metric"] == "cosine" or profile["normalization"] == "l2") and norm == 0:
            raise MathSkillError("zero vector cannot be normalized or compared by cosine")
        if profile["normalization"] == "l2":
            return self._validated_vector([x / norm for x in values], profile["dimension"])
        return values

    def add_vectors(self, profile, records):
        """Store vectors of text blocks."""
        return {"profile_id": profile["profile_id"], "count": self._store_vectors(profile, "blocks", records)}

    def add_card_vectors(self, profile, records):
        """Store Track-2 de-jargonized method-card vectors."""
        return {"profile_id": profile["profile_id"], "card_vectors": self._store_vectors(profile, "cards", records)}

    def add_radar_vectors(self, profile, records):
        """Store Track-0 L0 discovery radar vectors (non-citable)."""
        return {"profile_id": profile["profile_id"], "radar_vectors": self._store_vectors(profile, "radar", records)}

    def _store_vectors(self, profile: dict, kind: str, records: list[dict]) -> int:
        """Add or replace vectors of a profile and return how many of this kind it then has."""
        self._validate_profile(profile)
        with self._writing():
            id_key = VECTOR_KINDS[kind].id_key
            if kind == "blocks":
                documents_by_id = {b["block_id"]: b["document_id"] for b in self.list_blocks()}
            elif kind == "cards":
                documents_by_id = {c["card_id"]: c["document_id"] for c in self.list_method_cards()}
            else:
                documents_by_id = {r["radar_id"]: "" for r in self.list_radar()}
            added: dict[str, dict] = {}
            for record in records:
                item_id = record[id_key]
                if item_id not in documents_by_id:
                    raise MathSkillError(f"unknown {id_key}: {item_id}")
                values = self._normalize_vec_for_profile(
                    self._validated_vector(record["vector"], profile["dimension"]), profile
                )
                added[item_id] = {id_key: item_id, "document_id": documents_by_id[item_id], "vector": values}
            if not added:
                raise MathSkillError(f"no {VECTOR_KINDS[kind].label}vector records")
            is_new = not self._has_profile(profile)
            self._bring_index_up_to_date()
            with self._changing_catalog():
                if is_new:
                    self._create_profile(profile)
                rows = {row[id_key]: row for row in self._vector_rows(profile["profile_id"], kind)}
                rows.update(added)
                self._write_vector_catalog(profile, kind, list(rows.values()))
                self._write_vector_table(profile, kind, list(rows.values()))
            return len(rows)

    @_reads_library
    def vector_search(self, vector, profile_id, limit=5, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        if limit < 1:
            raise MathSkillError("positive limit required")
        self._assert_ready()
        return self._vector_hits(self._lazy_blocks(document_id=document_id), vector, profile_id, limit, document_id)

    def _vector_hits(self, blocks, vector, profile_id, limit, document_id=None):
        profile_path = self._profile_path(profile_id)
        if not profile_path.exists():
            raise MathSkillError("unknown vector profile")
        profile = read_json(profile_path)
        query = self._normalize_vec_for_profile(self._validated_vector(vector, profile["dimension"]), profile)
        db = self._db()
        table_name = self._vector_table(profile_id)
        if table_name not in _table_names(db):
            raise MathSkillError("vector index missing; add vectors again")
        tbl = db.open_table(table_name)
        q_builder = tbl.search(query).metric(profile["metric"])
        if document_id is not None:
            q_builder = q_builder.where(f"document_id = '{document_id}'", prefilter=True)
        indexed = q_builder.limit(limit).to_list()
        return [
            self._hit(*blocks[row["block_id"]], "vector", profile_id=profile_id, distance=row["_distance"])
            for row in indexed
            if row["block_id"] in blocks and (document_id is None or row["document_id"] == document_id)
        ][:limit]

    @_reads_library
    def hybrid_search(
        self,
        query: str,
        vector: list[float],
        profile_id: str,
        limit: int = 5,
        document_id: str | None = None,
        lex_weight: float = 0.5,
    ) -> list[dict]:
        """Fuse exact lexical, BM25 FTS, and dense vector ranks via Reciprocal Rank Fusion."""
        if document_id is not None:
            validate_id(document_id)
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        self._assert_ready()
        return self._hybrid_hits(
            self._lazy_blocks(document_id=document_id), query, vector, profile_id, limit, document_id, lex_weight
        )

    def _hybrid_hits(self, blocks, query, vector, profile_id, limit, document_id=None, lex_weight=0.5) -> list[dict]:
        lw = max(0.0, min(1.0, float(lex_weight)))
        vw = 1.0 - lw
        pool_k = max(limit * 4, 20)
        vec_hits = self._vector_hits(blocks, vector, profile_id, pool_k, document_id)
        fts_hits = self._fts_hits(blocks, query, pool_k, document_id)
        lex_hits = self._literal_hits(blocks, query, pool_k, document_id)
        if document_id is None:
            vec_hits = [hit for hit in vec_hits if main_text(hit).strip()]
            lex_hits = self._only_about(query, lex_hits)

        fused = rrf_fuse(
            [
                ([h["block_id"] for h in lex_hits], lw * 0.6),
                ([h["block_id"] for h in fts_hits], lw * 0.4),
                ([h["block_id"] for h in vec_hits], vw),
            ]
        )
        dist_map = {h["block_id"]: h["distance"] for h in vec_hits}
        out = []
        for bid, score in fused[:limit]:
            if bid in blocks:
                d, b = blocks[bid]
                extra = {"profile_id": profile_id, "rrf_score": round(score, 6)}
                if bid in dist_map:
                    extra["distance"] = dist_map[bid]
                out.append(self._hit(d, b, "hybrid_rrf", **extra))
        return out

    def _find_in_documents(self, tokens: set[str]) -> dict[str, set[str]]:
        """Return which of the tokens the block index holds for each document."""
        found: dict[str, set[str]] = {}
        db = self._db()
        if "blocks" not in _table_names(db):
            return found
        table = db.open_table("blocks")
        columns = table.search().select(["document_id", "search_tokens"]).limit(table.count_rows())
        for batch in columns.to_batches():
            for document_id, text in zip(batch["document_id"].to_pylist(), batch["search_tokens"].to_pylist()):
                found.setdefault(document_id, set()).update(tokens.intersection(text.split()))
        return found

    @_reads_library
    def route_search(
        self,
        raw_query: str,
        *,
        abstract_query: str | None = None,
        current_domain: str | None = None,
        lambda_inspire: float = 0.35,
        mmr_diversity: float = 0.45,
        slots: tuple[int, int, int] = (3, 2, 3),
        profile_id: str | None = None,
        raw_vector: list[float] | None = None,
        abstract_vector: list[float] | None = None,
        include_radar: bool = False,
        exclude_same_context: bool = False,
    ) -> dict:
        """Execute Three-Channel Dynamic Routing (A: Relevance, M: Framework Bridge, B: Cross-Domain Inspiration)."""
        if not isinstance(raw_query, str) or not raw_query.strip():
            raise MathSkillError("nonempty raw_query required")
        if len(slots) != 3 or any(s < 0 for s in slots) or sum(slots) < 1:
            raise MathSkillError("slots must be three non-negative integers with positive sum")
        self._assert_ready()
        slot_a, slot_m, slot_b = slots

        documents = self.list_documents()
        doc_map = {d["document_id"]: d for d in documents}
        block_to_doc = self._block_doc_map(doc_map)
        blocks = _LazyBlocks(self, doc_map, block_to_doc)

        @functools.cache
        def outline(document_id: str) -> tuple[dict[str, dict], dict]:
            """Return the section of each block, and the conventions, of one document."""
            sections, conventions = self._ensure_sections_and_conventions(doc_map[document_id])
            section_by_block: dict[str, dict] = {}
            for section in sections:
                for block_id in section.get("child_block_ids", []):
                    section_by_block.setdefault(block_id, section)
            return section_by_block, conventions

        # Channel A: Direct Relevance over raw blocks
        pool_a = max(slot_a * 4, 12)
        terms = translated_terms(raw_query)
        if profile_id and raw_vector is not None:
            raw_a = self._hybrid_hits(blocks, raw_query, raw_vector, profile_id, pool_a)
        else:
            lex_a = self._only_about(raw_query, self._literal_hits(blocks, raw_query, pool_a))
            fts_a = self._fts_hits(blocks, raw_query, pool_a)
            fused_a = rrf_fuse([([h["block_id"] for h in lex_a], 0.55), ([h["block_id"] for h in fts_a], 0.45)])
            hit_lookup = {h["block_id"]: h for h in fts_a + lex_a}
            raw_a = []
            for bid, rrf_s in fused_a:
                if bid in hit_lookup:
                    raw_a.append({**hit_lookup[bid], "rrf_score": round(rrf_s, 6)})

        if terms:
            # Papers match a translated question on many pages, so show the best page of each.
            best_pages: dict[str, dict] = {}
            for hit in raw_a:
                best_pages.setdefault(hit["document_id"], hit)
            raw_a = list(best_pages.values())

        channel_a = []
        for h in raw_a[: max(slot_a, 1)]:
            section_by_block, conventions = outline(h["document_id"])
            sec = section_by_block.get(h["block_id"])
            channel_a.append(
                {
                    **h,
                    "channel": "A",
                    "result_role": "direct_source_candidate",
                    "section": {
                        "section_id": sec["section_id"],
                        "section_title": sec["section_title"],
                        "doc_role": sec["doc_role"],
                        "parse_quality": sec["parse_quality"],
                    }
                    if sec
                    else None,
                    "conventions": conventions,
                }
            )

        # Gather Method Cards (auto-synthesizing in-memory fallback if card-extract wasn't run yet)
        cards = self._read_all_cards_raw(doc_map, _BlockOwnerView(block_to_doc))
        covered_docs = {c["document_id"] for c in cards}
        for did, d in doc_map.items():
            if did not in covered_docs:
                d_blocks = blocks.doc_blocks(did)
                secs, _ = self._ensure_sections_and_conventions(d, d_blocks)
                cards.extend(
                    extract_section_cards(
                        d, secs, d_blocks, project_root=self.project.root
                    )
                )

        # FTS & optional dense vector similarities over method_cards
        db = self._db()
        fts_card_ranks: dict[str, int] = {}
        eff_abs = (abstract_query or "").strip() or raw_query
        if "method_cards" in _table_names(db):
            q_tok = tokenize_for_fts(with_english(eff_abs), is_query=True)
            if q_tok:
                c_fts = db.open_table("method_cards").search(q_tok, query_type="fts").limit(50).to_list()
                for rank_idx, row in enumerate(c_fts, 1):
                    fts_card_ranks[row["card_id"]] = rank_idx

        vec_card_sims: dict[str, float] = {}
        if profile_id and abstract_vector is not None:
            profile = self.get_profile(profile_id)
            q_vec = self._normalize_vec_for_profile(
                self._validated_vector(abstract_vector, profile["dimension"]), profile
            )
            ctname = self._vector_table(profile_id, "cards")
            if ctname in _table_names(db):
                c_vec_rows = db.open_table(ctname).search(q_vec).metric(profile["metric"]).limit(50).to_list()
                for row in c_vec_rows:
                    dist = float(row.get("_distance", 1.0))
                    vec_card_sims[row["card_id"]] = self._distance_to_similarity(dist, profile)
            if include_radar:
                rtname = self._vector_table(profile_id, "radar")
                if rtname in _table_names(db):
                    r_vec_rows = db.open_table(rtname).search(q_vec).metric(profile["metric"]).limit(50).to_list()
                    for row in r_vec_rows:
                        dist = float(row.get("_distance", 1.0))
                        vec_card_sims[row["radar_id"]] = self._distance_to_similarity(dist, profile)

        radar_entries = self._read_radar_raw() if include_radar else None

        routed = score_router_channels(
            raw_query=with_english(raw_query),
            abstract_query=abstract_query and with_english(abstract_query),
            current_domain=current_domain,
            lambda_inspire=lambda_inspire,
            mmr_diversity=mmr_diversity,
            slots=(slot_a, slot_m, slot_b),
            channel_a_hits=channel_a,
            cards=cards,
            find_in_documents=self._find_in_documents,
            conventions_of=lambda document_id: outline(document_id)[1],
            fts_card_ranks=fts_card_ranks,
            vec_card_sims=vec_card_sims,
            radar_entries=radar_entries,
            exclude_same_context=exclude_same_context,
        )
        routed["query_plan"].update(raw_query=raw_query, translated_terms=terms)
        return routed
