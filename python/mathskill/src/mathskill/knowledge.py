"""Immutable source catalog, dual-track method projections, L0 radar, and LanceDB search."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import struct
import tempfile
import uuid
from datetime import datetime, timezone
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
from .core import RESERVED_NAMES, MathSkillError, atomic_json, read_json, sha256_file, validate_id
from .ingestion import extract, wanted
from .normalization import tokenize_for_fts
from .radar import collect_radar_candidates, scan_file_envelope
from .retrieval import rrf_fuse, score_router_channels
from .sections import DOC_ROLES, extract_conventions, extract_sections_for_document

EXTRACTOR_VERSION = "1.0"
ANN_INDEX_THRESHOLD = 20_000
JSONL_COMPAT_ROW_LIMIT = 256
SUPPORTED_SOURCE_SUFFIXES = {".md", ".markdown", ".txt", ".tex", ".pdf"}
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
        base = ascii_slug[:60]
    candidate = base
    counter = 2
    while candidate in existing_ids:
        candidate = f"{base[:50]}-{counter}"
        counter += 1
    return validate_id(candidate)

FTS_CONFIG = (
    FTS(
        with_position=True,
        base_tokenizer="whitespace",
        lower_case=True,
        stem=False,
        remove_stop_words=False,
        ascii_folding=False,
    )
    if FTS is not None
    else None
)


def _compute_block_id(chunk_without_id: dict) -> str:
    body = {k: v for k, v in chunk_without_id.items() if k != "block_id"}
    return hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:32]


def _table_names(db) -> list[str]:
    """Return table names across LanceDB 0.25.x (table_names) and 0.41.x (list_tables)."""
    res = db.list_tables() if hasattr(db, "list_tables") else db.table_names()
    if hasattr(res, "tables"):
        return list(res.tables)
    return list(res)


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
        with_position=True,
        base_tokenizer="whitespace",
        lower_case=True,
        stem=False,
        remove_stop_words=False,
        ascii_folding=False,
        replace=True,
    )


class KnowledgeBase:
    def __init__(self, project):
        self.project = project
        self.root = project.root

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
        return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]

    @staticmethod
    def _write_jsonl_atomic(path: Path, rows: list[dict]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                for row in rows:
                    handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp, path)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)

    def _all(self):
        documents = self.list_documents()
        return [(d, b) for d in documents for b in self._read_blocks(d["document_id"])]

    def list_documents(self):
        if not self._documents().exists():
            return []
        documents = []
        for candidate in sorted(self._documents().glob("*.json")):
            path = self.project.path("catalog/documents/" + candidate.name, must_exist=True)
            if path.is_symlink() or not path.is_file():
                raise MathSkillError("invalid document catalog path")
            document = read_json(path)
            if (
                not isinstance(document, dict)
                or document.get("schema_version") != 1
                or document.get("extractor_version") != EXTRACTOR_VERSION
                or document.get("document_id") != candidate.stem
            ):
                raise MathSkillError("unsupported or malformed document catalog; explicit migration required")
            documents.append(document)
        return documents

    def list_blocks(self, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        self._assert_ready()
        return [
            self._hit(d, b, "catalog")
            for d, b in self._all()
            if document_id is None or d["document_id"] == document_id
        ]

    def _input_files(self, source, *, allow_external_source: bool = False):
        raw = Path(source).expanduser()
        if allow_external_source:
            if not raw.exists() or raw.is_symlink():
                raise MathSkillError("source does not exist or is a symbolic link")
            path = raw.resolve(strict=True)
        else:
            if raw.is_absolute():
                try:
                    raw = raw.relative_to(self.root)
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
            return path, [path]
        files = []
        for parent, dirs, names in os.walk(path, followlinks=False):
            for name in dirs + names:
                entry = Path(parent) / name
                if entry.is_symlink() or (entry.is_dir() and os.path.realpath(entry) != str(entry.absolute())):
                    raise MathSkillError(f"linked source path is not allowed: {entry}")
            dirs[:] = [d for d in dirs if wanted(Path(d))]
            files.extend(Path(parent) / n for n in names if wanted(Path(n)))
        if not files:
            raise MathSkillError("source package has no usable files")
        return path, sorted(files)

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
        auto_extract_cards: bool = False,
    ):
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
        source_path, files = self._input_files(source, allow_external_source=allow_external_source)
        if source_path.is_file():
            relpaths = [Path(source_path.name)]
        else:
            relpaths = [f.relative_to(source_path) for f in files]
        manifest = [(rel.as_posix(), sha256_file(f), f.stat().st_size) for rel, f in zip(relpaths, files)]
        if len({row[0].casefold() for row in manifest}) != len(manifest):
            raise MathSkillError("duplicate input paths")
        with self.project.lock():
            existing_path = self._doc(document_id)
            if existing_path.exists():
                current = read_json(existing_path)
                old = [
                    (
                        Path(f["relative_path"]).relative_to(Path("sources") / document_id).as_posix(),
                        f["sha256"],
                        f["bytes"],
                    )
                    for f in current["files"]
                ]
                if old != manifest:
                    raise MathSkillError("document_id already identifies different bytes; choose a new version ID")
                if (
                    work_id is not None and work_id != current["work_id"]
                    or version_label is not None and version_label != current["version_label"]
                    or relations is not None and relations != current.get("relations", [])
                    or origin_kind != current["origin_kind"]
                    or title is not None and title != current["title"]
                    or (doc_role is not None and doc_role != "auto" and doc_role != current.get("doc_role"))
                ):
                    raise MathSkillError("document_id already has different metadata")
                if not self._document_integrity(current):
                    raise MathSkillError("existing snapshot integrity failed")
                if auto_extract_cards and not self._card_file(document_id).is_file():
                    doc_blocks = self._read_blocks(document_id)
                    secs, _ = self._ensure_sections_and_conventions(current, doc_blocks)
                    heuristic_cards = extract_section_cards(
                        current, secs, doc_blocks, project_root=self.project.root
                    )
                    if heuristic_cards:
                        self._write_jsonl_atomic(
                            self._card_file(document_id),
                            sorted(heuristic_cards, key=lambda c: c["card_id"]),
                        )
                        if rebuild_index:
                            self._rebuild_locked(deep=False)
                return current
            snapshot = self._snapshot(document_id)
            if snapshot.exists() or snapshot.is_symlink():
                raise MathSkillError("snapshot path already exists without a catalog record")
            if self._block_file(document_id).exists() or self._block_file(document_id).is_symlink():
                raise MathSkillError("block catalog path already exists without a document record")
            stage = self.project.path("sources/.staging-" + uuid.uuid4().hex)
            stage.mkdir(parents=True, exist_ok=False)
            try:
                records = []
                blocks = []
                for (name, digest, size), source_file, relpath in zip(manifest, files, relpaths):
                    target = stage / relpath
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source_file, target)
                    if sha256_file(target) != digest or target.stat().st_size != size:
                        raise MathSkillError("source changed during ingestion")
                    record = {
                        "file_id": hashlib.sha256((name + digest).encode()).hexdigest()[:32],
                        "relative_path": (Path("sources") / document_id / relpath).as_posix(),
                        "sha256": digest,
                        "bytes": size,
                        "role": "source"
                        if source_file.suffix.lower() in SUPPORTED_SOURCE_SUFFIXES
                        else "attachment",
                        "file_version": None,
                        "availability": "present",
                    }
                    records.append(record)
                    for chunk in extract(target, document_id, record, origin_kind):
                        chunk["block_id"] = _compute_block_id(chunk)
                        blocks.append(chunk)
                document = {
                    "schema_version": 1,
                    "extractor_version": EXTRACTOR_VERSION,
                    "document_id": document_id,
                    "work_id": work_id or document_id,
                    "title": title or source_path.stem,
                    "version_label": version_label,
                    "relations": relations or [],
                    "origin_kind": origin_kind,
                    "files": records,
                    "block_count": len(blocks),
                    "external_processing_allowed": False,
                    "registered_at": datetime.now(timezone.utc).isoformat(),
                }
                if doc_role is not None and doc_role != "auto":
                    document["doc_role"] = doc_role
                self._blocks().mkdir(parents=True, exist_ok=True)
                self._documents().mkdir(parents=True, exist_ok=True)
                # The immutable bytes are committed before any citation-bearing metadata.
                stage.rename(snapshot)
                try:
                    with self._block_file(document_id).open("x", encoding="utf-8") as stream:
                        for block in blocks:
                            stream.write(json.dumps(block, ensure_ascii=False, sort_keys=True) + "\n")
                    atomic_json(existing_path, document)
                    sections = extract_sections_for_document(self.root, document, blocks, explicit_doc_role=doc_role)
                    conventions = extract_conventions(document, blocks)
                    self._write_jsonl_atomic(self._section_file(document_id), sections)
                    atomic_json(self._convention_file(document_id), conventions)
                    if auto_extract_cards:
                        heuristic_cards = extract_section_cards(
                            document, sections, blocks, project_root=self.project.root
                        )
                        if heuristic_cards:
                            self._write_jsonl_atomic(
                                self._card_file(document_id),
                                sorted(heuristic_cards, key=lambda c: c["card_id"]),
                            )
                    if rebuild_index:
                        self._rebuild_locked(deep=False)
                    return document
                except Exception:
                    # Only rollback files created by this transaction; never an existing ID.
                    existing_path.unlink(missing_ok=True)
                    self._block_file(document_id).unlink(missing_ok=True)
                    self._section_file(document_id).unlink(missing_ok=True)
                    self._convention_file(document_id).unlink(missing_ok=True)
                    self._card_file(document_id).unlink(missing_ok=True)
                    shutil.rmtree(snapshot, ignore_errors=True)
                    raise
            finally:
                if stage.exists():
                    shutil.rmtree(stage, ignore_errors=True)

    def batch_ingest(
        self,
        sources: list[str | Path],
        *,
        doc_role: str = "auto",
        origin_kind: str = "literature",
        allow_external_source: bool = True,
        auto_extract_cards: bool = True,
    ) -> dict:
        """Idempotently ingest multiple files or literature folders with automatic card extraction."""
        if not isinstance(sources, list) or not sources:
            raise MathSkillError("sources must be a non-empty list of file or directory paths")

        discovered: list[Path] = []
        failed: list[dict] = []
        seen_paths: set[str] = set()

        for raw_src in sources:
            try:
                p = Path(str(raw_src)).expanduser()
                if not p.exists() or p.is_symlink():
                    failed.append({"source": str(raw_src), "error": "Source does not exist or is a symbolic link"})
                    continue
                resolved = p.resolve(strict=True)
                if resolved.is_file():
                    if resolved.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
                        failed.append({"source": str(raw_src), "error": f"Unsupported file type: {resolved.suffix}"})
                        continue
                    key = str(resolved).casefold()
                    if key not in seen_paths:
                        seen_paths.add(key)
                        discovered.append(resolved)
                elif resolved.is_dir():
                    for parent, dirs, names in os.walk(resolved, followlinks=False):
                        dirs[:] = sorted(
                            d
                            for d in dirs
                            if not d.startswith(".")
                            and d not in IGNORED_BATCH_DIRS
                            and not (Path(parent) / d).is_symlink()
                        )
                        for name in sorted(names):
                            if name.startswith("."):
                                continue
                            fp = Path(parent) / name
                            if fp.is_symlink() or fp.suffix.lower() not in SUPPORTED_SOURCE_SUFFIXES:
                                continue
                            key = str(fp.resolve()).casefold()
                            if key not in seen_paths:
                                seen_paths.add(key)
                                discovered.append(fp)
            except Exception as exc:
                failed.append({"source": str(raw_src), "error": str(exc)})

        existing_docs = self.list_documents()
        existing_ids = {d["document_id"] for d in existing_docs}
        existing_sha_to_doc: dict[str, str] = {}
        for d in existing_docs:
            files = d.get("files") or []
            if len(files) == 1 and files[0].get("sha256"):
                existing_sha_to_doc[files[0]["sha256"]] = d["document_id"]

        ingested: list[dict] = []
        skipped: list[dict] = []
        blocks_added = 0
        cards_created = 0

        for file_path in discovered:
            try:
                digest = sha256_file(file_path)
                if digest in existing_sha_to_doc:
                    skipped.append(
                        {
                            "source": str(file_path),
                            "document_id": existing_sha_to_doc[digest],
                            "reason": "already_ingested",
                        }
                    )
                    continue
                doc_id = safe_document_id_for_path(file_path, existing_ids, content_sha256=digest)
                doc = self.ingest(
                    str(file_path),
                    doc_id,
                    title=file_path.stem,
                    origin_kind=origin_kind,
                    doc_role=doc_role,
                    rebuild_index=False,
                    allow_external_source=allow_external_source,
                    auto_extract_cards=auto_extract_cards,
                )
                existing_ids.add(doc_id)
                existing_sha_to_doc[digest] = doc_id
                doc_cards = 0
                card_path = self._card_file(doc_id)
                if card_path.is_file():
                    doc_cards = sum(1 for ln in card_path.read_text(encoding="utf-8").splitlines() if ln.strip())
                blocks_added += int(doc.get("block_count", 0))
                cards_created += doc_cards
                ingested.append(
                    {
                        "document_id": doc_id,
                        "title": doc["title"],
                        "block_count": doc.get("block_count", 0),
                        "cards_created": doc_cards,
                        "source": str(file_path),
                    }
                )
            except Exception as exc:
                failed.append({"source": str(file_path), "error": str(exc)})

        if ingested:
            with self.project.lock():
                self._rebuild_locked(deep=False)

        return {
            "ingested": ingested,
            "skipped": skipped,
            "failed": failed,
            "ingested_count": len(ingested),
            "skipped_count": len(skipped),
            "failed_count": len(failed),
            "blocks_added": blocks_added,
            "cards_created": cards_created,
        }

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

    def _fast_block_catalog_integrity(self, document):
        """Verify block self-hashes, file hashes, and counts without re-running PDF/TeX parsers."""
        try:
            actual = self._read_blocks(document["document_id"])
            if len(actual) != document["block_count"]:
                return False
            file_map = {f["file_id"]: f for f in document["files"]}
            for block in actual:
                fid = block.get("file_id")
                if (
                    fid not in file_map
                    or block.get("document_id") != document["document_id"]
                    or block.get("relative_path") != file_map[fid]["relative_path"]
                    or block.get("file_sha256") != file_map[fid]["sha256"]
                    or block.get("block_id") != _compute_block_id(block)
                ):
                    return False
            return True
        except (OSError, ValueError, KeyError, MathSkillError):
            return False

    def _catalog_integrity(self, document):
        """Deep verification: re-extracts from immutable source bytes to detect any catalog forgery."""
        try:
            actual = self._read_blocks(document["document_id"])
            expected = []
            for record in document["files"]:
                path = self.project.path(record["relative_path"], must_exist=True)
                for chunk in extract(path, document["document_id"], record, document["origin_kind"]):
                    chunk["block_id"] = _compute_block_id(chunk)
                    expected.append(chunk)
            return actual == expected and len(actual) == document["block_count"]
        except (OSError, ValueError, KeyError):
            return False

    def _db(self):
        self._index().mkdir(parents=True, exist_ok=True)
        return lancedb.connect(str(self._index()))

    def _rows(self):
        rows = []
        for d in self.list_documents():
            did = d["document_id"]
            d_blocks = self._read_blocks(did)
            secs, _ = self._ensure_sections_and_conventions(d, d_blocks)
            sec_title_by_block: dict[str, str] = {}
            for sec in secs:
                stitle = sec.get("section_title", "")
                for bid in sec.get("child_block_ids", []):
                    sec_title_by_block.setdefault(bid, stitle)
            for b in d_blocks:
                stitle = sec_title_by_block.get(b["block_id"], "")
                header = f"{d['title']}\n{stitle}" if stitle and stitle != d["title"] else d["title"]
                rows.append(
                    {
                        "block_id": b["block_id"],
                        "document_id": b["document_id"],
                        "work_id": d["work_id"],
                        "title": d["title"],
                        "text": b["text"],
                        "search_tokens": tokenize_for_fts(f"{header}\n{b['text']}"),
                    }
                )
        return rows

    # --- Sections & Conventions ---

    def _ensure_sections_and_conventions(self, document: dict, blocks: list[dict] | None = None) -> tuple[list[dict], dict]:
        doc_id = document["document_id"]
        sec_path = self._section_file(doc_id)
        conv_path = self._convention_file(doc_id)
        if sec_path.is_file() and conv_path.is_file():
            sections = [json.loads(ln) for ln in sec_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
            conventions = read_json(conv_path)
            return sections, conventions
        if blocks is None:
            blocks = self._read_blocks(doc_id)
        sections = extract_sections_for_document(self.root, document, blocks, explicit_doc_role=document.get("doc_role"))
        conventions = extract_conventions(document, blocks)
        return sections, conventions

    def list_sections(self, document_id: str | None = None) -> list[dict]:
        if document_id is not None:
            validate_id(document_id)
        self._assert_ready()
        out: list[dict] = []
        for d in self.list_documents():
            if document_id is not None and d["document_id"] != document_id:
                continue
            secs, _ = self._ensure_sections_and_conventions(d)
            out.extend(secs)
        return out

    def get_conventions(self, document_id: str) -> dict:
        validate_id(document_id)
        self._assert_ready()
        for d in self.list_documents():
            if d["document_id"] == document_id:
                _, conv = self._ensure_sections_and_conventions(d)
                return conv
        raise MathSkillError(f"Unknown document_id: {document_id}")

    # --- Objective Method Cards ---

    def _read_all_cards_raw(self, valid_docs: dict[str, dict], valid_blocks: dict[str, dict]) -> list[dict]:
        if not self._cards_dir().exists():
            return []
        cards: list[dict] = []
        seen_ids: set[str] = set()
        for candidate in sorted(self._cards_dir().glob("*.jsonl")):
            path = self.project.path("catalog/method-cards/" + candidate.name, must_exist=True)
            if path.is_symlink() or not path.is_file():
                raise MathSkillError("Invalid method-card catalog path")
            doc_id = candidate.stem
            if doc_id not in valid_docs:
                raise MathSkillError(f"Orphan method-card catalog for unknown document: {doc_id}")
            for line in path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                raw_card = json.loads(line)
                validated = validate_method_card(raw_card, valid_docs, valid_blocks)
                if validated["document_id"] != doc_id or validated["card_id"] in seen_ids:
                    raise MathSkillError(f"Duplicate or mismatched method card ID: {validated['card_id']}")
                seen_ids.add(validated["card_id"])
                cards.append(validated)
        return cards

    def _card_rows(self, cards: list[dict]) -> list[dict]:
        return [
            {
                "card_id": c["card_id"],
                "document_id": c["document_id"],
                "work_id": c["work_id"],
                "section_id": c["section_id"] or "",
                "section_title": c["section_title"],
                "doc_role": c["doc_role"],
                "structural_text": card_structural_text(c),
                "search_tokens": tokenize_for_fts(card_structural_text(c) + "\n" + c["section_title"]),
            }
            for c in cards
        ]

    def list_method_cards(self, document_id: str | None = None) -> list[dict]:
        if document_id is not None:
            validate_id(document_id)
        self._assert_ready()
        docs = {d["document_id"]: d for d in self.list_documents()}
        blocks = {b["block_id"]: b for _, b in self._all()}
        cards = self._read_all_cards_raw(docs, blocks)
        if document_id is not None:
            cards = [c for c in cards if c["document_id"] == document_id]
        return cards

    def extract_method_cards(self, document_id: str | None = None) -> list[dict]:
        """Extract deterministic section-level 4-tuple MethodCards while preserving AI-authored cards."""
        if document_id is not None:
            validate_id(document_id)
        with self.project.lock():
            docs = self.list_documents()
            if document_id is not None and not any(d["document_id"] == document_id for d in docs):
                raise MathSkillError(f"Unknown document_id: {document_id}")
            all_docs_map = {d["document_id"]: d for d in docs}
            all_blocks_map = {b["block_id"]: b for _, b in self._all()}
            created: list[dict] = []
            for d in docs:
                did = d["document_id"]
                if document_id is not None and did != document_id:
                    continue
                if not self._document_integrity(d) or not self._fast_block_catalog_integrity(d):
                    raise MathSkillError(f"Integrity failed before extracting method cards for {did}")
                doc_blocks = self._read_blocks(did)
                sections, conventions = self._ensure_sections_and_conventions(d, doc_blocks)
                self._write_jsonl_atomic(self._section_file(did), sections)
                atomic_json(self._convention_file(did), conventions)

                heuristic_cards = extract_section_cards(
                    d, sections, doc_blocks, project_root=self.project.root
                )
                # Preserve any explicitly curated ai_draft cards on the same document
                card_path = self._card_file(did)
                existing_ai: dict[str, dict] = {}
                if card_path.is_file():
                    for ln in card_path.read_text(encoding="utf-8").splitlines():
                        if ln.strip():
                            c = validate_method_card(json.loads(ln), all_docs_map, all_blocks_map)
                            if c["origin_kind"] == "ai_draft":
                                existing_ai[c["card_id"]] = c
                merged = {c["card_id"]: c for c in heuristic_cards}
                merged.update(existing_ai)
                final_doc_cards = sorted(merged.values(), key=lambda c: c["card_id"])
                self._write_jsonl_atomic(card_path, final_doc_cards)
                created.extend(final_doc_cards)
            self._rebuild_locked(deep=False)
            return created

    def save_method_card(self, payload: dict) -> dict:
        with self.project.lock():
            docs = {d["document_id"]: d for d in self.list_documents()}
            blocks = {b["block_id"]: b for _, b in self._all()}
            validated = validate_method_card(payload, docs, blocks)
            doc_id = validated["document_id"]
            card_path = self._card_file(doc_id)
            current: dict[str, dict] = {}
            if card_path.is_file():
                for ln in card_path.read_text(encoding="utf-8").splitlines():
                    if ln.strip():
                        c = validate_method_card(json.loads(ln), docs, blocks)
                        current[c["card_id"]] = c
            current[validated["card_id"]] = validated
            self._write_jsonl_atomic(card_path, sorted(current.values(), key=lambda c: c["card_id"]))
            self._rebuild_locked(deep=False)
            return validated

    def save_distilled_card(self, payload: dict) -> dict:
        """Save an ai_draft 4-tuple MethodCard, auto-creating an immutable derivation note when unanchored."""
        if not isinstance(payload, dict):
            raise MathSkillError("Method card must be a JSON object")
        docs = {d["document_id"]: d for d in self.list_documents()}
        blocks = {b["block_id"]: b for _, b in self._all()}

        doc_id = payload.get("document_id")
        anchors = payload.get("anchor_block_ids") if isinstance(payload.get("anchor_block_ids"), list) else []
        valid_anchors = [
            bid for bid in anchors if isinstance(bid, str) and bid in blocks and (not doc_id or blocks[bid]["document_id"] == doc_id)
        ]
        if valid_anchors and not doc_id:
            doc_id = blocks[valid_anchors[0]]["document_id"]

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
            if note_doc_id not in docs:
                with tempfile.TemporaryDirectory(prefix="tsunami-note-") as tmp_dir:
                    note_path = Path(tmp_dir) / f"{note_doc_id}.md"
                    note_path.write_text(note_body, encoding="utf-8")
                    self.ingest(
                        str(note_path),
                        note_doc_id,
                        title=title,
                        origin_kind="ai_draft",
                        doc_role="derivation_note",
                        rebuild_index=False,
                        allow_external_source=True,
                        auto_extract_cards=False,
                    )
            doc_id = note_doc_id
            valid_anchors = [b["block_id"] for b in self._read_blocks(doc_id)][:3]

        seed = hashlib.sha256(
            f"{doc_id}|{payload.get('mathematical_form', '')}|{payload.get('core_obstacle', '')}".encode("utf-8")
        ).hexdigest()[:12]
        card_id = payload.get("card_id")
        if not isinstance(card_id, str) or not card_id.strip():
            card_id = f"mc_{seed}"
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
            "card_id": card_id,
            "document_id": doc_id,
            "section_title": str(payload.get("section_title") or payload.get("title") or doc_id).strip(),
            "origin_kind": payload.get("origin_kind") if payload.get("origin_kind") in {"ai_draft", "heuristic_index"} else "ai_draft",
            "is_citation_evidence": False,
            "anchor_block_ids": valid_anchors,
            "context_domains": context_domains,
            "math_branches": math_branches,
            "techniques": techniques,
        }
        return self.save_method_card(normalized_payload)

    def stats(self) -> dict:
        """Compute lightweight Knowledge Base growth metrics for UI & diagnostics."""
        docs = self.list_documents()
        blocks_count = sum(int(d.get("block_count", 0)) for d in docs)
        cards: list[dict] = []
        if docs:
            try:
                cards = self.list_method_cards()
            except Exception:
                cards = []
        try:
            radar = self._read_radar_raw()
        except Exception:
            radar = []
        pdir = self.project.path("catalog/embedding-profiles")
        profiles = [p.stem for p in sorted(pdir.glob("*.json"))] if pdir.is_dir() else []
        embedded_blocks = 0
        for pid in profiles:
            try:
                embedded_blocks = max(embedded_blocks, len(self._vector_rows(pid)))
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
        }

    # --- L0 Read-Only Discovery Radar ---

    def _read_radar_raw(self) -> list[dict]:
        path = self._radar_file()
        if not path.exists():
            return []
        if path.is_symlink() or not path.is_file():
            raise MathSkillError("Invalid radar catalog path")
        entries = []
        seen: set[str] = set()
        for ln in path.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            row = json.loads(ln)
            rid = row.get("radar_id")
            if not isinstance(rid, str) or rid in seen or row.get("citable_as_evidence") is not False:
                raise MathSkillError("Malformed radar catalog entry")
            seen.add(rid)
            entries.append(row)
        return entries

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
    ) -> dict:
        validate_id(batch_id)
        candidates, display_root = collect_radar_candidates(
            self.project, source, allowed_external_roots=allowed_external_roots
        )
        scanned = [
            scan_file_envelope(self.root, path, batch_id, display_root=display_root)
            for path in candidates
        ]
        with self.project.lock():
            existing = {r["relative_source_path"]: r for r in self._read_radar_raw()}
            for item in scanned:
                existing[item["relative_source_path"]] = item
            merged = sorted(existing.values(), key=lambda r: r["relative_source_path"])
            self._write_jsonl_atomic(self._radar_file(), merged)
            self._rebuild_locked(deep=False)
        qualities: dict[str, int] = {}
        for item in scanned:
            q = item["parse_quality"]
            qualities[q] = qualities.get(q, 0) + 1
        return {
            "batch_id": batch_id,
            "scanned_files": len(scanned),
            "total_radar_entries": len(merged),
            "parse_quality_counts": qualities,
            "snapshots_copied": 0,
        }

    def list_radar(self, batch_id: str | None = None) -> list[dict]:
        if batch_id is not None:
            validate_id(batch_id)
        self._assert_ready()
        entries = self._read_radar_raw()
        if batch_id is not None:
            entries = [e for e in entries if e["batch_id"] == batch_id]
        return entries

    # --- Vectors (Blocks & Method Cards) ---

    def _vector_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/vectors/" + profile_id + ".jsonl")

    def _vector_parquet_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/vectors/" + profile_id + ".parquet")

    def _card_vector_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/card-vectors/" + profile_id + ".jsonl")

    def _card_vector_parquet_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/card-vectors/" + profile_id + ".parquet")

    def _radar_vector_parquet_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/radar-vectors/" + profile_id + ".parquet")

    def _manifest_state_path(self):
        return self.project.path("catalog/.manifest-state.json")

    @staticmethod
    def _write_vectors_parquet_atomic(path: Path, rows: list[dict], key_col: str, dimension: int) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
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
            os.replace(temp, path)
        finally:
            if os.path.exists(temp):
                os.unlink(temp)

    @staticmethod
    def _read_vectors_parquet(path: Path) -> list[dict]:
        tbl = pq.read_table(path)
        return tbl.to_pylist()

    def _vector_rows(self, profile_id):
        jpath = self._vector_path(profile_id)
        ppath = self._vector_parquet_path(profile_id)
        if not jpath.exists() and not ppath.exists():
            raise MathSkillError("missing durable vector catalog")
        # Prefer Parquet unless legacy JSONL exists and was modified more recently (e.g. manual edit/tamper)
        if ppath.exists() and (not jpath.exists() or ppath.stat().st_mtime_ns >= jpath.stat().st_mtime_ns):
            return self._read_vectors_parquet(ppath)
        return [json.loads(line) for line in jpath.read_text(encoding="utf-8").splitlines() if line.strip()]

    def _card_vector_rows(self, profile_id):
        jpath = self._card_vector_path(profile_id)
        ppath = self._card_vector_parquet_path(profile_id)
        if ppath.exists() and (not jpath.exists() or ppath.stat().st_mtime_ns >= jpath.stat().st_mtime_ns):
            return self._read_vectors_parquet(ppath)
        if not jpath.exists():
            return []
        return [json.loads(line) for line in jpath.read_text(encoding="utf-8").splitlines() if line.strip()]

    def _radar_vector_rows(self, profile_id):
        ppath = self._radar_vector_parquet_path(profile_id)
        if not ppath.exists():
            return []
        return self._read_vectors_parquet(ppath)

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
        db = self._db()
        tables: dict[str, int] = {}
        for tname in sorted(_table_names(db)):
            tables[tname] = int(db.open_table(tname).count_rows())
        return {"schema_version": 1, "files": files, "tables": tables}

    def _write_manifest_state(self) -> None:
        try:
            fp = self._compute_manifest_fingerprint()
            atomic_json(self._manifest_state_path(), fp)
        except Exception:
            pass

    def _fast_manifest_matches(self) -> bool:
        mpath = self._manifest_state_path()
        if not mpath.is_file():
            return False
        try:
            saved = read_json(mpath)
            if not isinstance(saved, dict) or saved.get("schema_version") != 1:
                return False
            current = self._compute_manifest_fingerprint()
            return saved == current
        except Exception:
            return False

    @staticmethod
    def _table_rows(db, name):
        return db.open_table(name).to_arrow().to_pylist() if name in _table_names(db) else []

    def _rebuild_locked(self, *, deep: bool = True):
        documents = self.list_documents()
        if deep:
            ok = all(self._document_integrity(d) and self._catalog_integrity(d) for d in documents)
        else:
            ok = all(self._document_integrity(d) and self._fast_block_catalog_integrity(d) for d in documents)
        if not ok:
            raise MathSkillError("source snapshot or block catalog integrity failed")

        rows = self._rows()
        valid_docs = {d["document_id"]: d for d in documents}
        valid_blocks = {b["block_id"]: b for _, b in self._all()}

        # Validate method cards & radar before touching any current LanceDB projection
        cards = self._read_all_cards_raw(valid_docs, valid_blocks)
        valid_cards = {c["card_id"]: c for c in cards}
        card_rows = self._card_rows(cards)

        radar_entries = self._read_radar_raw()
        radar_rows = self._radar_rows(radar_entries)

        vector_sets = []
        card_vector_sets = []
        for path in sorted(self.project.path("catalog/embedding-profiles").glob("*.json")):
            profile = read_json(self.project.path("catalog/embedding-profiles/" + path.name, must_exist=True))
            self._validate_profile(profile)
            profile_id = profile["profile_id"]
            if path.stem != profile_id:
                raise MathSkillError("vector profile filename/ID mismatch")
            vectors = self._vector_rows(profile_id)
            seen = set()
            for row in vectors:
                bid = row.get("block_id")
                if (
                    bid in seen
                    or bid not in valid_blocks
                    or row.get("document_id") != valid_blocks[bid]["document_id"]
                    or row.get("vector") != self._validated_vector(row.get("vector"), profile["dimension"])
                ):
                    raise MathSkillError("invalid durable vector catalog")
                seen.add(bid)
            vector_sets.append((profile_id, vectors))

            c_vectors = self._card_vector_rows(profile_id)
            seen_cards = set()
            for row in c_vectors:
                cid = row.get("card_id")
                if (
                    cid in seen_cards
                    or cid not in valid_cards
                    or row.get("document_id") != valid_cards[cid]["document_id"]
                    or row.get("vector") != self._validated_vector(row.get("vector"), profile["dimension"])
                ):
                    raise MathSkillError("invalid durable card vector catalog")
                seen_cards.add(cid)
            card_vector_sets.append((profile_id, c_vectors))

        # Ensure section/convention caches exist for any legacy v0.1 documents
        for d in documents:
            did = d["document_id"]
            if not self._section_file(did).is_file() or not self._convention_file(did).is_file():
                secs, conv = self._ensure_sections_and_conventions(d)
                self._write_jsonl_atomic(self._section_file(did), secs)
                atomic_json(self._convention_file(did), conv)

        db = self._db()
        existing_tables = set(_table_names(db))

        if rows:
            tbl = db.create_table("blocks", data=rows, mode="overwrite")
            _create_fts_index(tbl, "search_tokens")
        elif "blocks" in existing_tables:
            db.drop_table("blocks")

        if card_rows:
            ctbl = db.create_table("method_cards", data=card_rows, mode="overwrite")
            _create_fts_index(ctbl, "search_tokens")
        elif "method_cards" in existing_tables:
            db.drop_table("method_cards")

        if radar_rows:
            rtbl = db.create_table("radar", data=radar_rows, mode="overwrite")
            _create_fts_index(rtbl, "search_tokens")
        elif "radar" in existing_tables:
            db.drop_table("radar")

        for profile_id, vectors in vector_sets:
            tname = self._vector_table(profile_id)
            if vectors:
                vtbl = db.create_table(tname, data=vectors, mode="overwrite")
                self._maybe_build_ann_index(vtbl, self.get_profile(profile_id)["metric"])
            elif tname in existing_tables:
                db.drop_table(tname)

        for profile_id, c_vectors in card_vector_sets:
            ctname = self._card_vector_table(profile_id)
            if c_vectors:
                ctbl_v = db.create_table(ctname, data=c_vectors, mode="overwrite")
                self._maybe_build_ann_index(ctbl_v, self.get_profile(profile_id)["metric"])
            elif ctname in existing_tables:
                db.drop_table(ctname)

        self._write_manifest_state()

        return {
            "ok": True,
            "documents": len(documents),
            "blocks": len(rows),
            "method_cards": len(card_rows),
            "radar_entries": len(radar_rows),
        }

    def rebuild(self):
        with self.project.lock():
            return self._rebuild_locked(deep=True)

    def _collect_integrity_issues(self, *, deep: bool) -> list[str]:
        issues = []
        try:
            documents = self.list_documents()
            for d in documents:
                if d.get("schema_version") != 1 or not self._document_integrity(d):
                    issues.append(f"source integrity: {d['document_id']}")
                elif deep and not self._catalog_integrity(d):
                    issues.append(f"block catalog integrity: {d['document_id']}")
                elif not deep and not self._fast_block_catalog_integrity(d):
                    issues.append(f"block catalog integrity: {d['document_id']}")

            rows = self._rows()
            db = self._db()
            indexed = self._table_rows(db, "blocks")
            if sorted(rows, key=lambda r: r["block_id"]) != sorted(indexed, key=lambda r: r["block_id"]):
                issues.append("stale block index")

            all_pairs = self._all()
            for d, b in all_pairs:
                if not any(
                    b["relative_path"] == f["relative_path"]
                    and b["file_sha256"] == f["sha256"]
                    and b["file_id"] == f["file_id"]
                    for f in d["files"]
                ):
                    issues.append(f"block source mismatch: {b['block_id']}")

            valid_docs = {d["document_id"]: d for d in documents}
            valid_blocks = {b["block_id"]: b for _, b in all_pairs}

            cards = self._read_all_cards_raw(valid_docs, valid_blocks)
            valid_cards = {c["card_id"]: c for c in cards}
            expected_cards = self._card_rows(cards)
            indexed_cards = self._table_rows(db, "method_cards")
            if sorted(expected_cards, key=lambda r: r["card_id"]) != sorted(indexed_cards, key=lambda r: r["card_id"]):
                issues.append("stale method_cards index")

            radar_entries = self._read_radar_raw()
            expected_radar = self._radar_rows(radar_entries)
            indexed_radar = self._table_rows(db, "radar")
            if sorted(expected_radar, key=lambda r: r["radar_id"]) != sorted(indexed_radar, key=lambda r: r["radar_id"]):
                issues.append("stale radar index")

            for path in sorted(self.project.path("catalog/embedding-profiles").glob("*.json")):
                profile = read_json(path)
                pid = profile["profile_id"]
                vector_rows = self._vector_rows(pid)
                table_rows = self._table_rows(db, self._vector_table(pid))
                if any(
                    v.get("block_id") not in valid_blocks
                    or v.get("document_id") != valid_blocks[v["block_id"]]["document_id"]
                    or len(v.get("vector", [])) != profile["dimension"]
                    for v in vector_rows
                ):
                    issues.append(f"invalid vector catalog: {pid}")
                if sorted(vector_rows, key=lambda r: r["block_id"]) != sorted(table_rows, key=lambda r: r["block_id"]):
                    issues.append(f"stale vector index: {pid}")

                c_vector_rows = self._card_vector_rows(pid)
                c_table_rows = self._table_rows(db, self._card_vector_table(pid))
                if any(
                    v.get("card_id") not in valid_cards
                    or v.get("document_id") != valid_cards[v["card_id"]]["document_id"]
                    or len(v.get("vector", [])) != profile["dimension"]
                    for v in c_vector_rows
                ):
                    issues.append(f"invalid card vector catalog: {pid}")
                if sorted(c_vector_rows, key=lambda r: r["card_id"]) != sorted(c_table_rows, key=lambda r: r["card_id"]):
                    issues.append(f"stale card vector index: {pid}")
        except (OSError, ValueError, KeyError, RuntimeError, MathSkillError) as exc:
            issues.append(f"catalog/index error: {exc}")
        return issues

    def verify(self):
        issues = self._collect_integrity_issues(deep=True)
        return {"ok": not issues, "issues": issues}

    def _assert_ready(self):
        if self._fast_manifest_matches():
            return
        issues = self._collect_integrity_issues(deep=False)
        if issues:
            raise MathSkillError("catalog/index integrity failed; run verify/rebuild")
        self._write_manifest_state()

    def _hit(self, document, block, match_type, **extra):
        return {**block, "work_id": document["work_id"], "title": document["title"], "match_type": match_type, **extra}

    def search(self, query, limit=5, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        self._assert_ready()
        # Prefer exact substrings; AND over whitespace terms is lexical only.
        needle = query.casefold().strip()
        terms = needle.split()
        indexed = self._table_rows(self._db(), "blocks")
        ranks = {}

        def contains_term(text, term):
            if re.fullmatch(r"[a-z0-9_]+", term):
                return re.search(r"(?<![a-z0-9_])" + re.escape(term) + r"(?![a-z0-9_])", text) is not None
            return term in text

        for row in indexed:
            if document_id is not None and row["document_id"] != document_id:
                continue
            text = row["text"].casefold()
            if needle in text or (len(terms) > 1 and all(contains_term(text, term) for term in terms)):
                ranks[row["block_id"]] = (needle not in text, -sum(text.count(term) for term in terms))
        hits = [
            self._hit(d, b, "lexical")
            for d, b in self._all()
            if b["block_id"] in ranks and (document_id is None or d["document_id"] == document_id)
        ]
        hits.sort(key=lambda hit: ranks[hit["block_id"]])
        return hits[:limit]

    def fts_search(self, query: str, limit: int = 5, document_id: str | None = None) -> list[dict]:
        """BM25 Full-Text Search over normalized search_tokens while returning verbatim source quotes."""
        if document_id is not None:
            validate_id(document_id)
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        self._assert_ready()
        db = self._db()
        if "blocks" not in _table_names(db):
            return []
        q_tokens = tokenize_for_fts(query, is_query=True)
        if not q_tokens:
            return []
        tbl = db.open_table("blocks")
        q_builder = tbl.search(q_tokens, query_type="fts")
        if document_id is not None:
            q_builder = q_builder.where(f"document_id = '{document_id}'")
        fts_rows = q_builder.limit(max(limit * 4, 20)).to_list()
        blocks_map = {b["block_id"]: (d, b) for d, b in self._all()}
        out = []
        for row in fts_rows:
            bid = row["block_id"]
            if bid in blocks_map and (document_id is None or row["document_id"] == document_id):
                d, b = blocks_map[bid]
                out.append(self._hit(d, b, "fts_bm25", bm25_score=float(row.get("_score", 0.0))))
                if len(out) >= limit:
                    break
        return out

    def get_block(self, block_id):
        validate_id(block_id)
        self._assert_ready()
        for d, b in self._all():
            if b["block_id"] == block_id:
                if not self._document_integrity(d):
                    raise MathSkillError("source snapshot integrity failed")
                return self._hit(d, b, "catalog")
        raise MathSkillError(f"block not found: {block_id}")

    def _profile_path(self, profile_id):
        validate_id(profile_id)
        return self.project.path("catalog/embedding-profiles/" + profile_id + ".json")

    def get_profile(self, profile_id):
        path = self._profile_path(profile_id)
        if not path.is_file():
            raise MathSkillError("unknown vector profile")
        return read_json(path)

    def save_profile(self, profile):
        self._validate_profile(profile)
        with self.project.lock():
            path = self._profile_path(profile["profile_id"])
            if path.exists():
                if read_json(path) != profile:
                    raise MathSkillError("vector profile ID has changed configuration")
                return read_json(path)
            catalog = self._vector_path(profile["profile_id"])
            catalog.parent.mkdir(parents=True, exist_ok=True)
            catalog.touch(exist_ok=False)
            atomic_json(path, profile)
            return profile

    def _vector_table(self, profile_id):
        validate_id(profile_id)
        return "vectors_" + hashlib.sha256(profile_id.encode()).hexdigest()[:32]

    def _card_vector_table(self, profile_id):
        validate_id(profile_id)
        return "card_vectors_" + hashlib.sha256(profile_id.encode()).hexdigest()[:32]

    def _radar_vector_table(self, profile_id):
        validate_id(profile_id)
        return "radar_vectors_" + hashlib.sha256(profile_id.encode()).hexdigest()[:32]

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
        self._validate_profile(profile)
        profile_id = profile["profile_id"]
        self._assert_ready()
        valid = {b["block_id"]: b for _, b in self._all()}
        rows = []
        for record in records:
            bid = record["block_id"]
            if bid not in valid:
                raise MathSkillError(f"unknown block_id: {bid}")
            values = self._normalize_vec_for_profile(
                self._validated_vector(record["vector"], profile["dimension"]), profile
            )
            rows.append({"block_id": bid, "document_id": valid[bid]["document_id"], "vector": values})
        if not rows:
            raise MathSkillError("no vector records")
        with self.project.lock():
            path = self._profile_path(profile_id)
            if path.exists() and read_json(path) != profile:
                raise MathSkillError("vector profile ID has changed configuration")
            path.parent.mkdir(parents=True, exist_ok=True)
            db = self._db()
            table = self._vector_table(profile_id)
            if table in _table_names(db):
                tbl = db.open_table(table)
                tbl.merge_insert("block_id").when_matched_update_all().when_not_matched_insert_all().execute(rows)
                all_rows = tbl.to_arrow().to_pylist()
            else:
                tbl = db.create_table(table, data=rows, mode="overwrite")
                all_rows = rows
            self._maybe_build_ann_index(tbl, profile["metric"])
            self._write_vectors_parquet_atomic(
                self._vector_parquet_path(profile_id), all_rows, "block_id", profile["dimension"]
            )
            if len(all_rows) <= JSONL_COMPAT_ROW_LIMIT:
                self._write_jsonl_atomic(self._vector_path(profile_id), all_rows)
            elif self._vector_path(profile_id).exists():
                self._vector_path(profile_id).unlink()
            if not path.exists():
                atomic_json(path, profile)
            self._write_manifest_state()
            return {"profile_id": profile_id, "count": len(all_rows)}

    def add_card_vectors(self, profile, records):
        """Store Track-2 de-jargonized method-card vectors in a dedicated profile table."""
        self._validate_profile(profile)
        profile_id = profile["profile_id"]
        self._assert_ready()
        docs = {d["document_id"]: d for d in self.list_documents()}
        blocks = {b["block_id"]: b for _, b in self._all()}
        valid_cards = {c["card_id"]: c for c in self._read_all_cards_raw(docs, blocks)}
        rows = []
        for record in records:
            cid = record["card_id"]
            if cid not in valid_cards:
                raise MathSkillError(f"unknown card_id: {cid}")
            values = self._normalize_vec_for_profile(
                self._validated_vector(record["vector"], profile["dimension"]), profile
            )
            rows.append({"card_id": cid, "document_id": valid_cards[cid]["document_id"], "vector": values})
        if not rows:
            raise MathSkillError("no card vector records")
        with self.project.lock():
            path = self._profile_path(profile_id)
            if path.exists() and read_json(path) != profile:
                raise MathSkillError("vector profile ID has changed configuration")
            if not path.exists():
                self._vector_path(profile_id).parent.mkdir(parents=True, exist_ok=True)
                self._vector_path(profile_id).touch(exist_ok=True)
                atomic_json(path, profile)
            db = self._db()
            table = self._card_vector_table(profile_id)
            if table in _table_names(db):
                tbl = db.open_table(table)
                tbl.merge_insert("card_id").when_matched_update_all().when_not_matched_insert_all().execute(rows)
                all_rows = tbl.to_arrow().to_pylist()
            else:
                tbl = db.create_table(table, data=rows, mode="overwrite")
                all_rows = rows
            self._maybe_build_ann_index(tbl, profile["metric"])
            self._write_vectors_parquet_atomic(
                self._card_vector_parquet_path(profile_id), all_rows, "card_id", profile["dimension"]
            )
            if len(all_rows) <= JSONL_COMPAT_ROW_LIMIT:
                self._write_jsonl_atomic(self._card_vector_path(profile_id), all_rows)
            elif self._card_vector_path(profile_id).exists():
                self._card_vector_path(profile_id).unlink()
            self._write_manifest_state()
            return {"profile_id": profile_id, "card_vectors": len(all_rows)}

    def add_radar_vectors(self, profile, records):
        """Store Track-0 L0 discovery radar vectors in a dedicated profile table (non-citable)."""
        self._validate_profile(profile)
        profile_id = profile["profile_id"]
        self._assert_ready()
        valid_radar = {r["radar_id"]: r for r in self._read_radar_raw()}
        rows = []
        for record in records:
            rid = record["radar_id"]
            if rid not in valid_radar:
                raise MathSkillError(f"unknown radar_id: {rid}")
            values = self._normalize_vec_for_profile(
                self._validated_vector(record["vector"], profile["dimension"]), profile
            )
            rows.append({"radar_id": rid, "document_id": "", "vector": values})
        if not rows:
            raise MathSkillError("no radar vector records")
        with self.project.lock():
            path = self._profile_path(profile_id)
            if path.exists() and read_json(path) != profile:
                raise MathSkillError("vector profile ID has changed configuration")
            if not path.exists():
                self._vector_path(profile_id).parent.mkdir(parents=True, exist_ok=True)
                self._vector_path(profile_id).touch(exist_ok=True)
                atomic_json(path, profile)
            db = self._db()
            table = self._radar_vector_table(profile_id)
            if table in _table_names(db):
                tbl = db.open_table(table)
                tbl.merge_insert("radar_id").when_matched_update_all().when_not_matched_insert_all().execute(rows)
                all_rows = tbl.to_arrow().to_pylist()
            else:
                tbl = db.create_table(table, data=rows, mode="overwrite")
                all_rows = rows
            self._maybe_build_ann_index(tbl, profile["metric"])
            self._write_vectors_parquet_atomic(
                self._radar_vector_parquet_path(profile_id), all_rows, "radar_id", profile["dimension"]
            )
            self._write_manifest_state()
            return {"profile_id": profile_id, "radar_vectors": len(all_rows)}

    def vector_search(self, vector, profile_id, limit=5, document_id=None):
        if document_id is not None:
            validate_id(document_id)
        if limit < 1:
            raise MathSkillError("positive limit required")
        profile_path = self._profile_path(profile_id)
        if not profile_path.exists():
            raise MathSkillError("unknown vector profile")
        profile = read_json(profile_path)
        query = self._normalize_vec_for_profile(self._validated_vector(vector, profile["dimension"]), profile)
        self._assert_ready()
        db = self._db()
        table_name = self._vector_table(profile_id)
        if table_name not in _table_names(db):
            raise MathSkillError("vector index missing; add vectors again")
        tbl = db.open_table(table_name)
        q_builder = tbl.search(query).metric(profile["metric"])
        if document_id is not None:
            q_builder = q_builder.where(f"document_id = '{document_id}'", prefilter=True)
        indexed = q_builder.limit(limit).to_list()
        blocks = {b["block_id"]: (d, b) for d, b in self._all()}
        return [
            self._hit(*blocks[row["block_id"]], "vector", profile_id=profile_id, distance=row["_distance"])
            for row in indexed
            if row["block_id"] in blocks and (document_id is None or row["document_id"] == document_id)
        ][:limit]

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
        if not isinstance(query, str) or not query.strip() or limit < 1:
            raise MathSkillError("nonempty query and positive limit required")
        lw = max(0.0, min(1.0, float(lex_weight)))
        vw = 1.0 - lw
        pool_k = max(limit * 4, 20)
        vec_hits = self.vector_search(vector, profile_id, limit=pool_k, document_id=document_id)
        fts_hits = self.fts_search(query, limit=pool_k, document_id=document_id)
        lex_hits = self.search(query, limit=pool_k, document_id=document_id)

        fused = rrf_fuse(
            [
                ([h["block_id"] for h in lex_hits], lw * 0.6),
                ([h["block_id"] for h in fts_hits], lw * 0.4),
                ([h["block_id"] for h in vec_hits], vw),
            ]
        )
        blocks = {b["block_id"]: (d, b) for d, b in self._all()}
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

        # Build lookup maps for sections, conventions, documents, and raw text
        docs = self.list_documents()
        doc_map = {d["document_id"]: d for d in docs}
        all_pairs = self._all()
        valid_blocks = {b["block_id"]: b for _, b in all_pairs}
        raw_text_by_doc: dict[str, str] = {}
        section_by_block: dict[str, dict] = {}
        conventions_by_doc: dict[str, dict] = {}

        for d in docs:
            did = d["document_id"]
            d_blocks = [b for doc, b in all_pairs if doc["document_id"] == did]
            raw_text_by_doc[did] = "\n".join(b["text"] for b in d_blocks)
            secs, conv = self._ensure_sections_and_conventions(d, d_blocks)
            conventions_by_doc[did] = conv
            for sec in secs:
                for bid in sec.get("child_block_ids", []):
                    section_by_block.setdefault(bid, sec)

        # Channel A: Direct Relevance over raw blocks
        pool_a = max(slot_a * 4, 12)
        if profile_id and raw_vector is not None:
            raw_a = self.hybrid_search(raw_query, raw_vector, profile_id, limit=pool_a)
        else:
            lex_a = self.search(raw_query, limit=pool_a)
            fts_a = self.fts_search(raw_query, limit=pool_a)
            fused_a = rrf_fuse([([h["block_id"] for h in lex_a], 0.55), ([h["block_id"] for h in fts_a], 0.45)])
            hit_lookup = {h["block_id"]: h for h in fts_a + lex_a}
            raw_a = []
            for bid, rrf_s in fused_a:
                if bid in hit_lookup:
                    raw_a.append({**hit_lookup[bid], "rrf_score": round(rrf_s, 6)})

        channel_a = []
        for h in raw_a[: max(slot_a, 1)]:
            bid = h["block_id"]
            sec = section_by_block.get(bid)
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
                    "conventions": conventions_by_doc.get(h["document_id"]),
                }
            )

        # Gather Method Cards (auto-synthesizing in-memory fallback if card-extract wasn't run yet)
        persisted_cards = self._read_all_cards_raw(doc_map, valid_blocks)
        covered_docs = {c["document_id"] for c in persisted_cards}
        cards = list(persisted_cards)
        for d in docs:
            did = d["document_id"]
            if did not in covered_docs:
                d_blocks = [b for doc, b in all_pairs if doc["document_id"] == did]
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
            q_tok = tokenize_for_fts(eff_abs, is_query=True)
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
            ctname = self._card_vector_table(profile_id)
            if ctname in _table_names(db):
                c_vec_rows = db.open_table(ctname).search(q_vec).metric(profile["metric"]).limit(50).to_list()
                for row in c_vec_rows:
                    dist = float(row.get("_distance", 1.0))
                    vec_card_sims[row["card_id"]] = self._distance_to_similarity(dist, profile)
            if include_radar:
                rtname = self._radar_vector_table(profile_id)
                if rtname in _table_names(db):
                    r_vec_rows = db.open_table(rtname).search(q_vec).metric(profile["metric"]).limit(50).to_list()
                    for row in r_vec_rows:
                        dist = float(row.get("_distance", 1.0))
                        vec_card_sims[row["radar_id"]] = self._distance_to_similarity(dist, profile)

        radar_entries = self._read_radar_raw() if include_radar else None

        return score_router_channels(
            raw_query=raw_query,
            abstract_query=abstract_query,
            current_domain=current_domain,
            lambda_inspire=lambda_inspire,
            mmr_diversity=mmr_diversity,
            slots=(slot_a, slot_m, slot_b),
            channel_a_hits=channel_a,
            cards=cards,
            raw_text_by_doc=raw_text_by_doc,
            conventions_by_doc=conventions_by_doc,
            fts_card_ranks=fts_card_ranks,
            vec_card_sims=vec_card_sims,
            radar_entries=radar_entries,
            exclude_same_context=exclude_same_context,
        )
