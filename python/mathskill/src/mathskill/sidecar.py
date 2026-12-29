"""Cross-platform persistent JSONL RPC Sidecar for TSUNAMI Sci Runtime Host.

Runs over stdin/stdout (100% portable across Windows and macOS; no socket path limits).
Keeps KnowledgeBase instances and optional local embedding models warm in memory while
delegating bounded calculations and scientific Python scripts to isolated subprocess workers.

Requests are answered in any order. Short requests that use a knowledge base run one after another
on the library thread. Computations run beside it and only look up the sources they cite. So do
imports and other long library tasks: they return to the library thread for the short steps in
which they change the library. A rebuild, the second look of a check and the repair at the start of
an import instead hold the library's lock, so requests that write (or find the index out of date)
wait for them.
"""

from __future__ import annotations

import base64
from collections.abc import Callable, Collection
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import functools
import json
import os
import sys
import threading
import time
import traceback
import unicodedata
import uuid
from pathlib import Path
from typing import Any

from . import workers
from .cards import card_structural_text
from .core import MathSkillError, Project, read_json
from .embeddings import clear_embedding_cache, local_vectors
from .knowledge import AlreadyStored, KnowledgeBase, own_card_id, safe_document_id_for_path
from .normalization import decontextualize_query
from .pdf_extractors import list_pdf_extractors
from .physics_terms import translated_terms
from .reviews import add_review, apply_reviews, check_review, list_reviews
from .runs import compute_record, list_runs, read_run, versions
from .script_runner import run_scientific_script
from .workers import TaskCancelled, TaskControl

_KB_CACHE: dict[str, tuple[Project, KnowledgeBase]] = {}
_KB_CACHE_LOCK = threading.Lock()
MAX_CACHED_PROJECTS = 12
_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()
MAX_STORED_JOBS = 100
ASYNC_COMPUTE_TIMEOUTS = {"compute": 300.0, "plot": 120.0, "run_script": 600.0}
# Results of tasks on a whole library list at most this much, so that they fit into one response.
MAX_LISTED_FILES = 500
MAX_LISTED_CARDS = 50
# So many older texts without a vector are embedded along with a single paper; more wait for a folder import.
MAX_LEFTOVERS = 256

_THREAD = threading.local()
_LIBRARY = ThreadPoolExecutor(
    max_workers=1, thread_name_prefix="sci-library", initializer=lambda: setattr(_THREAD, "is_library", True)
)
# These wait for each other; each one is already parallel where that helps.
_LIBRARY_TASKS = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sci-library-task")
_PARALLEL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="sci-parallel")
# Background computations; each spends its time waiting for a process.
_COMPUTATIONS = ThreadPoolExecutor(max_workers=32, thread_name_prefix="sci-computation")
_STOPPING = threading.Event()
# The requests of PARALLEL_METHODS that are not answered yet, by their ID: set one to end its work.
_CANCELLED: dict[Any, threading.Event] = {}

# Their duration grows with the library, so job_submit also runs them in the background.
LIBRARY_TASK_METHODS = frozenset({"batch_ingest", "radar_scan", "card_extract", "check", "rebuild", "embed"})
PARALLEL_METHODS = frozenset(
    {
        "compute",
        "plot",
        "run_script",
        "runs_list",
        "run_read",
        "read_source_file",
        "ingest",
        "promote_doc_to_global",
    }
)
# These answer at once, so progress and cancellation work however busy the kernel is.
IMMEDIATE_METHODS = frozenset({"ping", "cancel", "job_submit", "job_status", "job_cancel"})


def _on_library_thread(step: Callable[[], Any]) -> Any:
    return step() if getattr(_THREAD, "is_library", False) else _LIBRARY.submit(step).result()


def _asks_a_model(method: str, params: dict[str, Any]) -> bool:
    """Tell whether a request may have to wait for an embedding model before it can use the library."""
    return method in {"search", "route"} and bool(params.get("profile_id"))


def _merge_index_later(kb: KnowledgeBase) -> None:
    """Merge papers added to the library into its search index, which nobody has to wait for."""
    if not _STOPPING.is_set():
        _LIBRARY_TASKS.submit(kb.refresh_search_index, _STOPPING.is_set)


def _job_public(job: dict[str, Any], *, with_result: bool = True) -> dict[str, Any]:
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
        "cancel_requested": job["cancel_event"].is_set(),
        **({"progress": job["progress"]} if "progress" in job else {}),
        **({"result": job["result"]} if with_result and "result" in job else {}),
        **({"error": job["error"]} if "error" in job else {}),
    }


def _new_job(root: str, kind: str, title: str) -> dict[str, Any]:
    job: dict[str, Any] = {
        "job_id": f"scijob_{uuid.uuid4().hex[:14]}",
        "kind": kind,
        "project_root": root,
        "title": title,
        "status": "queued",
        "started_at": datetime.now(timezone.utc).isoformat(),
        "started_mono": time.monotonic(),
        "cancel_event": threading.Event(),
    }
    with _JOBS_LOCK:
        if len(_JOBS) >= MAX_STORED_JOBS:
            finished = (job_id for job_id, j in _JOBS.items() if j["status"] not in {"queued", "running"})
            _JOBS.pop(next(finished, next(iter(_JOBS))))
        _JOBS[job["job_id"]] = job
    return job


