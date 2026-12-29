"""Focused regression tests for all TSUNAMI Sci Python kernel audit fixes (P0-1, P0-5, P1-10, P1-11, P1-13, P1-16, P1-25, P2-7, P2-8)."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import ctypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import types

import pytest

from mathskill import embeddings, knowledge, workers
from mathskill.compute import execute_task, run_task
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.plotting import render_matplotlib_figure
from mathskill.script_runner import run_scientific_script
from mathskill.sidecar import handle_rpc


# ---------------------------------------------------------------------------
# P0-1: embeddings.py scheme enforcement, no redirects, response byte cap
# ---------------------------------------------------------------------------


def _openai_profile(base_url: str, dimension: int = 3) -> dict:
    return {
        "profile_id": "test-oai",
        "provider": "openai_compatible",
        "base_url": base_url,
        "model": "text-embed-test",
        "revision": "1",
        "dimension": dimension,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
    }


def _start_test_server(handler_cls: type[BaseHTTPRequestHandler]):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_port}"


@pytest.mark.parametrize("bad_url", ["file:///etc/passwd", "ftp://127.0.0.1/v1", "data:text/plain,abc", "gopher://127.0.0.1"])
def test_p0_1_embeddings_rejects_non_http_schemes_even_when_allow_remote(tmp_path, bad_url):
    project = Project.init(tmp_path)
    with pytest.raises(MathSkillError, match="scheme"):
        embeddings.local_vectors(project, _openai_profile(bad_url), ["hello"], allow_remote=True)


def test_p0_1_embeddings_disables_http_redirects(tmp_path):
    project = Project.init(tmp_path)
    target_hits: list[str] = []

    class TargetHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            target_hits.append(self.headers.get("Authorization", ""))
            body = json.dumps({"data": [{"index": 0, "embedding": [1.0, 0.0, 0.0]}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    target_srv, target_url = _start_test_server(TargetHandler)

    class RedirectHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.send_response(307)
            self.send_header("Location", f"{target_url}/embeddings")
            self.end_headers()

        def log_message(self, *_args):
            pass

    redir_srv, redir_url = _start_test_server(RedirectHandler)
    try:
        with pytest.raises(MathSkillError, match="redirect"):
            embeddings.local_vectors(
                project,
                _openai_profile(redir_url),
                ["secret"],
                api_key="bearer-secret-token",
                allow_remote=True,
            )
        assert target_hits == [], "Bearer token must never be forwarded across HTTP redirects"
    finally:
        redir_srv.shutdown()
        redir_srv.server_close()
        target_srv.shutdown()
        target_srv.server_close()


def test_p0_1_embeddings_caps_response_size_and_succeeds_within_cap(tmp_path, monkeypatch):
    project = Project.init(tmp_path)

    class SizeHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path.endswith("/big/embeddings"):
                body = (b" " * 4096) + json.dumps({"data": [{"index": 0, "embedding": [1.0, 0.0, 0.0]}]}).encode()
            else:
                body = json.dumps({"data": [{"index": 0, "embedding": [3.0, 4.0, 0.0]}]}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    srv, base_url = _start_test_server(SizeHandler)
    try:
        monkeypatch.setattr(embeddings, "MAX_EMBED_RESPONSE_BYTES", 512)
        with pytest.raises(MathSkillError, match="maximum allowed size"):
            embeddings.local_vectors(project, _openai_profile(f"{base_url}/big"), ["hello"])

        vecs = embeddings.local_vectors(project, _openai_profile(base_url), ["hello"])
        assert len(vecs) == 1
        assert vecs[0] == pytest.approx([0.6, 0.8, 0.0], abs=1e-6)
    finally:
        srv.shutdown()
        srv.server_close()


# ---------------------------------------------------------------------------
# P0-5: limit operation & enhanced dimensional_check (SI auto-detect + expected)
# ---------------------------------------------------------------------------


def test_p0_5_limit_operation_points_directions_and_expected():
    res_zero = execute_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}},
            "expression": "sin(x)/x",
            "variable": "x",
            "point": "0",
            "expected": "1",
        }
    )
    assert res_zero["status"] == "success"
    r = res_zero["result"]
    assert r["result"] == "1"
    assert r["latex"] == "1"
    assert r["matches_expected"] is True
    assert r["consistent"] is True
    assert r["verdict"] == "matches_expected"

    res_oo = execute_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}},
            "expression": "1/(x**2 + 1)",
            "variable": "x",
            "point": "oo",
            "expected": 0,
        }
    )
    assert res_oo["result"]["result"] == "0"
    assert res_oo["result"]["matches_expected"] is True

    res_neg_oo = execute_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}},
            "expression": "exp(x)",
            "variable": "x",
            "point": "-oo",
            "expected": "0",
        }
    )
    assert res_neg_oo["result"]["result"] == "0"
    assert res_neg_oo["result"]["matches_expected"] is True

    res_dir_plus = execute_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}},
            "expression": "1/x",
            "variable": "x",
            "point": 0,
            "dir": "+",
            "expected": "oo",
        }
    )
    assert res_dir_plus["result"]["result"] == "oo"
    assert res_dir_plus["result"]["matches_expected"] is True

    res_mismatch = execute_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}, "a": {"real": True}},
            "expression": "sin(a*x)/x",
            "variable": "x",
            "point": "0",
            "expected": "2*a",
        }
    )
    assert res_mismatch["result"]["result"] == "a"
    assert res_mismatch["result"]["matches_expected"] is False
    assert res_mismatch["result"]["consistent"] is False
    assert res_mismatch["result"]["verdict"] == "mismatch"

    # Numeric tolerance fallback + subprocess run_task check
    res_tol = run_task(
        {
            "operation": "limit",
            "symbols": {"x": {"real": True}},
            "expression": "exp(-x) + 1e-9",
            "variable": "x",
            "point": "oo",
            "expected": "0",
            "tolerance": 1e-6,
        },
        timeout=20,
    )
    assert res_tol["status"] == "success"
    assert res_tol["result"]["matches_expected"] is True


def test_p0_5_dimensional_check_si_auto_detect_and_expected_dimension():
    # Auto-detects SI when M, L, T are present even without explicit unit_system
    ok_si = execute_task(
        {
            "operation": "dimensional_check",
            "dimensions": {"m": "M", "v": "L/T"},
            "expression": "m * v**2 / 2",
            "expected_dimension": "M*L^2/T^2",
        }
    )
    assert ok_si["status"] == "success"
    assert ok_si["result"]["unit_system"] == "si"
    assert ok_si["result"]["matches_expected"] is True
    assert ok_si["result"]["homogeneous"] is True
    assert ok_si["result"]["consistent"] is True
    assert ok_si["result"]["verdict"] == "dimensionally_consistent"

    # Mismatch detected cleanly
    bad_si = execute_task(
        {
            "operation": "dimensional_check",
            "unit_system": "auto",
            "symbol_dimensions": {"m": "M", "v": "L/T"},
            "expression": "m * v",
            "expected_dimension": "[M*L^2/T^2]",
        }
    )
    assert bad_si["status"] == "success"
    assert bad_si["result"]["unit_system"] == "si"
    assert bad_si["result"]["matches_expected"] is False
    assert bad_si["result"]["homogeneous"] is False
    assert bad_si["result"]["consistent"] is False
    assert bad_si["result"]["verdict"] == "dimensional_mismatch"

    # Natural units auto-detected when E is used
    ok_nat = execute_task(
        {
            "operation": "dimensional_check",
            "symbol_dimensions": {"g": "1", "s": "E^2"},
            "expression": "g**2 / s",
            "expected_dimension": "E^-2",
        }
    )
    assert ok_nat["result"]["unit_system"] == "natural"
    assert ok_nat["result"]["matches_expected"] is True
    assert ok_nat["result"]["homogeneous"] is True


# ---------------------------------------------------------------------------
# P1-10: script_runner.py __future__ imports & strict basename sanitization
# ---------------------------------------------------------------------------


def test_p1_10_script_runner_supports_future_annotations(tmp_path):
    project = Project.init(tmp_path / "future-proj")
    code = """from __future__ import annotations

