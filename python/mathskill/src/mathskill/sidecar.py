"""Cross-platform persistent JSONL RPC Sidecar for TSUNAMI Sci Runtime Host.

Runs over stdin/stdout (100% portable across Windows and macOS; no socket path limits).
Keeps KnowledgeBase instances and optional local embedding models warm in memory while
delegating bounded calculations and scientific Python scripts to isolated subprocess workers.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import sys
import threading
import time
import traceback
import uuid
from pathlib import Path
from typing import Any

from .cards import card_structural_text
from .core import MathSkillError, Project, read_json
from .embeddings import clear_embedding_cache, local_vectors
from .knowledge import KnowledgeBase, safe_document_id_for_path
from .normalization import decontextualize_query
from .pdf_extractors import list_pdf_extractors
from .reviews import add_review, apply_reviews, list_reviews
from .runs import compute_record, list_runs, read_run, versions
from .script_runner import run_scientific_script

_KB_CACHE: dict[str, tuple[Project, KnowledgeBase]] = {}
MAX_CACHED_PROJECTS = 12
_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()
MAX_STORED_JOBS = 100


def _job_public(job: dict[str, Any]) -> dict[str, Any]:
    return {
        "job_id": job["job_id"],
        "kind": job["kind"],
        "project_root": job["project_root"],
        "title": job.get("title"),
        "status": job["status"],
        "started_at": job["started_at"],
        "finished_at": job.get("finished_at"),
        "elapsed_ms": int((time.monotonic() - job["started_mono"]) * 1000)
        if job.get("finished_mono") is None
        else int((job["finished_mono"] - job["started_mono"]) * 1000),
        **({"result": job["result"]} if "result" in job else {}),
        **({"error": job["error"]} if "error" in job else {}),
    }


def _submit_async_job(project: Project, kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    job_id = f"scijob_{uuid.uuid4().hex[:14]}"
    cancel_evt = threading.Event()
    now_iso = datetime.now(timezone.utc).isoformat()
    title = str(
        payload.get("title")
        or (payload.get("task", {}).get("operation") if isinstance(payload.get("task"), dict) else None)
        or kind
    )
    job: dict[str, Any] = {
        "job_id": job_id,
        "kind": kind,
        "project_root": str(project.root),
        "title": title,
        "status": "queued",
        "started_at": now_iso,
        "started_mono": time.monotonic(),
        "cancel_event": cancel_evt,
    }
    with _JOBS_LOCK:
        if len(_JOBS) >= MAX_STORED_JOBS:
            oldest = next(iter(_JOBS))
            _JOBS.pop(oldest, None)
        _JOBS[job_id] = job

    def _worker() -> None:
        with _JOBS_LOCK:
            if cancel_evt.is_set():
                job["status"] = "cancelled"
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()
                return
            job["status"] = "running"
        try:
            if kind == "compute":
                res = compute_record(project, payload["task"], timeout=float(payload.get("timeout", 300)))
            elif kind == "plot":
                res = compute_record(
                    project,
                    {**payload["task"], "operation": "param_sweep"},
                    timeout=float(payload.get("timeout", 120)),
                )
            elif kind == "run_script":
                res = run_scientific_script(
                    project,
                    code=payload["code"],
                    title=str(payload.get("title") or "Async Scientific Script"),
                    source_blocks=payload.get("source_blocks"),
                    timeout=float(payload.get("timeout", 600)),
                )
            else:
                raise MathSkillError(f"Unsupported async job kind: {kind}")
            with _JOBS_LOCK:
                if cancel_evt.is_set():
                    job["status"] = "cancelled"
                else:
                    job["status"] = "succeeded"
                    job["result"] = res
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()
        except Exception as exc:
            with _JOBS_LOCK:
                job["status"] = "cancelled" if cancel_evt.is_set() else "failed"
                job["error"] = f"{type(exc).__name__}: {exc}"
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()

    t = threading.Thread(target=_worker, name=f"sci-{job_id}", daemon=True)
    t.start()
    return _job_public(job)


def _get_project_kb(project_root: str, *, auto_init: bool = False) -> tuple[Project, KnowledgeBase]:
    if not isinstance(project_root, str) or not project_root.strip():
        raise MathSkillError("project_root is required")
    resolved = str(Path(project_root).resolve())
    cached = _KB_CACHE.get(resolved)
    if cached is not None:
        return cached
    if auto_init or not (Path(resolved) / "mathskill.json").exists():
        if auto_init:
            project = Project.init(resolved)
        else:
            project = Project(resolved)
    else:
        project = Project(resolved)
    kb = KnowledgeBase(project)
    if len(_KB_CACHE) >= MAX_CACHED_PROJECTS:
        _KB_CACHE.pop(next(iter(_KB_CACHE)))
    _KB_CACHE[resolved] = (project, kb)
    return project, kb


def _same_path(a: str | None, b: str | None) -> bool:
    if not a or not b:
        return False
    try:
        return Path(a).expanduser().resolve() == Path(b).expanduser().resolve()
    except OSError:
        return False


def _is_initialized_root(root: str | None) -> bool:
    if not isinstance(root, str) or not root.strip():
        return False
    try:
        return (Path(root).expanduser().resolve() / "mathskill.json").is_file()
    except OSError:
        return False


def _resolve_read_kbs(params: dict[str, Any]) -> list[tuple[str, Project, KnowledgeBase]]:
    """Return ordered (kb_scope, Project, KnowledgeBase) targets for federated or scoped reads."""
    project_root = params.get("project_root")
    global_root = params.get("global_kb_root")
    scope = str(params.get("scope") or "federated").strip().lower()
    auto_init = bool(params.get("auto_init", False))

    targets: list[tuple[str, Project, KnowledgeBase]] = []
    seen_roots: set[str] = set()

    def _add(label: str, root: str | None, *, should_init: bool) -> None:
        if not isinstance(root, str) or not root.strip():
            return
        resolved = str(Path(root).expanduser().resolve())
        if resolved in seen_roots:
            return
        if not should_init and not _is_initialized_root(resolved):
            return
        proj, kb = _get_project_kb(resolved, auto_init=should_init)
        seen_roots.add(str(proj.root))
        targets.append((label, proj, kb))

    if scope == "global":
        _add("global", global_root or project_root, should_init=True)
    elif scope == "project":
        _add("project", project_root, should_init=auto_init or not global_root)
    else:
        # Federated default: check Project KB (if initialized, or if no global_root) + Global KB (always auto-init)
        if project_root and not _same_path(project_root, global_root):
            _add("project", project_root, should_init=bool(auto_init and not global_root))
        if global_root:
            _add("global", global_root, should_init=True)
        elif not targets and project_root:
            _add("project", project_root, should_init=auto_init)

    if not targets:
        raise MathSkillError("At least one valid project_root or global_kb_root is required")
    return targets


def _resolve_write_kb(params: dict[str, Any], *, default_to_global: bool = False) -> tuple[str, Project, KnowledgeBase]:
    """Resolve the single target (kb_scope, Project, KnowledgeBase) for a write operation."""
    project_root = params.get("project_root")
    global_root = params.get("global_kb_root")
    raw_scope = params.get("scope")
    scope = str(raw_scope).strip().lower() if isinstance(raw_scope, str) and raw_scope.strip() else (
        "global" if (default_to_global and global_root) or (not project_root and global_root) else "project"
    )
    if scope == "global" and global_root:
        proj, kb = _get_project_kb(global_root, auto_init=True)
        return "global", proj, kb
    if project_root:
        proj, kb = _get_project_kb(project_root, auto_init=True)
        return ("global" if _same_path(project_root, global_root) else "project"), proj, kb
    if global_root:
        proj, kb = _get_project_kb(global_root, auto_init=True)
        return "global", proj, kb
    raise MathSkillError("project_root or global_kb_root is required")


def _auto_embed_if_available(
    project: Project,
    kb: KnowledgeBase,
    *,
    document_id: str | None = None,
    profile_id: str | None = None,
    api_key: str | None = None,
    allow_remote: bool = False,
) -> dict[str, Any]:
    """Best-effort incremental embedding after ingest when a local profile is configured."""
    pdir = project.path("catalog/embedding-profiles")
    if not pdir.is_dir():
        return {}
    chosen_id = profile_id
    if not chosen_id:
        for p in sorted(pdir.glob("*.json")):
            try:
                cfg = read_json(p)
                if cfg.get("provider") in {"local_onnx", "local_sentence_transformers"}:
                    chosen_id = cfg["profile_id"]
                    break
            except Exception:
                continue
    if not chosen_id:
        return {}
    try:
        profile = kb.get_profile(chosen_id)
        if profile.get("provider") == "manual":
            return {}
        if profile.get("provider") == "openai_compatible" and not allow_remote:
            return {}
        out: dict[str, Any] = {"profile_id": chosen_id}
        blocks = kb.list_blocks(document_id)
        if blocks:
            records = []
            for start in range(0, len(blocks), 32):
                batch = blocks[start : start + 32]
                vecs = local_vectors(
                    project,
                    profile,
                    [b["text"] for b in batch],
                    api_key=api_key,
                    allow_remote=allow_remote,
                )
                records.extend({"block_id": b["block_id"], "vector": v} for b, v in zip(batch, vecs))
            if records:
                out["embedded_blocks"] = kb.add_vectors(profile, records)["count"]
        cards = kb.list_method_cards(document_id)
        if cards:
            c_records = []
            for start in range(0, len(cards), 32):
                batch = cards[start : start + 32]
                vecs = local_vectors(
                    project,
                    profile,
                    [card_structural_text(c) for c in batch],
                    api_key=api_key,
                    allow_remote=allow_remote,
                )
                c_records.extend({"card_id": c["card_id"], "vector": v} for c, v in zip(batch, vecs))
            if c_records:
                out["embedded_cards"] = kb.add_card_vectors(profile, c_records)["card_vectors"]
        return out
    except Exception:
        return {}


def _empty_kb_stats() -> dict[str, Any]:
    return {
        "documents": 0,
        "blocks": 0,
        "method_cards": 0,
        "heuristic_cards": 0,
        "distilled_cards": 0,
        "radar_entries": 0,
        "domains": [],
        "math_branches": [],
        "techniques_count": 0,
        "profiles": [],
        "embedded_blocks": 0,
    }


def _compute_federated_stats(params: dict[str, Any]) -> dict[str, Any]:
    global_root = params.get("global_kb_root")
    project_root = params.get("project_root")

    g_stats = _empty_kb_stats()
    p_stats = _empty_kb_stats()

    if isinstance(global_root, str) and global_root.strip():
        _, g_kb = _get_project_kb(global_root, auto_init=True)
        g_stats = g_kb.stats()

    if (
        isinstance(project_root, str)
        and project_root.strip()
        and not _same_path(project_root, global_root)
        and _is_initialized_root(project_root)
    ):
        _, p_kb = _get_project_kb(project_root, auto_init=False)
        p_stats = p_kb.stats()

    domains = sorted(set(g_stats["domains"]) | set(p_stats["domains"]))
    branches = sorted(set(g_stats["math_branches"]) | set(p_stats["math_branches"]))
    profiles = sorted(set(g_stats["profiles"]) | set(p_stats["profiles"]))
    combined = {
        "documents": g_stats["documents"] + p_stats["documents"],
        "blocks": g_stats["blocks"] + p_stats["blocks"],
        "method_cards": g_stats["method_cards"] + p_stats["method_cards"],
        "heuristic_cards": g_stats["heuristic_cards"] + p_stats["heuristic_cards"],
        "distilled_cards": g_stats["distilled_cards"] + p_stats["distilled_cards"],
        "radar_entries": g_stats["radar_entries"] + p_stats["radar_entries"],
        "domains": domains,
        "math_branches": branches,
        "techniques_count": g_stats["techniques_count"] + p_stats["techniques_count"],
        "profiles": profiles,
        "embedded_blocks": g_stats["embedded_blocks"] + p_stats["embedded_blocks"],
    }
    return {
        "combined": combined,
        "global": g_stats,
        "project": p_stats,
        "global_kb_root": str(Path(global_root).expanduser().resolve()) if global_root else None,
    }


def handle_rpc(method: str, params: dict[str, Any]) -> Any:
    if method == "ping":
        return {"ok": True, "versions": versions()}
    if method == "clear_cache":
        _KB_CACHE.clear()
        clear_embedding_cache()
        return {"ok": True}
    if method == "shutdown":
        return {"ok": True, "shutdown": True}

    project_root = params.get("project_root")
    global_kb_root = params.get("global_kb_root")

    if method == "init":
        target_root = project_root or global_kb_root
        project = Project.init(target_root)
        _KB_CACHE[str(project.root)] = (project, KnowledgeBase(project))
        return {
            "status": "success",
            "schema_version": project.config["schema_version"],
            "runtime_network_policy": "local_only",
        }
    if method == "doctor":
        initialized = bool(project_root and _is_initialized_root(project_root))
        cfg = {}
        if initialized:
            project, _ = _get_project_kb(project_root)
            cfg = project.config
        global_stats = None
        if isinstance(global_kb_root, str) and global_kb_root.strip():
            _, g_kb = _get_project_kb(global_kb_root, auto_init=True)
            global_stats = g_kb.stats()
        return {
            "status": "success",
            "initialized": initialized,
            "versions": versions(),
            "schema_version": cfg.get("schema_version", 1),
            "runtime_network_policy": cfg.get("network_policy", "local_only"),
            "embedding_profile": cfg.get("embedding_profile"),
            "global_kb_root": str(Path(global_kb_root).expanduser().resolve()) if global_kb_root else None,
            "global_kb_stats": global_stats,
            "capabilities": [
                "global_federated_kb",
                "batch_literature_compounding",
                "dual_track_method_cards",
                "three_channel_dynamic_router",
                "l0_readonly_radar",
                "lancedb_fts_bm25",
                "parquet_vector_storage",
                "incremental_vector_upsert",
                "multi_tier_embeddings",
                "symbolic_numeric_compute",
                "ode_equation_series_dimensional",
                "first_class_plotting_echarts_matplotlib",
                "controlled_scientific_python_scripts",
                "high_dim_qmc_integration",
                "async_long_compute_jobs",
                "external_taxonomy_packs",
            ],
            "pdf_extractors": list_pdf_extractors(),
            "limits": [
                "No automatic QFT amplitude generation",
                "PDF extraction is not OCR",
                "No model downloaded by default",
                "Method cards and radar entries are discovery indices, not citeable literature proof",
            ],
        }

    # --- Federated & Global KB Operations ---

    if method == "kb_stats":
        return _compute_federated_stats(params)

    if method == "documents":
        targets = _resolve_read_kbs(params)
        global_shas: set[str] = set()
        docs_out: list[dict[str, Any]] = []
        for scope_label, _, kb in targets:
            if scope_label == "global":
                for d in kb.list_documents():
                    for f in d.get("files") or []:
                        if f.get("sha256"):
                            global_shas.add(f["sha256"])
        for scope_label, _, kb in targets:
            for d in kb.list_documents():
                files = d.get("files") or []
                synced = scope_label == "global" or (
                    bool(files) and all(f.get("sha256") in global_shas for f in files)
                )
                docs_out.append({**d, "kb_scope": scope_label, "synced_to_global": synced})
        return {"documents": docs_out}

    if method == "sections":
        doc_id = params.get("document_id")
        targets = _resolve_read_kbs(params)
        secs_out: list[dict[str, Any]] = []
        convs_out: dict[str, Any] = {}
        for scope_label, _, kb in targets:
            if doc_id:
                try:
                    for s in kb.list_sections(doc_id):
                        secs_out.append({**s, "kb_scope": scope_label})
                    convs_out[doc_id] = kb.get_conventions(doc_id)
                except MathSkillError:
                    continue
            else:
                for s in kb.list_sections():
                    secs_out.append({**s, "kb_scope": scope_label})
                for d in kb.list_documents():
                    convs_out.setdefault(d["document_id"], kb.get_conventions(d["document_id"]))
        return {"sections": secs_out, "conventions": convs_out}

    if method == "ingest":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=False)
        raw_doc_id = params.get("document_id")
        source = params["source"]
        allow_external = bool(params.get("allow_external_source", scope_label == "global"))
        auto_extract_cards = bool(params.get("auto_extract_cards", True))
        if not isinstance(raw_doc_id, str) or not raw_doc_id.strip():
            existing_ids = {d["document_id"] for d in target_kb.list_documents()}
            raw_doc_id = safe_document_id_for_path(Path(str(source)), existing_ids)
        doc = target_kb.ingest(
            source,
            raw_doc_id,
            params.get("title"),
            params.get("origin_kind", "literature"),
            work_id=params.get("work_id"),
            version_label=params.get("version_label"),
            relations=params.get("relations"),
            doc_role=params.get("doc_role", "auto"),
            rebuild_index=not bool(params.get("defer_index", False)),
            allow_external_source=allow_external,
            auto_extract_cards=auto_extract_cards,
        )
        cards_count = len(target_kb.list_method_cards(doc["document_id"])) if not params.get("defer_index") else 0
        embed_info = (
            _auto_embed_if_available(
                target_proj,
                target_kb,
                document_id=doc["document_id"],
                profile_id=params.get("profile_id"),
                api_key=params.get("api_key"),
                allow_remote=bool(params.get("allow_remote", False)),
            )
            if bool(params.get("auto_embed", True)) and not params.get("defer_index")
            else {}
        )
        return {
            **doc,
            "kb_scope": scope_label,
            "cards_created": cards_count,
            **embed_info,
        }

    if method == "batch_ingest":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=True)
        sources = params.get("sources")
        if isinstance(sources, str):
            sources = [sources]
        res = target_kb.batch_ingest(
            sources,
            doc_role=params.get("doc_role", "auto"),
            origin_kind=params.get("origin_kind", "literature"),
            allow_external_source=bool(params.get("allow_external_source", True)),
            auto_extract_cards=bool(params.get("auto_extract_cards", True)),
        )
        embed_info = (
            _auto_embed_if_available(
                target_proj,
                target_kb,
                profile_id=params.get("profile_id"),
                api_key=params.get("api_key"),
                allow_remote=bool(params.get("allow_remote", False)),
            )
            if res["ingested_count"] > 0 and bool(params.get("auto_embed", True))
            else {}
        )
        return {
            **res,
            "kb_scope": scope_label,
            **embed_info,
            "stats": target_kb.stats(),
        }

    if method == "promote_doc_to_global":
        if not project_root or not global_kb_root:
            raise MathSkillError("Both project_root and global_kb_root are required to promote a document")
        doc_id = params["document_id"]
        src_proj, src_kb = _get_project_kb(project_root, auto_init=False)
        dst_proj, dst_kb = _get_project_kb(global_kb_root, auto_init=True)
        src_docs = {d["document_id"]: d for d in src_kb.list_documents()}
        if doc_id not in src_docs:
            raise MathSkillError(f"Unknown project document_id: {doc_id}")
        src_doc = src_docs[doc_id]
        snapshot_dir = src_proj.path("sources/" + doc_id, must_exist=True)
        files = src_doc.get("files") or []
        source_target: Path = snapshot_dir
        if len(files) == 1:
            single = src_proj.path(files[0]["relative_path"], must_exist=True)
            if single.is_file():
                source_target = single
        dst_existing_ids = {d["document_id"] for d in dst_kb.list_documents()}
        target_doc_id = doc_id
        # Check if doc_id collides with different bytes in Global KB
        if target_doc_id in dst_existing_ids:
            dst_doc_existing = next(d for d in dst_kb.list_documents() if d["document_id"] == target_doc_id)
            old_shas = sorted(f["sha256"] for f in dst_doc_existing.get("files") or [])
            new_shas = sorted(f["sha256"] for f in files)
            if old_shas != new_shas:
                target_doc_id = safe_document_id_for_path(
                    Path(src_doc["title"] or doc_id),
                    dst_existing_ids,
                    content_sha256=(new_shas[0] if new_shas else None),
                )
        promoted_doc = dst_kb.ingest(
            str(source_target),
            target_doc_id,
            title=src_doc.get("title"),
            origin_kind=src_doc.get("origin_kind", "literature"),
            doc_role=src_doc.get("doc_role") or "auto",
            rebuild_index=True,
            allow_external_source=True,
            auto_extract_cards=True,
        )
        # Migrate any curated ai_draft MethodCards from project doc to global doc
        migrated_ai_cards = 0
        try:
            dst_blocks = {b["block_id"] for b in dst_kb.list_blocks(target_doc_id)}
            for card in src_kb.list_method_cards(doc_id):
                if card.get("origin_kind") != "ai_draft":
                    continue
                anchors = [bid for bid in card.get("anchor_block_ids", []) if bid in dst_blocks]
                if not anchors:
                    anchors = list(dst_blocks)[:2]
                if anchors:
                    dst_kb.save_method_card(
                        {
                            **card,
                            "document_id": target_doc_id,
                            "work_id": promoted_doc["work_id"],
                            "anchor_block_ids": anchors,
                        }
                    )
                    migrated_ai_cards += 1
        except Exception:
            pass
        embed_info = _auto_embed_if_available(
            dst_proj,
            dst_kb,
            document_id=target_doc_id,
            profile_id=params.get("profile_id"),
            api_key=params.get("api_key"),
            allow_remote=bool(params.get("allow_remote", False)),
        )
        return {
            "ok": True,
            "kb_scope": "global",
            "document": {**promoted_doc, "kb_scope": "global", "synced_to_global": True},
            "cards_created": len(dst_kb.list_method_cards(target_doc_id)),
            "migrated_ai_cards": migrated_ai_cards,
            **embed_info,
        }

    if method == "radar_scan":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
        res = target_kb.radar_scan(
            params["source"],
            batch_id=params.get("batch_id", "default"),
            allowed_external_roots=params.get("allowed_external_roots"),
        )
        return {**res, "kb_scope": scope_label}

    if method == "radar_list":
        targets = _resolve_read_kbs(params)
        entries_out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for scope_label, _, kb in targets:
            for entry in kb.list_radar(params.get("batch_id")):
                rid = entry.get("radar_id")
                if rid not in seen_ids:
                    seen_ids.add(rid)
                    entries_out.append({**entry, "kb_scope": scope_label})
        return {"entries": entries_out}

    if method == "cards":
        doc_id = params.get("document_id")
        targets = _resolve_read_kbs(params)
        cards_out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for scope_label, _, kb in targets:
            try:
                for c in kb.list_method_cards(doc_id):
                    cid = c["card_id"]
                    if cid not in seen_ids:
                        seen_ids.add(cid)
                        cards_out.append({**c, "kb_scope": scope_label})
            except MathSkillError:
                continue
        return {"cards": cards_out}

    if method == "card_extract":
        if params.get("scope"):
            scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
            cards = target_kb.extract_method_cards(params.get("document_id"))
            return {
                "cards_created": len(cards),
                "cards": [{**c, "kb_scope": scope_label} for c in cards],
                "kb_scope": scope_label,
            }
        # Extract across all active targets when scope is not pinned
        targets = _resolve_read_kbs(params)
        all_cards: list[dict[str, Any]] = []
        for scope_label, _, kb in targets:
            if not kb.list_documents():
                continue
            try:
                created = kb.extract_method_cards(params.get("document_id"))
                all_cards.extend({**c, "kb_scope": scope_label} for c in created)
            except MathSkillError:
                continue
        return {"cards_created": len(all_cards), "cards": all_cards}

    if method == "card_add":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=True)
        card_payload = params["card"]
        if bool(params.get("allow_distilled", True)):
            saved = target_kb.save_distilled_card(card_payload)
        else:
            saved = target_kb.save_method_card(card_payload)
        _auto_embed_if_available(
            target_proj,
            target_kb,
            document_id=saved.get("document_id"),
            profile_id=params.get("profile_id"),
            api_key=params.get("api_key"),
            allow_remote=bool(params.get("allow_remote", False)),
        )
        return {**saved, "kb_scope": scope_label}

    if method == "show":
        block_id = params["block_id"]
        hint_scope = params.get("kb_scope")
        targets = _resolve_read_kbs(params)
        if hint_scope in {"global", "project"}:
            targets = sorted(targets, key=lambda item: 0 if item[0] == hint_scope else 1)
        last_err: Exception | None = None
        for scope_label, proj, kb in targets:
            try:
                blk = kb.get_block(block_id)
                enriched = apply_reviews(proj, [blk])[0]
                return {**enriched, "kb_scope": scope_label}
            except MathSkillError as exc:
                last_err = exc
        raise last_err or MathSkillError(f"block not found: {block_id}")

    if method == "check":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=False)
        return {**target_kb.verify(), "kb_scope": scope_label}

    if method == "rebuild":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=False)
        return {**target_kb.rebuild(), "kb_scope": scope_label}

    if method == "search":
        mode = params.get("mode", "fts")
        query = params["query"]
        limit = int(params.get("limit", 8))
        doc_id = params.get("document_id")
        profile_id = params.get("profile_id")
        targets = _resolve_read_kbs(params)

        merged_hits: list[dict[str, Any]] = []
        seen_blocks: set[str] = set()
        for scope_label, proj, kb in targets:
            if not kb.list_documents():
                continue
            try:
                if mode == "lexical":
                    hits = kb.search(query, limit, doc_id)
                elif mode == "fts":
                    hits = kb.fts_search(query, limit, doc_id)
                else:
                    if not profile_id:
                        raise MathSkillError(f"{mode} search requires profile_id")
                    profile = kb.get_profile(profile_id)
                    vector = local_vectors(
                        proj,
                        profile,
                        [query],
                        query=True,
                        api_key=params.get("api_key"),
                        allow_remote=bool(params.get("allow_remote", False)),
                    )[0]
                    if mode == "semantic":
                        hits = kb.vector_search(vector, profile_id, limit, doc_id)
                    else:
                        hits = kb.hybrid_search(
                            query,
                            vector,
                            profile_id,
                            limit,
                            doc_id,
                            lex_weight=float(params.get("lex_weight", 0.5)),
                        )
            except MathSkillError:
                if len(targets) > 1 and mode in {"semantic", "hybrid"}:
                    # Graceful fallback to FTS on a secondary KB that does not have this embedding profile
                    hits = kb.fts_search(query, limit, doc_id)
                elif len(targets) > 1 and doc_id:
                    continue
                else:
                    raise
            for h in apply_reviews(proj, hits):
                bid = h["block_id"]
                if bid not in seen_blocks:
                    seen_blocks.add(bid)
                    merged_hits.append({**h, "kb_scope": scope_label})

        merged_hits.sort(
            key=lambda h: float(h.get("rrf_score", h.get("bm25_score", 0.0))),
            reverse=True,
        )
        return {"mode": mode, "results": merged_hits[:limit]}

    if method == "route":
        raw_query = params["query"]
        abstract_query = params.get("abstract_query")
        slots = tuple(int(x) for x in params.get("slots", [3, 2, 3]))
        profile_id = params.get("profile_id")
        lambda_inspire = float(params.get("lambda_inspire", 0.35))
        mmr_diversity = float(params.get("mmr_diversity", 0.45))
        include_radar = bool(params.get("include_radar", False))
        exclude_same_context = bool(params.get("exclude_same_context", False))
        context_domain = params.get("context_domain")

        targets = _resolve_read_kbs(params)
        eff_abs = (abstract_query or "").strip() or decontextualize_query(raw_query)

        channel_a_all: list[dict[str, Any]] = []
        channel_m_all: list[dict[str, Any]] = []
        channel_b_all: list[dict[str, Any]] = []
        scopes_searched: list[str] = []
        active_domains: list[str] = []
        last_plan: dict[str, Any] | None = None

        for scope_label, proj, kb in targets:
            has_docs = bool(kb.list_documents())
            has_radar = include_radar and bool(kb.list_radar())
            if not has_docs and not has_radar:
                continue
            scopes_searched.append(scope_label)

            use_profile_id: str | None = None
            raw_vec = None
            abs_vec = None
            if profile_id:
                try:
                    profile = kb.get_profile(profile_id)
                    raw_vec, abs_vec = local_vectors(
                        proj,
                        profile,
                        [raw_query, eff_abs],
                        query=True,
                        api_key=params.get("api_key"),
                        allow_remote=bool(params.get("allow_remote", False)),
                    )
                    use_profile_id = profile_id
                except Exception:
                    # Graceful BM25/structural fallback if this KB doesn't have vectors for profile_id
                    use_profile_id = None
                    raw_vec = None
                    abs_vec = None

            routed = kb.route_search(
                raw_query,
                abstract_query=abstract_query,
                current_domain=context_domain,
                lambda_inspire=lambda_inspire,
                mmr_diversity=mmr_diversity,
                slots=slots,
                profile_id=use_profile_id,
                raw_vector=raw_vec,
                abstract_vector=abs_vec,
                include_radar=include_radar,
                exclude_same_context=exclude_same_context,
            )
            last_plan = routed.get("query_plan")
            for dom in (last_plan or {}).get("active_context_domains", []):
                if dom not in active_domains:
                    active_domains.append(dom)

            reviewed_a = apply_reviews(proj, routed["channels"]["channel_a_relevance"])
            channel_a_all.extend({**item, "kb_scope": scope_label} for item in reviewed_a)
            channel_m_all.extend(
                {**item, "kb_scope": scope_label} for item in routed["channels"]["channel_m_framework"]
            )
            channel_b_all.extend(
                {**item, "kb_scope": scope_label} for item in routed["channels"]["channel_b_inspiration"]
            )

        # Deduplicate & rank across federated scopes
        dedup_a: dict[str, dict[str, Any]] = {}
        for item in sorted(
            channel_a_all,
            key=lambda x: float(x.get("rrf_score", x.get("bm25_score", 0.0))),
            reverse=True,
        ):
            bid = item["block_id"]
            if bid not in dedup_a:
                dedup_a[bid] = item
        final_a = list(dedup_a.values())[: slots[0]]

        dedup_m: dict[str, dict[str, Any]] = {}
        for item in sorted(
            channel_m_all,
            key=lambda x: float(x.get("framework_score", 0.0)),
            reverse=True,
        ):
            cid = item.get("card_id") or item.get("document_id") or str(len(dedup_m))
            if cid not in dedup_m:
                dedup_m[cid] = item
        final_m = list(dedup_m.values())[: slots[1]]

        dedup_b: dict[str, dict[str, Any]] = {}
        for item in sorted(
            channel_b_all,
            key=lambda x: float(x.get("contrastive_score", 0.0)),
            reverse=True,
        ):
            cid = item.get("card_id") or item.get("radar_id") or str(len(dedup_b))
            if cid not in dedup_b:
                dedup_b[cid] = item
        final_b = list(dedup_b.values())[: slots[2]]

        query_plan = last_plan or {
            "raw_query": raw_query,
            "effective_abstract_query": eff_abs,
            "active_context_domains": active_domains,
            "lambda_inspire": lambda_inspire,
            "mmr_diversity": mmr_diversity,
            "slots": {"channel_a": slots[0], "channel_m": slots[1], "channel_b": slots[2]},
        }
        query_plan = {
            **query_plan,
            "active_context_domains": active_domains or query_plan.get("active_context_domains", []),
            "kb_scopes_searched": scopes_searched,
        }
        return {
            "query_plan": query_plan,
            "channels": {
                "channel_a_relevance": final_a,
                "channel_m_framework": final_m,
                "channel_b_inspiration": final_b,
            },
        }

    if method == "read_source_file":
        rel = str(params.get("relative_path") or "").strip()
        if not rel:
            raise MathSkillError("relative_path is required")
        hint_scope = params.get("kb_scope")
        targets = _resolve_read_kbs(params)
        if hint_scope in {"global", "project"}:
            targets = sorted(targets, key=lambda item: 0 if item[0] == hint_scope else 1)
        found_path: Path | None = None
        found_scope: str | None = None
        for scope_label, proj, _ in targets:
            try:
                candidate = proj.path(rel)
                if candidate.is_file():
                    found_path = candidate
                    found_scope = scope_label
                    break
            except MathSkillError:
                continue
        if found_path is None:
            raise MathSkillError(f"Source file not found: {rel}")
        raw = found_path.read_bytes()
        if len(raw) > 25 * 1024 * 1024:
            raise MathSkillError("Source file exceeds 25 MiB preview limit")
        ext = found_path.suffix.lower()
        if ext == ".pdf":
            return {
                "relative_path": rel,
                "kb_scope": found_scope,
                "mime_type": "application/pdf",
                "base64": base64.b64encode(raw).decode("ascii"),
                "bytes": len(raw),
            }
        return {
            "relative_path": rel,
            "kb_scope": found_scope,
            "mime_type": "text/plain",
            "text": raw.decode("utf-8", errors="replace"),
            "bytes": len(raw),
        }

    if method == "profiles":
        targets = _resolve_read_kbs(params)
        items: list[dict[str, Any]] = []
        seen_pids: set[str] = set()
        for scope_label, proj, _ in targets:
            pdir = proj.path("catalog/embedding-profiles")
            if not pdir.is_dir():
                continue
            for p in sorted(pdir.glob("*.json")):
                cfg = read_json(p)
                pid = cfg.get("profile_id")
                if pid not in seen_pids:
                    seen_pids.add(pid)
                    items.append({**cfg, "kb_scope": scope_label})
        return {"profiles": items}

    if method == "profile_add":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
        return {**target_kb.save_profile(params["profile"]), "kb_scope": scope_label}

    if method == "embed":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=True)
        profile_id = params["profile_id"]
        target = params.get("target", "all")
        doc_id = params.get("document_id")
        profile = target_kb.get_profile(profile_id)
        target_kb._assert_ready()
        summary: dict[str, Any] = {"profile_id": profile_id, "kb_scope": scope_label}
        api_key = params.get("api_key")
        allow_remote = bool(params.get("allow_remote", False))
        if target in {"blocks", "all"}:
            blocks = target_kb.list_blocks(doc_id)
            if not blocks and target == "blocks":
                raise MathSkillError("No matching blocks to embed")
            records = []
            for start in range(0, len(blocks), 32):
                batch = blocks[start : start + 32]
                vecs = local_vectors(
                    target_proj, profile, [b["text"] for b in batch], api_key=api_key, allow_remote=allow_remote
                )
                records.extend({"block_id": b["block_id"], "vector": v} for b, v in zip(batch, vecs))
            if records:
                summary["blocks_embedded"] = target_kb.add_vectors(profile, records)["count"]
        if target in {"cards", "all"}:
            cards = target_kb.list_method_cards(doc_id)
            if not cards and target == "cards":
                raise MathSkillError("No matching method cards to embed; run card-extract first")
            c_records = []
            for start in range(0, len(cards), 32):
                batch = cards[start : start + 32]
                vecs = local_vectors(
                    target_proj,
                    profile,
                    [card_structural_text(c) for c in batch],
                    api_key=api_key,
                    allow_remote=allow_remote,
                )
                c_records.extend({"card_id": c["card_id"], "vector": v} for c, v in zip(batch, vecs))
            if c_records:
                summary["cards_embedded"] = target_kb.add_card_vectors(profile, c_records)["card_vectors"]
        if target in {"radar", "all"}:
            radar_entries = target_kb.list_radar()
            if radar_entries:
                r_records = []
                for start in range(0, len(radar_entries), 32):
                    batch = radar_entries[start : start + 32]
                    texts = [f"{r['title']}\n{card_structural_text(r)}\n{r.get('envelope_excerpt', '')}" for r in batch]
                    vecs = local_vectors(target_proj, profile, texts, api_key=api_key, allow_remote=allow_remote)
                    r_records.extend({"radar_id": r["radar_id"], "vector": v} for r, v in zip(batch, vecs))
                if r_records:
                    summary["radar_embedded"] = target_kb.add_radar_vectors(profile, r_records)["radar_vectors"]
        return summary

    # --- Project-Scoped Compute / Runs / Reviews ---
    auto_init = bool(params.get("auto_init", False))
    project, _ = _get_project_kb(project_root or global_kb_root, auto_init=auto_init)

    if method == "compute":
        task = params["task"]
        timeout = float(params.get("timeout", 45))
        return compute_record(project, task, timeout=timeout)
    if method == "plot":
        task = {**params["task"], "operation": "param_sweep"}
        timeout = float(params.get("timeout", 45))
        return compute_record(project, task, timeout=timeout)
    if method == "run_script":
        return run_scientific_script(
            project,
            code=params["code"],
            title=str(params.get("title") or "Scientific Python Experiment"),
            source_blocks=params.get("source_blocks"),
            timeout=float(params.get("timeout", 60)),
        )
    if method == "runs_list":
        return {"runs": list_runs(project, limit=int(params.get("limit", 50)))}
    if method == "run_read":
        return read_run(project, params["run_id"])
    if method == "job_submit":
        kind = str(params.get("kind") or "compute")
        return _submit_async_job(project, kind, params)
    if method == "job_status":
        job_id = params.get("job_id")
        with _JOBS_LOCK:
            if job_id:
                job = _JOBS.get(str(job_id))
                if not job:
                    raise MathSkillError(f"Unknown scientific job_id: {job_id}")
                return _job_public(job)
            root_str = str(project.root)
            return {
                "jobs": [
                    _job_public(j)
                    for j in reversed(list(_JOBS.values()))
                    if j["project_root"] == root_str
                ]
            }
    if method == "job_cancel":
        job_id = str(params.get("job_id") or "")
        with _JOBS_LOCK:
            job = _JOBS.get(job_id)
            if not job:
                raise MathSkillError(f"Unknown scientific job_id: {job_id}")
            job["cancel_event"].set()
            if job["status"] in {"queued", "running"}:
                job["status"] = "cancelled"
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()
            return _job_public(job)
    if method == "review_add":
        return add_review(project, params["review"])
    if method == "reviews_list":
        return {"reviews": list_reviews(project, block_id=params.get("block_id"))}

    raise MathSkillError(f"Unknown sidecar method: {method}")


def main() -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    # Announce readiness to parent Runtime Host
    sys.stdout.write(json.dumps({"event": "ready", "versions": versions()}, ensure_ascii=False) + "\n")
    sys.stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise MathSkillError("RPC frame must be a JSON object")
            req_id = req.get("id")
            method = req.get("method")
            params = req.get("params") or {}
            if not isinstance(method, str) or not isinstance(params, dict):
                raise MathSkillError("RPC frame requires string method and object params")
            result = handle_rpc(method, params)
            resp = {"id": req_id, "ok": True, "result": result}
            sys.stdout.write(json.dumps(resp, ensure_ascii=False, allow_nan=False) + "\n")
            sys.stdout.flush()
            if method == "shutdown":
                return 0
        except Exception as exc:
            err_payload = {
                "id": req_id,
                "ok": False,
                "error": {
                    "type": type(exc).__name__,
                    "message": str(exc),
                    "traceback": traceback.format_exc(limit=4) if not isinstance(exc, MathSkillError) else None,
                },
            }
            sys.stdout.write(json.dumps(err_payload, ensure_ascii=False, allow_nan=False) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