def _submit_library_task(kind: str, params: dict[str, Any]) -> dict[str, Any]:
    """Queue a long library task; job_status reports on it and job_cancel stops it."""
    root = str(params.get("global_kb_root") or params.get("project_root") or "")
    if not root:
        raise MathSkillError("project_root or global_kb_root is required")
    job = _new_job(str(Path(root).expanduser().resolve()), kind, str(params.get("title") or kind))
    job["progress"] = {}

    def finish(status: str, **outcome: Any) -> None:
        with _JOBS_LOCK:
            job.update(
                outcome,
                status=status,
                finished_at=datetime.now(timezone.utc).isoformat(),
                finished_mono=time.monotonic(),
            )

    def run() -> None:
        with _JOBS_LOCK:
            job["status"] = "running"
            job["started_mono"] = time.monotonic()
        control = TaskControl(
            on_progress=lambda progress: job.__setitem__("progress", progress),
            should_stop=lambda: job["cancel_event"].is_set() or _STOPPING.is_set(),
            run_exclusive=_on_library_thread,
        )
        try:
            control.raise_if_stopped()
            result = handle_rpc(kind, params, control)
            finish("cancelled" if result.get("cancelled") else "succeeded", result=result)
        except TaskCancelled:
            finish("cancelled")
        except Exception as exc:
            finish("failed", error=str(exc) if isinstance(exc, MathSkillError) else f"{type(exc).__name__}: {exc}")

    _LIBRARY_TASKS.submit(run)
    return _job_public(job)


def _run_computation(
    project: Project, kind: str, params: dict[str, Any], *, timeout: float, should_stop: Callable[[], bool]
) -> dict[str, Any]:
    """Run a computation, plot or script of the project; it may cite sources from all active libraries."""
    libraries = [(scope_label, kb) for scope_label, _, kb in _resolve_read_kbs(params)]
    timeout = float(params.get("timeout", timeout))
    if kind == "run_script":
        return run_scientific_script(
            project,
            code=params["code"],
            title=str(params.get("title") or "Scientific Python Experiment"),
            source_blocks=params.get("source_blocks"),
            timeout=timeout,
            libraries=libraries,
            should_stop=should_stop,
        )
    task = {**params["task"], "operation": "param_sweep"} if kind == "plot" else params["task"]
    return compute_record(project, task, timeout=timeout, libraries=libraries, should_stop=should_stop)


def _reason_of_failure(result: dict[str, Any]) -> str:
    """Say why a computation with the status "error" failed."""
    if "error" in result:
        return f"{result['error']['type']}: {result['error']['message']}"
    # The errors of a script end with its exception or with the time limit, if it left any.
    lines = result["stderr"].strip().splitlines()
    return lines[-1][:500] if lines else f"the script ended with exit code {result['exit_code']}"