from dataclasses import dataclass

@dataclass
class State:
    value: float
    next_state: State | None = None

s = State(value=42.0)
print("STATE_OK", s.value, __name__)
"""
    res = run_scientific_script(project, code=code, title="Future import test", timeout=30)
    assert res["status"] == "success", res["stderr"]
    assert "STATE_OK 42.0 __main__" in res["stdout"]


@pytest.mark.parametrize(
    "bad_name",
    ["../escape", "..\\escape", "sub/fig", "sub\\fig", "a..b", "..", ".", "con", "a" * 81, "bad name"],
)
def test_p1_10_script_runner_rejects_path_traversal_in_helpers(tmp_path, bad_name):
    project = Project.init(tmp_path / "san-proj")
    code = f"""
import matplotlib.pyplot as plt

fig, ax = plt.subplots()
ax.plot([0, 1], [0, 1])

fig_err = None
try:
    save_figure(fig, name={bad_name!r})
except ValueError as exc:
    fig_err = str(exc)

spec_err = None
try:
    emit_plot_spec({{"title": "x", "series": [{{"name": "s", "data": [[0, 1]]}}]}}, name={bad_name!r})
except ValueError as exc:
    spec_err = str(exc)

assert fig_err is not None, "save_figure must reject invalid basename"
assert spec_err is not None, "emit_plot_spec must reject invalid basename"
print("REJECTED_BOTH")
"""
    res = run_scientific_script(project, code=code, timeout=30)
    assert res["status"] == "success", res["stderr"]
    assert "REJECTED_BOTH" in res["stdout"]
    assert not (project.root / "runs/artifacts/escape.png").exists()


# ---------------------------------------------------------------------------
# P1-11: sidecar.py worker PID reporting on all platforms & Windows Job Objects
# ---------------------------------------------------------------------------


def test_p1_11_sidecar_reports_worker_pids_on_all_platforms(tmp_path):
    proj_dir = tmp_path / "worker-evt-proj"
    proc = subprocess.Popen(
        [sys.executable, "-m", "mathskill.sidecar"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    events: list[dict] = []
    try:
        ready = json.loads(proc.stdout.readline())
        assert ready["event"] == "ready"

        def rpc(req_id: str, method: str, params: dict | None = None):
            proc.stdin.write(json.dumps({"id": req_id, "method": method, "params": params or {}}) + "\n")
            proc.stdin.flush()
            while True:
                frame = json.loads(proc.stdout.readline())
                if "event" in frame:
                    events.append(frame)
                    continue
                return frame

        assert rpc("1", "init", {"project_root": str(proj_dir)})["ok"] is True
        res = rpc(
            "2",
            "run_script",
            {"project_root": str(proj_dir), "code": "import os; print(os.getpid(), os.getppid())"},
        )
        assert res["ok"] is True
        # On Windows venvs, .venv\Scripts\python.exe is a launcher stub whose PID is the child's ppid.
        script_pids = {int(tok) for tok in res["result"]["stdout"].strip().split()}
        started_pids = {e["pid"] for e in events if e.get("event") == "worker" and e.get("running") is True}
        stopped_pids = {e["pid"] for e in events if e.get("event") == "worker" and e.get("running") is False}
        assert started_pids & script_pids, f"Expected worker start event for one of {script_pids}, got {events}"
        assert stopped_pids & script_pids, f"Expected worker stop event for one of {script_pids}, got {events}"
        assert rpc("3", "shutdown")["ok"] is True
        proc.wait(timeout=10)
    finally:
        if proc.poll() is None:
            proc.kill()


@pytest.mark.skipif(os.name != "nt", reason="Windows Job Object test")
def test_p1_11_windows_job_object_kills_orphaned_grandchild(tmp_path, monkeypatch):
    monkeypatch.setattr(workers, "LEFT_IDLE_SECONDS", 0.5)
    marker = tmp_path / "grandchild.pid"
    code = (
        "import pathlib, subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"pathlib.Path({str(marker)!r}).write_text(str(child.pid))\n"
        "print('parent_exiting', flush=True)\n"
    )
    finished = workers.run_process([sys.executable, "-c", code], timeout=15)
    assert finished.returncode == 0
    assert finished.left == "stopped"
    gpid = int(marker.read_text().strip())

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel32.OpenProcess(0x1000, False, gpid)  # PROCESS_QUERY_LIMITED_INFORMATION
    still_alive = False
    if handle:
        exit_code = ctypes.c_ulong(0)
        if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
            still_alive = exit_code.value == 259  # STILL_ACTIVE
        kernel32.CloseHandle(handle)
    assert still_alive is False, f"Grandchild PID {gpid} leaked after parent exited"


def test_p1_11_kill_helpers_suppress_oserror_on_dead_process():
    # Calling _kill_group on a nonexistent PID must not raise OSError
    workers._kill_group(999_999_999)


# ---------------------------------------------------------------------------
# P1-13: Thread-safe _MODEL_CACHE and KnowledgeBase diagnostic state locks
# ---------------------------------------------------------------------------


def test_p1_13_model_cache_lock_prevents_concurrent_duplicate_loads(tmp_path, monkeypatch):
    project = Project.init(tmp_path / "emb-lock")
    model_dir = project.root / "models" / "fake"
    model_dir.mkdir(parents=True)

    load_count = 0
    load_lock = threading.Lock()
    barrier = threading.Barrier(4, timeout=10)

    class FakeModel:
        def __init__(self, *_args, **_kwargs):
            nonlocal load_count
            time.sleep(0.05)
            with load_lock:
                load_count += 1

        def encode(self, texts, **_kwargs):
            class _Arr:
                def __init__(self, vals):
                    self._vals = vals

                def tolist(self):
                    return self._vals

            return _Arr([[1.0, 0.0] for _ in texts])

    fake_mod = types.ModuleType("sentence_transformers")
    fake_mod.SentenceTransformer = FakeModel
    monkeypatch.setitem(sys.modules, "sentence_transformers", fake_mod)
    embeddings.clear_embedding_cache()

    profile = {
        "profile_id": "st-fake",
        "provider": "local_sentence_transformers",
        "model_path": "models/fake",
        "model": "fake",
        "revision": "1",
        "dimension": 2,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
        "device": "cpu",
    }

    def worker_fn(_idx: int):
        barrier.wait()
        return embeddings.local_vectors(project, profile, ["alpha"])

    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(worker_fn, range(4)))
        assert len(results) == 4
        assert load_count == 1, f"Expected single guarded model load, got {load_count}"
    finally:
        embeddings.clear_embedding_cache()


def test_p1_13_knowledge_base_state_lock_under_concurrent_access(tmp_path):
    project = Project.init(tmp_path / "kb-lock")
    kb = KnowledgeBase(project)
    paper = project.root / "p.md"
    paper.write_text("# Concurrency\n\nHankel transform lock test.\n", encoding="utf-8")
    kb.ingest(paper, "doc-1")

    def exercise(idx: int):
        for _ in range(15):
            if idx % 3 == 0:
                kb._faults()
                kb._note_faults(kb._faults())
            elif idx % 3 == 1:
                kb.stats()
            else:
                kb.fts_search("Hankel")

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(exercise, range(6)))


# ---------------------------------------------------------------------------
# P1-16: allowed_external_roots enforcement in ingest & batch_ingest
# ---------------------------------------------------------------------------


def test_p1_16_ingest_and_batch_ingest_enforce_allowed_external_roots(tmp_path):
    global_kb = tmp_path / "global-kb"
    global_kb.mkdir()
    allowed_dir = tmp_path / "authorized"
    allowed_dir.mkdir()
    forbidden_dir = tmp_path / "unauthorized"
    forbidden_dir.mkdir()

    ok_file = allowed_dir / "allowed.md"
    ok_file.write_text("# Allowed Paper\n\nSpectral methods for PDEs.\n", encoding="utf-8")
    bad_file = forbidden_dir / "secret.md"
    bad_file.write_text("# Secret Notes\n\nShould not be ingested.\n", encoding="utf-8")

    # Sidecar ingest rejects unauthorized path when allowed_external_roots is provided
    with pytest.raises(MathSkillError, match="allowed_external_roots"):
        handle_rpc(
            "ingest",
            {
                "global_kb_root": str(global_kb),
                "scope": "global",
                "source": str(bad_file),
                "allow_external_source": True,
                "allowed_external_roots": [str(allowed_dir)],
            },
        )

    # Empty allowed_external_roots rejects all external sources
    with pytest.raises(MathSkillError, match="allowed_external_roots"):
        handle_rpc(
            "ingest",
            {
                "global_kb_root": str(global_kb),
                "scope": "global",
                "source": str(ok_file),
                "allow_external_source": True,
                "allowed_external_roots": [],
            },
        )

    # Authorized path succeeds
    ingested = handle_rpc(
        "ingest",
        {
            "global_kb_root": str(global_kb),
            "scope": "global",
            "source": str(ok_file),
            "allow_external_source": True,
            "allowed_external_roots": [str(allowed_dir)],
        },
    )
    assert ingested["document_id"]

    # batch_ingest also enforces allowed_external_roots
    with pytest.raises(MathSkillError, match="allowed_external_roots"):
        handle_rpc(
            "batch_ingest",
            {
                "global_kb_root": str(global_kb),
                "scope": "global",
                "sources": [str(forbidden_dir)],
                "allow_external_source": True,
                "allowed_external_roots": [str(allowed_dir)],
            },
        )


# ---------------------------------------------------------------------------
# P1-25: delete_document and delete_method_card / delete_card
# ---------------------------------------------------------------------------


def test_p1_25_delete_method_card_and_delete_document_keep_kb_verified(tmp_path):
    global_kb = tmp_path / "global-kb"
    global_kb.mkdir()
    src_dir = tmp_path / "papers"
    src_dir.mkdir()
    p1 = src_dir / "paper1.md"
    p2 = src_dir / "paper2.md"
    p1.write_text("# Paper One\n\n## Graf Addition\nGraf addition theorem for Bessel beams.\n", encoding="utf-8")
    p2.write_text("# Paper Two\n\n## Saddle Point\nSteepest descent saddle point asymptotics.\n", encoding="utf-8")

    params = {"global_kb_root": str(global_kb), "scope": "global"}
    d1 = handle_rpc("ingest", {**params, "source": str(p1), "document_id": "doc-one"})
    d2 = handle_rpc("ingest", {**params, "source": str(p2), "document_id": "doc-two"})
    assert d1["document_id"] == "doc-one"
    assert d2["document_id"] == "doc-two"

    kb = KnowledgeBase(Project(global_kb))
    b1 = kb.list_blocks("doc-one")[0]["block_id"]
    b2 = kb.list_blocks("doc-two")[0]["block_id"]

    # Add a custom card + embedding profile + block & card vectors
    c1 = handle_rpc(
        "card_add",
        {
            **params,
            "allow_distilled": False,
            "card": {
                "card_id": "mc_custom_one",
                "document_id": "doc-one",
                "section_title": "Custom Graf",
                "mathematical_form": "J_n(k|r-r0|)",
                "core_obstacle": "off-axis argument",
                "transformation_effect": "decouples radial and angular variables",
                "context_domains": ["structured_optics"],
                "math_branches": ["33_special_functions"],
                "techniques": ["graf_addition"],
                "anchor_block_ids": [b1],
            },
        },
    )
    assert c1["card_id"] == "mc_custom_one"

    profile = {
        "profile_id": "p-del",
        "provider": "manual",
        "model": "unit",
        "revision": "1",
        "dimension": 2,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
    }
    kb.add_vectors(profile, [{"block_id": b1, "vector": [1.0, 0.0]}, {"block_id": b2, "vector": [0.0, 1.0]}])
    kb.add_card_vectors(profile, [{"card_id": "mc_custom_one", "vector": [1.0, 0.0]}])

    # Delete a single MethodCard via sidecar RPC
    del_card = handle_rpc("delete_method_card", {**params, "card_id": "mc_custom_one"})
    assert del_card == {
        "ok": True,
        "deleted": True,
        "card_id": "mc_custom_one",
        "document_id": "doc-one",
        "kb_scope": "global",
    }
    assert "mc_custom_one" not in {c["card_id"] for c in kb.list_method_cards()}
    assert "mc_custom_one" not in kb.stored_vector_ids("p-del", "cards")
    assert kb.verify() == {"ok": True, "issues": []}

    # Unknown card raises MathSkillError
    with pytest.raises(MathSkillError, match="Unknown method card"):
        handle_rpc("delete_card", {**params, "card_id": "mc_does_not_exist"})

    # Delete first document via sidecar RPC
    del_doc = handle_rpc("delete_document", {**params, "document_id": "doc-one"})
    assert del_doc["ok"] is True
    assert del_doc["deleted"] is True
    assert del_doc["document_id"] == "doc-one"
    assert del_doc["kb_scope"] == "global"
    assert del_doc["removed_blocks"] >= 1
    assert [d["document_id"] for d in kb.list_documents()] == ["doc-two"]
    assert kb.find_blocks([b1]) == []
    assert kb.fts_search("Graf") == []
    assert b1 not in kb.stored_vector_ids("p-del", "blocks")
    assert kb.verify() == {"ok": True, "issues": []}

    # Delete the final remaining document (empties LanceDB tables cleanly)
    del_last = handle_rpc("delete_document", {**params, "document_id": "doc-two"})
    assert del_last["deleted"] is True
    assert kb.list_documents() == []
    assert kb.verify() == {"ok": True, "issues": []}

    with pytest.raises(MathSkillError, match="Unknown document_id"):
        handle_rpc("delete_document", {**params, "document_id": "doc-one"})


# ---------------------------------------------------------------------------
# P2-7: 2D heatmap full float precision & _render_figure leak prevention
# ---------------------------------------------------------------------------


def test_p2_7_heatmap_preserves_microscopic_float_precision():
    res = execute_task(
        {
            "operation": "param_sweep",
            "symbols": {"x": {"real": True}, "y": {"real": True}},
            "variable": "x",
            "y_variable": "y",
            "range": [1e-9, 5e-9],
            "y_range": [2e-10, 8e-10],
            "nx": 5,
            "ny": 4,
            "expression": "x * y",
            "render_image": True,
        }
    )
    assert res["status"] == "success"
    data = res["result"]["plot_spec"]["series"][0]["data"]
    xs = sorted({pt[0] for pt in data})
    ys = sorted({pt[1] for pt in data})
    assert len(xs) == 5, f"Microscopic x coordinates collapsed: {xs}"
    assert len(ys) == 4, f"Microscopic y coordinates collapsed: {ys}"
    assert xs[0] == pytest.approx(1e-9, rel=1e-12)
    assert xs[-1] == pytest.approx(5e-9, rel=1e-12)
    assert ys[0] == pytest.approx(2e-10, rel=1e-12)
    assert res["result"]["preview_png_base64"]


def test_p2_7_render_figure_closes_figure_on_error(monkeypatch):
    import matplotlib.pyplot as plt
    from matplotlib.figure import Figure

    plt.close("all")
    before = set(plt.get_fignums())

    def boom(*_args, **_kwargs):
        raise RuntimeError("injected savefig failure")

    monkeypatch.setattr(Figure, "savefig", boom)
    spec = {"title": "Leak test", "series": [{"name": "s", "data": [[0, 1], [1, 2]]}]}
    with pytest.raises(RuntimeError, match="injected savefig failure"):
        render_matplotlib_figure(spec)
    assert set(plt.get_fignums()) == before


# ---------------------------------------------------------------------------
# P2-8: Avoid O(entire KB) full JSONL re-parsing on search/find_blocks/route
# ---------------------------------------------------------------------------


def test_p2_8_reads_only_referenced_documents_instead_of_entire_kb(tmp_path, monkeypatch):
    proj = Project.init(tmp_path / "perf-kb")
    kb = KnowledgeBase(proj)
    src_dir = tmp_path / "docs"
    src_dir.mkdir()
    for i in range(15):
        f = src_dir / f"paper_{i:02d}.md"
        f.write_text(
            f"# Paper {i:02d}\n\n"
            f"## Section {i:02d}\n"
            f"Unique marker token_doc_{i:02d} discusses Bessel asymptotics and spectral methods.\n",
            encoding="utf-8",
        )
    kb.batch_ingest([str(src_dir)], auto_extract_cards=True)

    target_block = kb.list_blocks("paper_07")[0]["block_id"]
    profile = {
        "profile_id": "p-perf",
        "provider": "manual",
        "model": "unit",
        "revision": "1",
        "dimension": 2,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
    }
    all_blocks = kb.list_blocks()
    kb.add_vectors(
        profile,
        [
            {"block_id": b["block_id"], "vector": [1.0, 0.0] if b["document_id"] == "paper_07" else [0.0, 1.0]}
            for b in all_blocks
        ],
    )

    read_calls: list[str] = []
    orig_read_blocks = KnowledgeBase._read_blocks

    def tracked_read_blocks(self, document_id: str):
        read_calls.append(document_id)
        return orig_read_blocks(self, document_id)

    monkeypatch.setattr(KnowledgeBase, "_read_blocks", tracked_read_blocks)

    # 1. has_blocks reads 0 JSONL files
    read_calls.clear()
    assert kb.has_blocks([target_block]) is True
    assert read_calls == []

    # 2. find_blocks reads ONLY 1 JSONL file (not all 15)
    read_calls.clear()
    found = kb.find_blocks([target_block])
    assert len(found) == 1 and found[0]["document_id"] == "paper_07"
    assert read_calls == ["paper_07"]

    # 3. fts_search reads ONLY matched document JSONL
    read_calls.clear()
    fts = kb.fts_search("token_doc_07", limit=3)
    assert len(fts) == 1 and fts[0]["document_id"] == "paper_07"
    assert len(read_calls) <= 2

    # 4. vector_search reads ONLY top-k referenced document JSONLs
    read_calls.clear()
    vec = kb.vector_search([1.0, 0.0], "p-perf", limit=1)
    assert len(vec) == 1 and vec[0]["document_id"] == "paper_07"
    assert read_calls == ["paper_07"]

    # 5. route_search does NOT parse all 15 JSONLs
    read_calls.clear()
    routed = kb.route_search("token_doc_07", slots=(2, 2, 2))
    assert any(h["document_id"] == "paper_07" for h in routed["channels"]["channel_a_relevance"])
    assert len(set(read_calls)) < 5

    # 6. Cache invalidates cleanly on delete
    kb.delete_document("paper_07")
    read_calls.clear()
    assert kb.has_blocks([target_block]) is False
    assert kb.find_blocks([target_block]) == []
    assert read_calls == []