def _submit_async_job(project: Project, kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    title = str(
        payload.get("title")
        or (payload.get("task", {}).get("operation") if isinstance(payload.get("task"), dict) else None)
        or kind
    )
    job = _new_job(str(project.root), kind, title)
    job["agent_run_id"] = payload.get("agent_run_id")
    cancel_evt = job["cancel_event"]

    def _worker() -> None:
        with _JOBS_LOCK:
            if cancel_evt.is_set():
                job["status"] = "cancelled"
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()
                return
            job["status"] = "running"
        try:
            if kind not in ASYNC_COMPUTE_TIMEOUTS:
                raise MathSkillError(f"Unsupported async job kind: {kind}")
            res = _run_computation(
                project,
                kind,
                payload,
                timeout=ASYNC_COMPUTE_TIMEOUTS[kind],
                should_stop=lambda: cancel_evt.is_set() or _STOPPING.is_set(),
            )
            with _JOBS_LOCK:
                if cancel_evt.is_set():
                    job["status"] = "cancelled"
                else:
                    job["status"] = "succeeded"
                    job["result"] = res
                    if res["status"] == "error":
                        job["status"] = "failed"
                        job["error"] = _reason_of_failure(res)
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()
        except Exception as exc:
            with _JOBS_LOCK:
                job["status"] = "cancelled" if cancel_evt.is_set() else "failed"
                job["error"] = f"{type(exc).__name__}: {exc}"
                job["finished_at"] = datetime.now(timezone.utc).isoformat()
                job["finished_mono"] = time.monotonic()

    _COMPUTATIONS.submit(_worker)
    return _job_public(job)


def _get_project_kb(project_root: str, *, auto_init: bool = False) -> tuple[Project, KnowledgeBase]:
    if not isinstance(project_root, str) or not project_root.strip():
        raise MathSkillError("project_root is required")
    resolved = str(Path(project_root).resolve())
    with _KB_CACHE_LOCK:
        cached = _KB_CACHE.get(resolved)
        if cached is not None:
            if Path(resolved, "mathskill.json").exists():
                return cached
            del _KB_CACHE[resolved]  # the folder was moved away or emptied since
        project = Project.init(resolved, create_root=False) if auto_init else Project(resolved)
        kb = KnowledgeBase(project)
        if len(_KB_CACHE) >= MAX_CACHED_PROJECTS:
            _KB_CACHE.pop(next(iter(_KB_CACHE)))
        _KB_CACHE[resolved] = (project, kb)
    _merge_index_later(kb)  # in case the last kernel was stopped before it got there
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
        return (Path(root).expanduser().resolve() / "mathskill.json").exists()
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


def _resolve_existing_kb_for_scope(params: dict[str, Any], scope: str) -> tuple[str, Project, KnowledgeBase] | None:
    """Resolve an initialized KB matching explicit scope ('global' or 'project') without auto-initializing."""
    root = params.get("global_kb_root") if scope == "global" else params.get("project_root")
    if not isinstance(root, str) or not root.strip() or not _is_initialized_root(root):
        return None
    proj, kb = _get_project_kb(root, auto_init=False)
    return scope, proj, kb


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


def _embed(
    project: Project,
    kb: KnowledgeBase,
    profile: dict[str, Any],
    *,
    targets: Collection[str],
    document_id: str | None,
    only_missing: bool = False,
    params: dict[str, Any],
    control: TaskControl,
) -> dict[str, int]:
    """Compute and store vectors of a document, or of all; return how many vectors each target then has."""

    def of_document(items: list[dict]) -> list[dict]:
        return [i for i in items if document_id is None or i["document_id"] == document_id]

    def missing(items: list[dict], target: str, id_key: str) -> list[dict]:
        stored_ids = kb.stored_vector_ids(profile["profile_id"], target)
        stored[target] = len(stored_ids)
        items = [i for i in items if i[id_key] not in stored_ids]
        return items if len(items) <= MAX_LEFTOVERS else of_document(items)

    def radar_text(entry: dict) -> str:
        return f"{entry['title']}\n{card_structural_text(entry)}\n{entry.get('envelope_excerpt', '')}"

    sources = {
        "blocks": ("block_id", kb.list_blocks, lambda b: b["text"], kb.add_vectors, "count"),
        "cards": ("card_id", kb.list_method_cards, card_structural_text, kb.add_card_vectors, "card_vectors"),
        "radar": ("radar_id", kb.list_radar, radar_text, kb.add_radar_vectors, "radar_vectors"),
    }
    stored: dict[str, int] = {}
    for target in targets:
        id_key, read_items, text_of, add_vectors, count_key = sources[target]
        items = control.run_exclusive(read_items)
        if only_missing:
            items = missing(items, target, id_key)
        elif target != "radar":
            items = of_document(items)
        records: list[dict] = []
        for start in range(0, len(items), 32):
            control.raise_if_stopped()
            batch = items[start : start + 32]
            vectors = local_vectors(
                project,
                profile,
                [text_of(item) for item in batch],
                api_key=params.get("api_key"),
                allow_remote=bool(params.get("allow_remote", False)),
            )
            records.extend({id_key: item[id_key], "vector": v} for item, v in zip(batch, vectors))
            control.on_progress({"phase": "embedding", "total": len(items), "done": len(records)})
        if records:
            stored[target] = control.run_exclusive(functools.partial(add_vectors, profile, records))[count_key]
    return stored


def _auto_embed_if_available(
    project: Project,
    kb: KnowledgeBase,
    document_id: str | None,
    params: dict[str, Any],
    control: TaskControl,
) -> dict[str, Any]:
    """After an import, embed what has no vector yet, if a local profile is configured.

    That includes papers imported while the model was not available. After the import of a single
    document_id it does so only if they are few, because someone is waiting for the answer.
    """
    pdir = project.path("catalog/embedding-profiles")
    if not pdir.is_dir():
        return {}
    chosen_id = params.get("profile_id")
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
        if profile.get("provider") == "openai_compatible" and not params.get("allow_remote", False):
            return {}
        stored = _embed(
            project,
            kb,
            profile,
            targets=("blocks", "cards"),
            document_id=document_id,
            only_missing=True,
            params=params,
            control=control,
        )
        return {"profile_id": chosen_id, **{f"embedded_{target}": count for target, count in stored.items()}}
    except TaskCancelled:
        return {}
    except Exception as exc:  # the papers are imported all the same
        return {"profile_id": chosen_id, "embedding_error": str(exc)}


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
        "set_aside": [],
        "set_aside_count": 0,
        "problems": [],
        "problems_count": 0,
        "index_damage": None,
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

    libraries = (("global", g_stats), ("project", p_stats))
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
        # What the libraries cannot use, each with the library it is in.
        **{
            key: [{**fault, "kb_scope": scope} for scope, stats in libraries for fault in stats[key]]
            for key in ("set_aside", "problems")
        },
        "set_aside_count": g_stats["set_aside_count"] + p_stats["set_aside_count"],
        "problems_count": g_stats["problems_count"] + p_stats["problems_count"],
        "index_damage": g_stats["index_damage"] or p_stats["index_damage"],
    }
    return {
        "combined": combined,
        "global": g_stats,
        "project": p_stats,
        "global_kb_root": str(Path(global_root).expanduser().resolve()) if global_root else None,
    }


def _search(items: list[dict], params: dict[str, Any], text_of: Callable[[dict], Collection[str]]) -> list[dict]:
    """Return the items whose texts together contain every word of params["query"]."""

    def searchable(text: str) -> str:
        return unicodedata.normalize("NFKC", text).casefold()

    words = searchable(str(params.get("query") or "")).split()
    if not words:
        return items
    texts = (searchable("\n".join(text_of(item))) for item in items)
    return [item for item, text in zip(items, texts) if all(word in text for word in words)]


def _has_documents(kb: KnowledgeBase) -> bool:
    """Tell whether a library has papers without reading its catalogue, which a search reads itself."""
    return any(kb.project.path("catalog/documents").glob("*.json"))


def _question_vectors(
    params: dict[str, Any], control: TaskControl, proj: Project, kb: KnowledgeBase, texts: list[str]
) -> list[list[float]]:
    """Embed what a search asks for. Others may use the library meanwhile, for a model can take long to answer."""
    profile = control.run_exclusive(lambda: kb.get_profile(params["profile_id"]))
    return local_vectors(
        proj,
        profile,
        texts,
        query=True,
        api_key=params.get("api_key"),
        allow_remote=bool(params.get("allow_remote", False)),
    )


def _page(items: list, params: dict[str, Any]) -> list:
    """Return params["limit"] items from params["offset"] on, or all of them without a limit."""
    start = max(0, int(params.get("offset") or 0))
    limit = params.get("limit")
    return items[start:] if limit is None else items[start : start + max(0, int(limit))]


def _cancel_job(job: dict[str, Any]) -> dict[str, Any]:
    job["cancel_event"].set()
    # A library task still has to finish its current step; it reports the end itself.
    if job["status"] in {"queued", "running"} and job["kind"] not in LIBRARY_TASK_METHODS:
        job["status"] = "cancelled"
        job["finished_at"] = datetime.now(timezone.utc).isoformat()
        job["finished_mono"] = time.monotonic()
    return _job_public(job)


def _job_roots(params: dict[str, Any]) -> set[str]:
    roots = (params.get("project_root"), params.get("global_kb_root"))
    return {str(Path(root).expanduser().resolve()) for root in roots if isinstance(root, str) and root.strip()}


def _handle_job_request(method: str, params: dict[str, Any]) -> Any:
    if method == "job_submit":
        kind = str(params.get("kind") or "compute")
        if kind in LIBRARY_TASK_METHODS:
            return _submit_library_task(kind, params)
        project, _ = _get_project_kb(
            params.get("project_root") or params.get("global_kb_root"), auto_init=bool(params.get("auto_init", False))
        )
        return _submit_async_job(project, kind, params)
    job_id = str(params.get("job_id") or "")
    with _JOBS_LOCK:
        if method == "job_status" and not job_id:
            roots = _job_roots(params)
            library_tasks = params.get("group") == "library"
            return {
                "jobs": [
                    _job_public(j, with_result=False)
                    for j in reversed(list(_JOBS.values()))
                    if j["project_root"] in roots and (j["kind"] in LIBRARY_TASK_METHODS) == library_tasks
                ]
            }
        agent_run_id = params.get("agent_run_id")
        if method == "job_cancel" and agent_run_id:  # all computations that a run of the agent has started
            unfinished = [j for j in _JOBS.values() if j["status"] in {"queued", "running"}]
            return {"jobs": [_cancel_job(j) for j in unfinished if j.get("agent_run_id") == agent_run_id]}
        job = _JOBS.get(job_id)
        if not job:
            raise MathSkillError(f"Unknown scientific job_id: {job_id}")
        return _cancel_job(job) if method == "job_cancel" else _job_public(job)


def handle_rpc(
    method: str,
    params: dict[str, Any],
    control: TaskControl = TaskControl(should_stop=_STOPPING.is_set, run_exclusive=_on_library_thread),
) -> Any:
    """Answer one request. Imports, computations and the methods in LIBRARY_TASK_METHODS use control."""
    if method == "ping":
        return {"ok": True, "versions": versions()}
    if method == "cancel":
        cancelled = _CANCELLED.get(params.get("request_id"))
        if cancelled is not None:
            cancelled.set()
        return {"ok": cancelled is not None}
    if method == "clear_cache":
        with _KB_CACHE_LOCK:
            _KB_CACHE.clear()
        clear_embedding_cache()
        return {"ok": True}
    if method == "shutdown":
        return {"ok": True, "shutdown": True}
    if method in {"job_submit", "job_status", "job_cancel"}:
        return _handle_job_request(method, params)

    project_root = params.get("project_root")
    global_kb_root = params.get("global_kb_root")

    if method == "init":
        target_root = project_root or global_kb_root
        project = Project.init(target_root)
        _get_project_kb(str(project.root))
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
        global_stats = global_error = None
        if isinstance(global_kb_root, str) and global_kb_root.strip():
            try:
                _, g_kb = _get_project_kb(global_kb_root, auto_init=True)
                global_stats = g_kb.stats()
            except MathSkillError as exc:  # the kernel itself is in order
                global_error = str(exc)
        return {
            "status": "success",
            "initialized": initialized,
            "versions": versions(),
            "schema_version": cfg.get("schema_version", 1),
            "runtime_network_policy": cfg.get("network_policy", "local_only"),
            "embedding_profile": cfg.get("embedding_profile"),
            "global_kb_root": str(Path(global_kb_root).expanduser().resolve()) if global_kb_root else None,
            "global_kb_stats": global_stats,
            "global_kb_error": global_error,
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
        found = _search(
            docs_out,
            params,
            lambda d: [d["title"], d["document_id"], d["work_id"], *(Path(f["relative_path"]).name for f in d["files"])],
        )
        return {"documents": _page(found, params), "total": len(found)}

    if method == "sections":
        doc_id = params.get("document_id")
        listed = [
            (scope_label, kb, d["document_id"])
            for scope_label, _, kb in _resolve_read_kbs(params)
            for d in kb.list_documents()
            if doc_id is None or d["document_id"] == doc_id
        ]
        page = _page(listed, params)
        secs_out: list[dict[str, Any]] = []
        convs_out: dict[str, Any] = {}
        libraries = list(dict.fromkeys((scope, kb) for scope, kb, _ in page))
        unread = 0
        for scope_label, kb in libraries:
            try:
                sections, conventions = kb.read_outlines([d for _, owner, d in page if owner is kb])
            except MathSkillError:
                unread += 1
                if doc_id and unread < len(libraries):  # another library has this document as well
                    continue
                raise
            secs_out.extend({**s, "kb_scope": scope_label} for s in sections)
            for conventions_doc_id, document_conventions in conventions.items():
                convs_out.setdefault(conventions_doc_id, document_conventions)
        return {"sections": secs_out, "conventions": convs_out, "total_documents": len(listed)}

    if method == "ingest":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=False)
        raw_doc_id = params.get("document_id")
        wanted_id = raw_doc_id if isinstance(raw_doc_id, str) and raw_doc_id.strip() else None
        source = params["source"]
        allow_external_source = bool(params.get("allow_external_source", scope_label == "global"))
        allowed_external_roots = params.get("allowed_external_roots")
        try:
            content = target_kb.content_of(
                source,
                allow_external_source=allow_external_source,
                allowed_external_roots=allowed_external_roots,
            )
            target_kb.bring_back(content, control)
            document_id, held = control.run_exclusive(
                lambda: target_kb.place_for(
                    source,
                    content,
                    wanted_id,
                    allow_external_source=allow_external_source,
                    allowed_external_roots=allowed_external_roots,
                )
            )
            if held is not None:
                raise AlreadyStored(held)
            doc = target_kb.ingest(
                source,
                document_id,
                params.get("title"),
                params.get("origin_kind", "literature"),
                work_id=params.get("work_id"),
                version_label=params.get("version_label"),
                relations=params.get("relations"),
                doc_role=params.get("doc_role", "auto"),
                rebuild_index=not bool(params.get("defer_index", False)),
                allow_external_source=allow_external_source,
                allowed_external_roots=allowed_external_roots,
                auto_extract_cards=bool(params.get("auto_extract_cards", True)),
                control=control,
            )
        except AlreadyStored as there:
            return {**there.document, "kb_scope": scope_label, "cards_created": 0, "already_ingested": True}
        if params.get("defer_index"):
            return {**doc, "kb_scope": scope_label, "cards_created": 0}
        _merge_index_later(target_kb)
        cards = control.run_exclusive(lambda: target_kb.list_method_cards(doc["document_id"]))
        embed_info = (
            _auto_embed_if_available(target_proj, target_kb, doc["document_id"], params, control)
            if bool(params.get("auto_embed", True))
            else {}
        )
        return {**doc, "kb_scope": scope_label, "cards_created": len(cards), **embed_info}

    if method == "delete_document":
        doc_id = params.get("document_id")
        if not isinstance(doc_id, str) or not doc_id.strip():
            raise MathSkillError("document_id is required")
        raw_scope = params.get("scope")
        if isinstance(raw_scope, str) and raw_scope.strip().lower() in {"global", "project"}:
            target = _resolve_existing_kb_for_scope(params, raw_scope.strip().lower())
            if target is None:
                raise MathSkillError(f"Unknown document_id: {doc_id}")
            scope_label, _, target_kb = target
            return {**target_kb.delete_document(doc_id), "kb_scope": scope_label}
        for scope_label, _, kb in _resolve_read_kbs(params):
            if kb._doc(doc_id).exists() or doc_id in kb._faults().paper_ids:
                return {**kb.delete_document(doc_id), "kb_scope": scope_label}
        raise MathSkillError(f"Unknown document_id: {doc_id}")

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
            allowed_external_roots=params.get("allowed_external_roots"),
            auto_extract_cards=bool(params.get("auto_extract_cards", True)),
            control=control,
        )
        if res["cancelled"]:
            _merge_index_later(target_kb)
        embed_info = (
            _auto_embed_if_available(target_proj, target_kb, None, params, control)
            if bool(params.get("auto_embed", True))
            else {}
        )
        listed = {
            outcome: res[outcome][:MAX_LISTED_FILES] for outcome in ("ingested", "skipped", "duplicates", "failed")
        }
        return {
            **res,
            **listed,
            "kb_scope": scope_label,
            **embed_info,
            "stats": control.run_exclusive(target_kb.stats),
        }

    if method == "promote_doc_to_global":
        if not project_root or not global_kb_root:
            raise MathSkillError("Both project_root and global_kb_root are required to promote a document")
        doc_id = params["document_id"]
        src_proj, src_kb = _get_project_kb(project_root, auto_init=False)
        dst_proj, dst_kb = _get_project_kb(global_kb_root, auto_init=True)
        src_documents, dst_documents = control.run_exclusive(
            lambda: (src_kb.list_documents(), dst_kb.list_documents())
        )
        src_docs = {d["document_id"]: d for d in src_documents}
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
        dst_existing_ids = {d["document_id"] for d in dst_documents}
        new_shas = sorted(f["sha256"] for f in files)
        # The global library may hold this paper already, under any ID: nothing is stored twice.
        dst_kb.bring_back(new_shas, control)
        target_doc_id, held = control.run_exclusive(
            lambda: dst_kb.place_for(str(source_target), tuple(new_shas), doc_id, allow_external_source=True)
        )
        if held is None:
            # Check if doc_id collides with different bytes in Global KB
            if doc_id.casefold() in {existing.casefold() for existing in dst_existing_ids}:
                target_doc_id = safe_document_id_for_path(
                    Path(src_doc["title"] or doc_id),
                    dst_existing_ids,
                    content_sha256=(new_shas[0] if new_shas else None),
                )
        try:
            promoted_doc = held or dst_kb.ingest(
                str(source_target),
                target_doc_id,
                title=src_doc.get("title"),
                origin_kind=src_doc.get("origin_kind", "literature"),
                doc_role=src_doc.get("doc_role") or "auto",
                rebuild_index=True,
                allow_external_source=True,
                auto_extract_cards=True,
                control=control,
            )
        except AlreadyStored as there:
            promoted_doc = held = there.document
            target_doc_id = held["document_id"]

        _merge_index_later(dst_kb)

        # Migrate any curated ai_draft MethodCards from project doc to global doc
        def migrate_curated_cards() -> int:
            migrated = 0
            try:
                src_blocks = {b["block_id"]: b for b in src_kb.list_blocks(doc_id)}
                dst_blocks = dst_kb.list_blocks(target_doc_id)

                def same_place(block_id: str) -> str:
                    """Return the block at that place there: its ID depends on that of the paper, its size on the version."""
                    block = src_blocks[block_id]

                    def distance(other: dict) -> tuple:
                        return (
                            other["file_sha256"] != block["file_sha256"],
                            abs((other["page_index_1based"] or 0) - (block["page_index_1based"] or 0)),
                            abs((other["line_start"] or 0) - (block["line_start"] or 0)),
                        )

                    return min(dst_blocks, key=distance)["block_id"]

                owners = {c["card_id"]: c["document_id"] for c in dst_kb.list_method_cards()}
                for card in src_kb.list_method_cards(doc_id):
                    if card.get("origin_kind") != "ai_draft":
                        continue
                    anchors = [same_place(bid) for bid in card.get("anchor_block_ids", []) if bid in src_blocks]
                    anchors = list(dict.fromkeys(anchors))
                    if anchors:
                        card_id = card["card_id"]
                        if owners.get(card_id, target_doc_id) != target_doc_id:
                            card_id = own_card_id(card_id, target_doc_id)
                        dst_kb.save_method_card(
                            {
                                **card,
                                "card_id": card_id,
                                "document_id": target_doc_id,
                                "work_id": promoted_doc["work_id"],
                                "anchor_block_ids": anchors,
                            }
                        )
                        migrated += 1
            except Exception as exc:  # the paper is there, and its cards are still in the project
                print(f"could not copy the method cards of {doc_id}: {exc}", file=sys.stderr)
            return migrated

        migrated_ai_cards = control.run_exclusive(migrate_curated_cards)
        embed_info = _auto_embed_if_available(dst_proj, dst_kb, target_doc_id, params, control)
        return {
            "ok": True,
            "kb_scope": "global",
            "document": {**promoted_doc, "kb_scope": "global", "synced_to_global": True},
            "cards_created": len(control.run_exclusive(lambda: dst_kb.list_method_cards(target_doc_id))),
            "migrated_ai_cards": migrated_ai_cards,
            **({"already_ingested": True} if held else {}),
            **embed_info,
        }

    if method == "radar_scan":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
        res = target_kb.radar_scan(
            params["source"],
            batch_id=params.get("batch_id", "default"),
            allowed_external_roots=params.get("allowed_external_roots"),
            control=control,
        )
        return {**res, "failed": res["failed"][:MAX_LISTED_FILES], "kb_scope": scope_label}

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
        found = _search(entries_out, params, lambda entry: [entry["title"], entry["relative_source_path"]])
        return {"entries": _page(found, params), "total": len(found)}

    if method == "cards":
        doc_id = params.get("document_id")
        targets = _resolve_read_kbs(params)
        cards_out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        unread: list[MathSkillError] = []
        for scope_label, _, kb in targets:
            try:
                for c in kb.list_method_cards(doc_id):
                    cid = c["card_id"]
                    if cid not in seen_ids:
                        seen_ids.add(cid)
                        cards_out.append({**c, "kb_scope": scope_label})
            except MathSkillError as exc:
                unread.append(exc)
        if len(unread) == len(targets):  # "no cards" would not be true
            raise unread[0]
        found = _search(
            cards_out,
            params,
            lambda card: [card["section_title"], card["document_id"], card_structural_text(card)],
        )
        return {"cards": _page(found, params), "total": len(found)}

    if method == "card_extract":
        if params.get("scope"):
            scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
            cards = target_kb.extract_method_cards(params.get("document_id"), control=control)
            return {
                "cards_created": len(cards),
                "cards": [{**c, "kb_scope": scope_label} for c in cards[:MAX_LISTED_CARDS]],
                "kb_scope": scope_label,
            }
        # Extract across all active targets when scope is not pinned
        targets = _resolve_read_kbs(params)
        all_cards: list[dict[str, Any]] = []
        for scope_label, _, kb in targets:
            if not control.run_exclusive(kb.list_documents):
                continue
            try:
                created = kb.extract_method_cards(params.get("document_id"), control=control)
                all_cards.extend({**c, "kb_scope": scope_label} for c in created)
            except TaskCancelled:
                raise
            except MathSkillError:
                continue
        return {"cards_created": len(all_cards), "cards": all_cards[:MAX_LISTED_CARDS]}

    if method == "card_add":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=True)
        card_payload = params["card"]
        anchors = card_payload.get("anchor_block_ids") if isinstance(card_payload, dict) else None
        if isinstance(anchors, list) and not target_kb.has_blocks(anchors):
            # A card is saved where its pages are, whichever library was asked for.
            for label, proj, kb in _resolve_read_kbs({**params, "scope": None, "kb_scope": None}):
                if kb.has_blocks(anchors):
                    scope_label, target_proj, target_kb = label, proj, kb
                    break
        if bool(params.get("allow_distilled", True)):
            saved = target_kb.save_distilled_card(card_payload)
            _merge_index_later(target_kb)
        else:
            saved = target_kb.save_method_card(card_payload)
        _LIBRARY_TASKS.submit(
            _auto_embed_if_available, target_proj, target_kb, saved["document_id"], params, control
        )
        return {**saved, "kb_scope": scope_label}

    if method in {"delete_method_card", "delete_card"}:
        card_id = params.get("card_id")
        if not isinstance(card_id, str) or not card_id.strip():
            raise MathSkillError("card_id is required")
        raw_doc_id = params.get("document_id")
        doc_id = raw_doc_id.strip() if isinstance(raw_doc_id, str) and raw_doc_id.strip() else None
        raw_scope = params.get("scope")
        if isinstance(raw_scope, str) and raw_scope.strip().lower() in {"global", "project"}:
            target = _resolve_existing_kb_for_scope(params, raw_scope.strip().lower())
            if target is None:
                raise MathSkillError(f"Unknown method card: {card_id}")
            scope_label, _, target_kb = target
            return {**target_kb.delete_method_card(card_id, document_id=doc_id), "kb_scope": scope_label}
        for scope_label, _, kb in _resolve_read_kbs(params):
            try:
                return {**kb.delete_method_card(card_id, document_id=doc_id), "kb_scope": scope_label}
            except MathSkillError as exc:
                if "Unknown method card" in str(exc):
                    continue
                raise
        raise MathSkillError(f"Unknown method card: {card_id}")

    if method == "show":
        block_id = params["block_id"]
        hint_scope = params.get("kb_scope")
        targets = _resolve_read_kbs(params)
        if hint_scope in {"global", "project"}:
            targets = sorted(targets, key=lambda item: 0 if item[0] == hint_scope else 1)
        refusal: MathSkillError | None = None
        for scope_label, proj, kb in targets:
            try:
                found = kb.find_blocks([block_id])
            except MathSkillError as exc:
                refusal = refusal or exc  # this library could not look, which is not "not found"
                continue
            if found:
                enriched = apply_reviews(proj, found)[0]
                return {**enriched, "kb_scope": scope_label}
        raise refusal or MathSkillError(f"block not found: {block_id}")

    if method == "check":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=False)
        return {**target_kb.verify(control=control), "kb_scope": scope_label}

    if method == "rebuild":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=False)
        return {**target_kb.rebuild(control=control), "kb_scope": scope_label}

    if method == "search":
        mode = params.get("mode", "fts")
        query = params["query"]
        limit = int(params.get("limit", 8))
        doc_id = params.get("document_id")
        profile_id = params.get("profile_id")
        targets = _resolve_read_kbs(params)

        merged_hits: list[dict[str, Any]] = []
        seen_blocks: set[str] = set()
        ranks: dict[str, int] = {}
        # A search by meaning alone compares vectors and translates nothing.
        reads_words = mode != "semantic"

        def find(proj: Project, kb: KnowledgeBase) -> list[dict]:
            look: Callable[[], list[dict]]
            if mode == "lexical":
                look = functools.partial(kb.search, query, limit, doc_id)
            elif mode == "fts":
                look = functools.partial(kb.fts_search, query, limit, doc_id)
            elif not profile_id:
                raise MathSkillError(f"{mode} search requires profile_id")
            else:
                vector = _question_vectors(params, control, proj, kb, [query])[0]
                if mode == "semantic":
                    look = functools.partial(kb.vector_search, vector, profile_id, limit, doc_id)
                else:
                    weight = float(params.get("lex_weight", 0.5))
                    look = functools.partial(
                        kb.hybrid_search, query, vector, profile_id, limit, doc_id, lex_weight=weight
                    )
            return control.run_exclusive(lambda: apply_reviews(proj, look()))

        for scope_label, proj, kb in targets:
            if not _has_documents(kb):
                continue
            try:
                hits = find(proj, kb)
            except MathSkillError:
                if len(targets) > 1 and mode in {"semantic", "hybrid"}:
                    # Graceful fallback to FTS on a secondary KB that does not have this embedding profile
                    hits = control.run_exclusive(lambda: apply_reviews(proj, kb.fts_search(query, limit, doc_id)))
                    reads_words = True
                elif len(targets) > 1 and doc_id:
                    continue
                else:
                    raise
            for rank, h in enumerate(hits):
                bid = h["block_id"]
                if bid not in seen_blocks:
                    seen_blocks.add(bid)
                    ranks[bid] = rank
                    merged_hits.append({**h, "kb_scope": scope_label})

        if mode == "fts":
            merged_hits.sort(key=lambda h: float(h.get("rrf_score", h.get("bm25_score", 0.0))), reverse=True)
        elif all("distance" in h for h in merged_hits):
            merged_hits.sort(key=lambda h: h["distance"])
        else:  # the libraries may have scored differently, or not at all
            merged_hits.sort(key=lambda h: ranks[h["block_id"]])
        return {
            "mode": mode,
            "query_plan": {"raw_query": query, "translated_terms": translated_terms(query) if reads_words else []},
            "results": merged_hits[:limit],
        }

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
            has_docs = _has_documents(kb)
            has_radar = include_radar and bool(control.run_exclusive(kb.list_radar))
            if not has_docs and not has_radar:
                continue
            scopes_searched.append(scope_label)

            use_profile_id: str | None = None
            raw_vec = None
            abs_vec = None
            if profile_id:
                try:
                    raw_vec, abs_vec = _question_vectors(params, control, proj, kb, [raw_query, eff_abs])
                    use_profile_id = profile_id
                except Exception:
                    # Graceful BM25/structural fallback if this KB doesn't have vectors for profile_id
                    use_profile_id = None
                    raw_vec = None
                    abs_vec = None

            by_words = functools.partial(
                kb.route_search,
                raw_query,
                abstract_query=abstract_query,
                current_domain=context_domain,
                lambda_inspire=lambda_inspire,
                mmr_diversity=mmr_diversity,
                slots=slots,
                include_radar=include_radar,
                exclude_same_context=exclude_same_context,
            )
            by_meaning = functools.partial(
                by_words, profile_id=use_profile_id, raw_vector=raw_vec, abstract_vector=abs_vec
            )
            try:
                routed = control.run_exclusive(by_meaning if use_profile_id else by_words)
            except MathSkillError:
                if use_profile_id is None:
                    raise
                routed = control.run_exclusive(by_words)  # perhaps nothing has been embedded yet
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
            "translated_terms": translated_terms(raw_query),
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
        for scope_label, _, kb in targets:
            for profile in kb.list_profiles():
                if profile["profile_id"] not in seen_pids:
                    seen_pids.add(profile["profile_id"])
                    items.append({**profile, "kb_scope": scope_label})
        return {"profiles": items}

    if method == "profile_add":
        scope_label, _, target_kb = _resolve_write_kb(params, default_to_global=True)
        return {**target_kb.save_profile(params["profile"]), "kb_scope": scope_label}

    if method == "embed":
        scope_label, target_proj, target_kb = _resolve_write_kb(params, default_to_global=True)
        profile_id = params["profile_id"]
        target = params.get("target", "all")
        if target not in ("all", "blocks", "cards", "radar"):
            raise MathSkillError(f"Unknown embed target: {target}; choose blocks, cards, radar or all")
        stored = _embed(
            target_proj,
            target_kb,
            target_kb.get_profile(profile_id),
            targets=("blocks", "cards", "radar") if target == "all" else (target,),
            document_id=params.get("document_id") or None,
            params=params,
            control=control,
        )
        if target == "blocks" and not stored:
            raise MathSkillError("No matching blocks to embed")
        if target == "cards" and not stored:
            raise MathSkillError("No matching method cards to embed; run card-extract first")
        return {
            "profile_id": profile_id,
            "kb_scope": scope_label,
            **{f"{name}_embedded": count for name, count in stored.items()},
        }

    # --- Project-Scoped Compute / Runs / Reviews ---
    auto_init = bool(params.get("auto_init", False))
    project, _ = _get_project_kb(project_root or global_kb_root, auto_init=auto_init)

    if method in {"compute", "plot", "run_script"}:
        timeout = 60.0 if method == "run_script" else 45.0
        return _run_computation(project, method, params, timeout=timeout, should_stop=control.should_stop)
    if method == "runs_list":
        return {"runs": list_runs(project, limit=int(params.get("limit", 50)))}
    if method == "run_read":
        return read_run(project, params["run_id"])
    if method == "review_add":
        review = params["review"]
        check_review(review)
        libraries = _resolve_read_kbs(params)
        holder = next((proj for _, proj, kb in libraries if kb.find_blocks([review["block_id"]])), project)
        return add_review(holder, review)
    if method == "reviews_list":
        reviews, unreadable = [], []
        for _, proj, _ in _resolve_read_kbs(params):
            events, faults = list_reviews(proj, block_id=params.get("block_id"))
            reviews.extend(events)
            unreadable.extend(faults)
        return {
            "reviews": sorted(reviews, key=lambda r: (r["recorded_at"], r["review_id"]), reverse=True),
            "unreadable": unreadable,
        }

    raise MathSkillError(f"Unknown sidecar method: {method}")


def _handle_cancellable(request_id: Any, method: str, params: dict[str, Any], cancelled: threading.Event) -> Any:
    control = TaskControl(
        should_stop=lambda: cancelled.is_set() or _STOPPING.is_set(), run_exclusive=_on_library_thread
    )
    try:
        return handle_rpc(method, params, control)
    finally:
        _CANCELLED.pop(request_id, None)


def main() -> int:
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        # Half of an emoji, which a text cut by its length may end with, is written as JSON writes it: \ud83d.
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    output_lock = threading.Lock()

    def write(frame: dict[str, Any]) -> None:
        line = json.dumps(frame, ensure_ascii=False, allow_nan=False) + "\n"
        with output_lock:
            sys.stdout.write(line)
            sys.stdout.flush()

    def answer(request_id: Any, respond: Callable[[], Any]) -> None:
        try:
            write({"id": request_id, "ok": True, "result": respond()})
        except Exception as exc:
            write(
                {
                    "id": request_id,
                    "ok": False,
                    "error": {
                        "type": type(exc).__name__,
                        "message": str(exc),
                        "traceback": traceback.format_exc(limit=4) if not isinstance(exc, MathSkillError) else None,
                    },
                }
            )

    # Announce readiness to parent Runtime Host
    write({"event": "ready", "versions": versions()})
    # Report spawned worker PIDs on all platforms (including Windows) so Host can clean up on kernel crash.
    workers.report_worker = lambda pid, running: write({"event": "worker", "pid": pid, "running": running})

    def serve() -> None:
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
            except Exception as exc:
                answer(req_id, functools.partial(_raise, exc))
                continue
            respond = functools.partial(handle_rpc, method, params)
            if method == "shutdown":
                answer(req_id, respond)
                return
            if method in IMMEDIATE_METHODS:
                answer(req_id, respond)
            elif method in LIBRARY_TASK_METHODS:
                _LIBRARY_TASKS.submit(answer, req_id, respond)
            elif method in PARALLEL_METHODS or _asks_a_model(method, params):
                cancelled = _CANCELLED[req_id] = threading.Event()
                respond = functools.partial(_handle_cancellable, req_id, method, params, cancelled)
                _PARALLEL.submit(answer, req_id, respond)
            else:
                _LIBRARY.submit(answer, req_id, respond)

    serve()
    # Computations end their processes; a running library task ends at its next safe point and
    # needs the library thread for that.
    _STOPPING.set()
    for pool in (_PARALLEL, _COMPUTATIONS, _LIBRARY_TASKS):
        pool.shutdown(wait=False, cancel_futures=True)
    for pool in (_PARALLEL, _COMPUTATIONS, _LIBRARY_TASKS, _LIBRARY):
        pool.shutdown(cancel_futures=True)
    return 0


def _raise(exc: Exception) -> None:
    raise exc


if __name__ == "__main__":
    raise SystemExit(main())
