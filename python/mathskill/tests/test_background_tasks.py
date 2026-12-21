"""Long library tasks must leave the kernel usable, report progress, and stop when asked."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import contextlib
import json
import os
import shutil
from pathlib import Path
import re
import signal
import subprocess
import sys
import threading
import time
import tracemalloc

import pytest

from mathskill import sidecar as sidecar_module
from mathskill import knowledge, workers
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.plotting import render_matplotlib_figure
from mathskill.runs import compute_record, versions
from mathskill.script_runner import run_scientific_script
from mathskill.workers import TaskCancelled, TaskControl


class Sidecar:
    """Talk to a real kernel process the way the Host does: many requests, answers in any order."""

    def __init__(self, root: Path):
        self.root = root
        self.process = subprocess.Popen(
            [sys.executable, "-m", "mathskill.sidecar"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
        )
        self.responses: dict[str, dict] = {}
        self.order: list[str] = []
        self.events: list[dict] = []
        self.next_id = 0
        assert json.loads(self.process.stdout.readline())["event"] == "ready"

    def send(self, method: str, **params) -> str:
        self.next_id += 1
        request_id = str(self.next_id)
        request = {"id": request_id, "method": method, "params": {"global_kb_root": str(self.root), **params}}
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        return request_id

    def receive(self, request_id: str):
        while request_id not in self.responses:
            response = json.loads(self.process.stdout.readline())
            if "event" in response:
                self.events.append(response)
                continue
            self.responses[response["id"]] = response
            self.order.append(response["id"])
        response = self.responses[request_id]
        assert response["ok"], response
        return response["result"]

    def call(self, method: str, **params):
        return self.receive(self.send(method, **params))

    def wait_for_job(self, job_id: str, on_update=lambda job: None) -> dict:
        while True:
            job = self.call("job_status", job_id=job_id)
            on_update(job)
            if job["status"] not in {"queued", "running"}:
                return job
            time.sleep(0.05)


def _kill_process_tree(process: subprocess.Popen) -> None:
    """Kill a sidecar and its worker tree cleanly on Windows (including venv stubs) and POSIX."""
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/pid", str(process.pid), "/t", "/f"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            check=False,
        )
    with contextlib.suppress(OSError):
        process.kill()
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        pass


@pytest.fixture
def sidecar(tmp_path):
    (tmp_path / "kb").mkdir()
    kernel = Sidecar(tmp_path / "kb")
    yield kernel
    _kill_process_tree(kernel.process)


def write_papers(folder: Path, count: int, lines: int = 400) -> Path:
    folder.mkdir()
    for number in range(count):
        body = "\n\n".join(f"Hankel transforms decouple radial integral {number}-{n}." for n in range(lines))
        (folder / f"paper{number:03}.md").write_text(f"# Paper {number}\n\n{body}\n", encoding="utf-8")
    return folder


def request(method: str, root: Path, **params):
    """Send one request to the kernel in this process; it answers on the thread the real one uses."""
    params = {"global_kb_root": str(root), **params}
    if method in sidecar_module.PARALLEL_METHODS | sidecar_module.IMMEDIATE_METHODS:
        return sidecar_module.handle_rpc(method, params)
    return sidecar_module._LIBRARY.submit(sidecar_module.handle_rpc, method, params).result(timeout=60)


def wait_until(condition, seconds: float = 60.0) -> None:
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "waited too long"
        time.sleep(0.02)


def finished(job) -> dict:
    wait_until(lambda: job()["status"] not in {"queued", "running"})
    return job()


WAITING_WORKER = """
import io, json, os, sys, time
raw = sys.stdin.read()
while json.loads(raw)["document_id"] == "paper003" and not os.path.exists({release!r}):
    time.sleep(0.02)
sys.stdin = io.StringIO(raw)
from mathskill.preparation import main
raise SystemExit(main())
"""


@pytest.fixture
def unfinished_import(tmp_path, monkeypatch):
    """Import four papers of which one is not extracted before finish() is called."""
    release = tmp_path / "release"
    worker = [sys.executable, "-c", WAITING_WORKER.format(release=str(release))]
    monkeypatch.setattr(workers, "WORKER_COMMAND", worker)
    monkeypatch.setattr(knowledge, "COMMIT_DOCUMENTS", 3)
    root = tmp_path / "kb"
    root.mkdir()
    papers = write_papers(tmp_path / "papers", 4, lines=3)
    job_id = request("job_submit", root, kind="batch_ingest", sources=[str(papers)])["job_id"]

    def job() -> dict:
        return request("job_status", root, job_id=job_id)

    wait_until(lambda: job()["progress"].get("done") == 3)
    yield job, root, release.touch
    release.touch()
    finished(job)


def test_library_answers_while_papers_are_being_imported(tmp_path, unfinished_import):
    job, root, finish = unfinished_import
    assert len(request("documents", root)["documents"]) == 3
    assert request("search", root, query="Hankel")["results"]
    assert job()["status"] == "running"

    finish()

    assert finished(job)["result"]["ingested_count"] == 4
    assert job()["progress"]["done"] == job()["progress"]["total"] == 4
    assert len(request("documents", root)["documents"]) == 4


def test_running_script_does_not_hold_up_the_library(sidecar, tmp_path):
    sidecar.call("init", project_root=str(tmp_path / "project"))
    script = sidecar.send(
        "run_script", project_root=str(tmp_path / "project"), code="import time; time.sleep(4)", timeout=30
    )
    documents = sidecar.send("documents")

    sidecar.receive(script)
    sidecar.receive(documents)

    assert sidecar.order.index(documents) < sidecar.order.index(script)


def test_cancelled_import_job_keeps_finished_papers(unfinished_import):
    job, root, _finish = unfinished_import

    cancelled = request("job_cancel", root, job_id=job()["job_id"])

    assert cancelled["cancel_requested"] is True
    stopped = finished(job)
    assert stopped["status"] == "cancelled"
    assert stopped["result"]["ingested_count"] == 3
    assert len(request("documents", root)["documents"]) == 3


def test_import_jobs_run_one_after_another(sidecar, tmp_path):
    first = sidecar.call("job_submit", kind="batch_ingest", sources=[str(write_papers(tmp_path / "a", 20))])
    second = sidecar.call("job_submit", kind="batch_ingest", sources=[str(tmp_path / "a")])

    assert sidecar.wait_for_job(first["job_id"])["result"]["ingested_count"] == 20
    assert sidecar.wait_for_job(second["job_id"])["result"]["skipped_count"] == 20
    listed = sidecar.call("job_status", group="library")["jobs"]
    assert [job["job_id"] for job in listed] == [second["job_id"], first["job_id"]]
    assert not any("result" in job for job in listed)
    assert sidecar.call("job_status")["jobs"] == []


def test_single_paper_does_not_wait_for_a_folder_import(tmp_path, unfinished_import):
    job, root, finish = unfinished_import
    (tmp_path / "urgent.md").write_text("# Urgent\n\nBessel kernel.", encoding="utf-8")

    imported = request("ingest", root, source=str(tmp_path / "urgent.md"), document_id="urgent")

    assert imported["document_id"] == "urgent"
    assert job()["status"] == "running"
    finish()
    assert finished(job)["result"]["ingested_count"] == 4
    assert len(request("documents", root)["documents"]) == 5


@pytest.mark.parametrize("stop", ["host_disconnects", "kernel_is_killed"])
def test_import_interrupted_from_outside_leaves_a_usable_library(sidecar, tmp_path, stop):
    papers = write_papers(tmp_path / "papers", 80)
    job = sidecar.call("job_submit", kind="batch_ingest", sources=[str(papers)])
    while not sidecar.call("job_status", job_id=job["job_id"])["progress"].get("done"):
        time.sleep(0.02)

    if stop == "host_disconnects":
        sidecar.process.stdin.close()
        assert sidecar.process.wait(timeout=20) == 0
    else:
        _kill_process_tree(sidecar.process)

    store = KnowledgeBase(Project(sidecar.root))
    assert store.batch_ingest([str(papers)])["failed"] == []
    assert len(store.list_documents()) == 80
    assert store.verify() == {"ok": True, "issues": []}


def library_with_papers(tmp_path: Path, count: int) -> KnowledgeBase:
    root = tmp_path / "library"
    Project.init(root)
    store = KnowledgeBase(Project(root))
    store.batch_ingest([str(write_papers(tmp_path / "papers", count, lines=3))])
    return store


@pytest.mark.parametrize("task", ["verify", "rebuild", "extract_method_cards"])
def test_maintenance_reports_progress_for_every_paper(tmp_path, task):
    store = library_with_papers(tmp_path, 12)
    updates: list[dict] = []

    getattr(store, task)(control=TaskControl(on_progress=lambda update: updates.append(dict(update))))

    counted = [update for update in updates if "done" in update]
    assert [update["done"] for update in counted] == sorted(update["done"] for update in counted)
    assert (counted[-1]["done"], counted[-1]["total"]) == (12, 12)


PROFILE = {
    "profile_id": "local-2d",
    "provider": "local_onnx",
    "model": "test",
    "revision": "1",
    "dimension": 2,
    "dtype": "float32",
    "metric": "cosine",
    "normalization": "l2",
    "document_prefix": "",
    "query_prefix": "",
    "preprocessing_version": "1",
}


def test_computing_vectors_leaves_the_library_usable(tmp_path, monkeypatch):
    store = library_with_papers(tmp_path, 3)
    store.save_profile(PROFILE)

    def vectors(_project, _profile, texts, **_options):
        sidecar_module._LIBRARY.submit(store.list_documents).result(timeout=60)
        return [[1.0, 0.0]] * len(texts)

    monkeypatch.setattr(sidecar_module, "local_vectors", vectors)
    library = {"global_kb_root": str(store.root)}

    job = sidecar_module.handle_rpc("job_submit", {**library, "kind": "embed", "profile_id": "local-2d"})
    while job["status"] in {"queued", "running"}:
        time.sleep(0.02)
        job = sidecar_module.handle_rpc("job_status", {**library, "job_id": job["job_id"]})

    assert job["status"] == "succeeded", job
    assert job["result"]["blocks_embedded"] == len(store.list_blocks())
    assert job["result"]["cards_embedded"] == len(store.list_method_cards())
    assert job["progress"]["phase"] == "embedding"
    assert job["progress"]["done"] == job["progress"]["total"] > 0


def test_figures_are_drawn_one_at_a_time(monkeypatch):
    """Matplotlib is not thread-safe, and computations run on several threads."""
    import matplotlib.pyplot as plt

    subplots, close = plt.subplots, plt.close
    drawing = 0
    most_at_once = 0

    def start(*args, **options):
        nonlocal drawing, most_at_once
        drawing += 1
        most_at_once = max(most_at_once, drawing)
        time.sleep(0.05)
        return subplots(*args, **options)

    def end(figure):
        nonlocal drawing
        drawing -= 1
        close(figure)

    monkeypatch.setattr(plt, "subplots", start)
    monkeypatch.setattr(plt, "close", end)
    spec = {"title": "J0", "series": [{"name": "J0", "data": [[0, 1], [1, 0.77]]}]}

    with ThreadPoolExecutor(4) as threads:
        images = list(threads.map(render_matplotlib_figure, [spec] * 4))

    assert all(png for png, _svg in images)
    assert most_at_once == 1


@pytest.mark.parametrize("task", ["verify", "rebuild", "extract_method_cards"])
def test_maintenance_can_be_cancelled_without_changing_the_library(tmp_path, task):
    store = library_with_papers(tmp_path, 12)

    with pytest.raises(TaskCancelled):
        getattr(store, task)(control=TaskControl(should_stop=lambda: True))

    assert store.verify() == {"ok": True, "issues": []}


def test_radar_scan_skips_unreadable_files_and_names_them(tmp_path):
    store = library_with_papers(tmp_path, 1)
    leads = store.project.root / "leads"
    leads.mkdir()
    (leads / "good.md").write_text("# Good lead\nHankel transform.", encoding="utf-8")
    (leads / "broken.pdf").write_bytes(b"%PDF-1.4 this is not a PDF")

    result = store.radar_scan(leads)

    assert result["scanned_files"] == 1
    assert [Path(item["source"]).name for item in result["failed"]] == ["broken.pdf"]
    assert [entry["title"] for entry in store.list_radar()] == ["good"]


@pytest.mark.skipif(os.name == "nt", reason="creating links needs special rights on Windows")
def test_radar_scan_leaves_links_out_and_counts_them(tmp_path):
    store = library_with_papers(tmp_path, 1)
    leads = store.project.root / "leads"
    (leads / "nested").mkdir(parents=True)
    (leads / "good.md").write_text("# Good lead\nHankel transform.", encoding="utf-8")
    (leads / "nested" / "deep.md").write_text("# Deep lead\nBessel beams.", encoding="utf-8")
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (elsewhere / "far.md").write_text("# Far lead\nNot in the folder.", encoding="utf-8")
    (leads / "alias.md").symlink_to(elsewhere / "far.md")
    (leads / "shelf").symlink_to(elsewhere, target_is_directory=True)

    result = store.radar_scan(leads)

    assert (result["scanned_files"], result["failed"]) == (2, [])
    assert (result["left_out_count"], result["left_out"]) == (2, [{"kind": "symlink", "count": 2}])
    assert sorted(entry["title"] for entry in store.list_radar()) == ["deep", "good"]

    only_links = store.project.root / "links"
    only_links.mkdir()
    (only_links / "alias.md").symlink_to(elsewhere / "far.md")
    with pytest.raises(MathSkillError, match="^No supported documents found for radar scan: 1 link was left out$"):
        store.radar_scan(only_links)


class Killed(BaseException):
    """Not an Exception, so no clean-up handler runs: as if the process had died."""


def die(*_args):
    raise Killed


def test_index_write_cut_short_is_repaired_by_the_next_use(tmp_path, monkeypatch):
    store = library_with_papers(tmp_path, 3)
    hit = store.fts_search("Hankel")[0]
    card = {
        "card_id": "mc_cut_short",
        "document_id": hit["document_id"],
        "section_title": "Interrupted",
        "mathematical_form": "integral",
        "core_obstacle": "coupling",
        "transformation_effect": "decouples",
        "context_domains": ["optics"],
        "math_branches": ["analysis"],
        "techniques": ["hankel"],
        "anchor_block_ids": [hit["block_id"]],
    }

    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_write_projection", die)
        with pytest.raises(Killed):
            store.save_method_card(card)

    # Computations read their sources while holding the library lock, which the repair needs too.
    task = {"schema_version": 1, "operation": "simplify", "expression": "x", "symbols": {"x": {"real": True}}}
    run = compute_record(Project(store.root), {**task, "source_blocks": [hit["block_id"]]})
    assert run["status"] == "success", run
    reopened = KnowledgeBase(Project(store.root))
    assert "mc_cut_short" in {c["card_id"] for c in reopened.list_method_cards()}
    assert reopened.verify() == {"ok": True, "issues": []}


@pytest.mark.parametrize("kind", ["blocks", "cards", "radar"])
def test_vector_write_cut_short_is_repaired_by_the_next_use(tmp_path, monkeypatch, kind):
    store = library_with_papers(tmp_path, 2)
    leads = write_papers(store.root / "leads", 2, lines=1)
    store.radar_scan(leads)
    add, records = {
        "blocks": (store.add_vectors, [{"block_id": b["block_id"]} for b in store.list_blocks()]),
        "cards": (store.add_card_vectors, [{"card_id": c["card_id"]} for c in store.list_method_cards()]),
        "radar": (store.add_radar_vectors, [{"radar_id": r["radar_id"]} for r in store.list_radar()]),
    }[kind]
    for record in records:
        record["vector"] = [1.0, 0.0]
    add(PROFILE, records[:1])

    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_write_vectors_parquet_atomic", die)
        with pytest.raises(Killed):
            add(PROFILE, records[1:])

    reopened = KnowledgeBase(Project(store.root))
    assert reopened.fts_search("Hankel")
    assert reopened.verify() == {"ok": True, "issues": []}


def test_damaged_library_gives_the_reason_again_without_rechecking_everything(tmp_path, monkeypatch):
    store = library_with_papers(tmp_path, 3)
    shutil.rmtree(store.project.root / "data/lancedb/blocks.lance")
    with pytest.raises(MathSkillError, match="stale block index"):
        store.fts_search("Hankel")
    checks: list[int] = []
    inspect = KnowledgeBase._inspect
    monkeypatch.setattr(KnowledgeBase, "_inspect", lambda self, *a: (checks.append(1), inspect(self, *a))[1])

    with pytest.raises(MathSkillError, match="stale block index"):
        store.fts_search("Hankel")

    assert checks == []


@pytest.mark.skipif(os.name == "nt", reason="creating links needs special rights on Windows")
def test_library_works_again_once_its_damage_is_repaired(tmp_path):
    store = library_with_papers(tmp_path, 3)
    source = store.root / "sources" / "paper001" / "paper001.md"
    original = source.read_bytes()
    # With a link among its files the library has no fingerprint to recognise a repair by.
    (store.root / "sources" / "paper000" / "linked.md").symlink_to(source)
    source.write_text("changed", encoding="utf-8")
    assert "paper001" not in {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}

    source.write_bytes(original)

    assert "paper001" in {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}


@pytest.mark.skipif(os.name == "nt", reason="POSIX signals")
def test_worker_of_a_vanished_kernel_does_not_run_forever(tmp_path):
    request = {"action": "sleep"}
    process = subprocess.Popen(
        [
            sys.executable,
            "-c",
            "import time; from mathskill import preparation, workers;"
            "workers.TIMEOUT_SECONDS = 1.0; workers.ORPHAN_GRACE_SECONDS = 0.5;"
            "preparation.ACTIONS['sleep'] = lambda request: time.sleep(60);"
            "raise SystemExit(preparation.main())",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    process.stdin.write(json.dumps(request).encode())
    process.stdin.close()

    assert process.wait(timeout=45) != -signal.SIGKILL


# --- Ending computations ------------------------------------------------------


SLOW_SCRIPT = """
import os, pathlib, time
pathlib.Path({marker!r}).write_text(str(os.getpid()))
time.sleep(60)
"""


def is_running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def started_script(tmp_path: Path, send, name: str = "pid") -> int:
    """Have a slow script started by the kernel and return its process ID."""
    marker = tmp_path / name
    send(code=SLOW_SCRIPT.format(marker=str(marker)), timeout=120)
    wait_until(lambda: marker.is_file() and marker.read_text())
    return int(marker.read_text())


@pytest.mark.skipif(os.name == "nt", reason="looks for the process the POSIX way")
def test_cancelled_script_ends_its_process_and_stays_in_the_run_list(sidecar, tmp_path):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    jobs: list[dict] = []
    pid = started_script(
        tmp_path,
        lambda **params: jobs.append(sidecar.call("job_submit", kind="run_script", project_root=project, **params)),
    )

    sidecar.call("job_cancel", job_id=jobs[0]["job_id"], project_root=project)

    wait_until(lambda: not is_running(pid), seconds=30)
    assert sidecar.call("job_status", job_id=jobs[0]["job_id"])["status"] == "cancelled"
    wait_until(lambda: sidecar.call("runs_list", project_root=project)["runs"])
    run = sidecar.call("runs_list", project_root=project)["runs"][0]
    assert run["scientific_status"] == run["status"] == "cancelled"
    assert "cancelled" in sidecar.call("run_read", project_root=project, run_id=run["run_id"])["result"]["stderr"]


@pytest.mark.skipif(os.name == "nt", reason="looks for the process the POSIX way")
def test_stopping_kernel_ends_computations_and_starts_no_queued_ones(sidecar, tmp_path):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    background = started_script(
        tmp_path, lambda **p: sidecar.call("job_submit", kind="run_script", project_root=project, **p), "background"
    )
    direct = started_script(tmp_path, lambda **p: sidecar.send("run_script", project_root=project, **p), "direct")
    for _ in range(20):
        sidecar.send("run_script", project_root=project, code="import time; time.sleep(60)")

    sidecar.process.stdin.close()

    assert sidecar.process.wait(timeout=40) == 0
    assert not is_running(background) and not is_running(direct)


def test_cancelled_calculation_ends_at_once(tmp_path):
    cancelled = threading.Event()
    threading.Timer(0.3, cancelled.set).start()
    endless = [sys.executable, "-c", "import time; time.sleep(60)"]
    started = time.monotonic()

    with pytest.raises(TaskCancelled):
        workers.run_process(endless, timeout=50, should_stop=cancelled.is_set)
    with pytest.raises(subprocess.TimeoutExpired):
        workers.run_process(endless, timeout=0.3)

    assert time.monotonic() - started < 20


SCRIPT_WITH_CHILD = """
import os, pathlib, subprocess, sys, time
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
pathlib.Path({marker!r}).write_text(f"{{os.getpid()}} {{child.pid}}")
time.sleep(60)
"""


@pytest.mark.skipif(os.name == "nt", reason="looks for the processes the POSIX way")
@pytest.mark.parametrize("ended_by", ["cancel", "timeout"])
def test_ended_request_ends_its_process_and_the_children(sidecar, tmp_path, ended_by):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    marker = tmp_path / "pids"
    request_id = sidecar.send(
        "run_script",
        project_root=project,
        code=SCRIPT_WITH_CHILD.format(marker=str(marker)),
        timeout=120 if ended_by == "cancel" else 3,
    )
    wait_until(lambda: marker.is_file() and len(marker.read_text().split()) == 2)
    pids = [int(pid) for pid in marker.read_text().split()]
    if ended_by == "cancel":
        sidecar.send("cancel", request_id=request_id)

    wait_until(lambda: not any(is_running(pid) for pid in pids), seconds=15)
    run = sidecar.receive(request_id)
    assert run["scientific_status"] == ("cancelled" if ended_by == "cancel" else "failed")
    assert run["timed_out"] == (ended_by == "timeout")
    sidecar.call("ping")


def test_cancelled_calculation_is_recorded_as_cancelled(sidecar, tmp_path):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    slow = {"operation": "integrate", "expression": "sin(x*y*z*w)**2", "symbols": {v: {} for v in "xyzw"}}
    slow["bounds"] = {v: [0, 50] for v in "xyzw"}
    request_id = sidecar.send("compute", project_root=project, task=slow, timeout=40)
    sidecar.send("cancel", request_id=request_id)

    assert sidecar.receive(request_id)["scientific_status"] == "cancelled"
    assert sidecar.call("runs_list", project_root=project)["runs"][0]["status"] == "cancelled"


@pytest.mark.parametrize(
    ("kind", "work", "reason"),
    [
        ("run_script", {"code": "print(1)\nraise RuntimeError('no convergence')"}, "RuntimeError: no convergence"),
        ("run_script", {"code": "raise SystemExit(3)"}, "exit code 3"),
        ("run_script", {"code": "import time; time.sleep(60)", "timeout": 1}, "exceeded 1.0s"),
        ("compute", {"task": {"operation": "simplify", "expression": "1 +"}}, "ValueError: invalid expression"),
        ("compute", {"task": {"operation": "simplify", "expression": "1"}, "timeout": 0.01}, "timed out"),
    ],
)
def test_background_computation_that_fails_is_a_failed_job(sidecar, tmp_path, kind, work, reason):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)

    job = sidecar.wait_for_job(sidecar.call("job_submit", kind=kind, project_root=project, **work)["job_id"])

    assert job["status"] == "failed"
    assert reason in job["error"]
    assert job["result"]["run_id"] == sidecar.call("runs_list", project_root=project)["runs"][0]["run_id"]
    [listed] = sidecar.call("job_status", project_root=project)["jobs"]
    assert (listed["status"], listed["error"]) == ("failed", job["error"])


@pytest.mark.skipif(os.name == "nt", reason="looks for the process the POSIX way")
def test_background_computations_of_one_run_can_be_cancelled_together(sidecar, tmp_path):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)

    def start(run: str) -> int:
        return started_script(
            tmp_path,
            lambda **p: sidecar.call("job_submit", kind="run_script", project_root=project, agent_run_id=run, **p),
            run,
        )

    stopped, other = start("stopped"), start("other")

    cancelled = sidecar.call("job_cancel", agent_run_id="stopped")["jobs"]

    assert [job["status"] for job in cancelled] == ["cancelled"]
    wait_until(lambda: not is_running(stopped), seconds=15)
    assert is_running(other)


@pytest.mark.skipif(sys.platform != "darwin", reason="other systems start processes without copying the kernel")
def test_kernel_is_not_copied_to_start_a_process(tmp_path, monkeypatch):
    def forked(*_):
        raise AssertionError("a fork of a kernel of gigabytes stops all its threads for a while")

    versions()  # asks the system once with a fork, which the kernel does when it starts
    monkeypatch.setattr(subprocess, "_fork_exec", forked)
    project = Project.init(tmp_path)

    assert run_scientific_script(project, code="import os; print(os.getcwd())")["stdout"].strip() == str(project.root)
    assert compute_record(project, {"operation": "simplify", "expression": "1 + 1", "symbols": {}})["status"] == "success"


@pytest.mark.skipif(os.name == "nt", reason="lists open files the POSIX way")
def test_processes_do_not_inherit_the_files_of_the_kernel(tmp_path):
    """One that kept a pipe of the kernel or of another process open would make somebody wait for it."""
    code = (
        "import os; print([n for n in range(3, 256) if os.path.exists(f'/dev/fd/{n}')])"
        if sys.platform == "darwin"
        else "import os; print([n for n in os.listdir('/proc/self/fd') if int(n) > 3])"
    )
    command = [sys.executable, "-c", code]
    store = KnowledgeBase(Project.init(tmp_path / "kb"))
    store.batch_ingest([str(write_papers(tmp_path / "papers", 2, lines=3))])
    assert store.fts_search("Hankel")

    with (tmp_path / "open").open("w"), ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: workers.run_process(command, timeout=30), range(24)))

    assert {result.stdout.strip() for result in results} == {b"[]"}


def test_large_input_reaches_a_process_that_starts_slowly():
    code = "import sys, time; time.sleep(0.5); print(len(sys.stdin.read()))"

    finished = workers.run_process([sys.executable, "-c", code], timeout=20, input=b"x" * 500_000)

    assert finished.stdout.split() == [b"500000"]


def test_grandchild_that_keeps_the_output_open_does_not_hold_up_a_timeout(tmp_path):
    code = (
        "import subprocess, sys, time;"
        "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(40)']);"
        "print('started', flush=True); time.sleep(60)"
    )
    started = time.monotonic()

    with pytest.raises(subprocess.TimeoutExpired) as stopped:
        workers.run_process([sys.executable, "-c", code], timeout=2)

    assert stopped.value.output.startswith(b"started")
    assert time.monotonic() - started < 30


# --- Vectors that follow an import --------------------------------------------


class EmbeddingService:
    """Stands in for a local embedding model that is not always running."""

    def __init__(self, monkeypatch):
        self.running = True
        self.texts: list[str] = []
        monkeypatch.setattr(sidecar_module, "local_vectors", self._vectors)

    def _vectors(self, _project, _profile, texts, **_options):
        if not self.running:
            raise MathSkillError("the model does not answer")
        self.texts.extend(texts)
        return [[1.0, float(len(text) % 7)] for text in texts]


def vectors_complete(store: KnowledgeBase) -> bool:
    return store.stored_vector_ids("local-2d", "blocks") == {b["block_id"] for b in store.list_blocks()} and (
        store.stored_vector_ids("local-2d", "cards") == {c["card_id"] for c in store.list_method_cards()}
    )


def finish_library_tasks() -> None:
    sidecar_module._LIBRARY_TASKS.submit(lambda: None).result(timeout=20)


def test_later_import_embeds_what_has_no_vectors_yet(tmp_path, monkeypatch):
    store = library_with_papers(tmp_path, 2)
    store.save_profile(PROFILE)
    service = EmbeddingService(monkeypatch)
    library = {"global_kb_root": str(store.root)}
    service.running = False
    (tmp_path / "more").mkdir()
    (tmp_path / "more" / "new.md").write_text("# New\n\n## Section\n\nHankel transform of a beam.", encoding="utf-8")
    failed = sidecar_module.handle_rpc("batch_ingest", {**library, "sources": [str(tmp_path / "more")]})
    assert failed["ingested_count"] == 1
    assert "does not answer" in failed["embedding_error"]

    service.running = True
    again = sidecar_module.handle_rpc("batch_ingest", {**library, "sources": [str(tmp_path / "more")]})

    assert again["ingested_count"] == 0
    assert again["embedded_blocks"] == len(store.list_blocks())
    assert vectors_complete(store)
    embedded = len(service.texts)
    sidecar_module.handle_rpc("batch_ingest", {**library, "sources": [str(tmp_path / "more")]})
    assert len(service.texts) == embedded


@pytest.mark.parametrize("limit", [256, 2])
def test_single_import_embeds_leftovers_only_if_they_are_few(tmp_path, monkeypatch, limit):
    store = library_with_papers(tmp_path, 2)
    store.save_profile(PROFILE)
    EmbeddingService(monkeypatch)
    monkeypatch.setattr(sidecar_module, "MAX_LEFTOVERS", limit)
    (tmp_path / "new.md").write_text("# New\n\nHankel transform of a beam.", encoding="utf-8")
    library = {"global_kb_root": str(store.root), "scope": "global"}

    sidecar_module.handle_rpc("ingest", {**library, "source": str(tmp_path / "new.md"), "document_id": "new"})

    new_blocks = {b["block_id"] for b in store.list_blocks("new")}
    assert new_blocks <= store.stored_vector_ids("local-2d", "blocks")
    assert vectors_complete(store) == (limit == 256)


def test_changed_card_gets_a_new_vector_without_delaying_the_answer(tmp_path, monkeypatch):
    store = library_with_papers(tmp_path, 1)
    store.save_profile(PROFILE)
    service = EmbeddingService(monkeypatch)
    library = {"global_kb_root": str(store.root), "scope": "global"}
    idea = {"title": "Idea", "mathematical_form": "f", "core_obstacle": "o", "transformation_effect": "e"}
    saved = sidecar_module.handle_rpc("card_add", {**library, "card": idea})
    finish_library_tasks()
    assert vectors_complete(store)
    service.texts.clear()

    sidecar_module.handle_rpc("card_add", {**library, "card": {**saved, "core_obstacle": "another"}})
    finish_library_tasks()

    assert vectors_complete(store)
    assert len(service.texts) == 1 and "another" in service.texts[0]


# --- Requests with mistakes ---------------------------------------------------


@pytest.mark.parametrize(
    ("method", "params", "reason"),
    [
        ("embed", {"profile_id": "local-2d", "target": "pages"}, "target"),
        ("review_add", {"review": "checked"}, "Review must be an object"),
        ("review_add", {"review": {"kind": "transcription", "status": "checked"}}, "Review requires block_id"),
    ],
)
def test_mistaken_request_is_explained(tmp_path, method, params, reason):
    store = library_with_papers(tmp_path, 1)
    store.save_profile(PROFILE)

    with pytest.raises(MathSkillError, match=reason):
        sidecar_module.handle_rpc(method, {"global_kb_root": str(store.root), **params})


def test_task_that_is_not_an_object_does_not_break_the_run_list(tmp_path):
    (tmp_path / "project").mkdir()
    root = {"project_root": str(tmp_path / "project"), "auto_init": True}

    run = sidecar_module.handle_rpc("compute", {**root, "task": "2+2"})

    assert "must be a JSON object" in run["error"]["message"]
    assert [r["run_id"] for r in sidecar_module.handle_rpc("runs_list", root)["runs"]] == [run["run_id"]]


def test_long_output_of_a_script_keeps_its_end_and_says_how_much_is_left_out(tmp_path):
    steps = [f"step {n:05} done" for n in range(16_000)]

    run = run_scientific_script(
        Project.init(tmp_path), code="for n in range(16_000): print(f'step {n:05} done')\nprint('energy = 42')"
    )

    beginning, left_out, end = re.split(r"\n\[\.\.\. (\d+) bytes left out \.\.\.\]\n", run["stdout"])
    assert beginning.startswith("\n".join(steps[:3000]))
    assert end.endswith("\n".join([*steps[-3000:], "energy = 42", ""]))
    assert len(beginning) + int(left_out) + len(end) == len("\n".join([*steps, "energy = 42", ""]))


def test_endless_output_does_not_fill_the_memory_of_the_kernel(tmp_path):
    tracemalloc.start()
    try:
        run = run_scientific_script(Project.init(tmp_path), code="for _ in range(300): print('x' * 99_999)")
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert run["status"] == "success"
    assert peak < 10_000_000


# --- Processes that a script leaves behind -------------------------------------


LEAVES_A_CHILD = """
import pathlib, subprocess
child = subprocess.Popen(["/bin/sleep", "66"]{redirection})
pathlib.Path({marker!r}).write_text(str(child.pid))
print("started")
"""


@pytest.mark.skipif(os.name == "nt", reason="looks for the process the POSIX way")
@pytest.mark.parametrize("output", ["inherited", "discarded"])
def test_script_that_leaves_a_process_behind_ends_when_it_ends_and_says_so(tmp_path, output):
    project = Project.init(tmp_path / "project")
    marker = tmp_path / "child"
    redirection = "" if output == "inherited" else ", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL"
    started = time.monotonic()

    run = run_scientific_script(project, code=LEAVES_A_CHILD.format(marker=str(marker), redirection=redirection))

    assert time.monotonic() - started < 30
    assert (run["status"], run["exit_code"], run["timed_out"], run["stdout"]) == ("success", 0, False, "started\n")
    assert any("left a process" in warning and "stopped" in warning for warning in run["warnings"])
    wait_until(lambda: not is_running(int(marker.read_text())), seconds=15)
    tidy = run_scientific_script(project, code="print('done')")
    assert not any("left a process" in warning for warning in tidy["warnings"])


SOLVER = """
import pathlib, time
while time.process_time() < 2.5:
    pass
print("energy = 42", flush=True)
pathlib.Path("energy.txt").write_text("42")
"""


@pytest.mark.skipif(os.name == "nt", reason="uses the shell of other systems")
@pytest.mark.parametrize(
    "start",
    [
        "subprocess.Popen([sys.executable, 'solver.py'])",
        "subprocess.run(f'{sys.executable} solver.py > log.txt 2>&1 &', shell=True)",
    ],
)
def test_run_goes_on_while_a_solver_works_that_its_script_did_not_wait_for(tmp_path, monkeypatch, start):
    monkeypatch.setattr(workers, "LEFT_IDLE_SECONDS", 1.0)
    project = Project.init(tmp_path)
    (tmp_path / "solver.py").write_text(SOLVER, encoding="utf-8")

    run = run_scientific_script(project, code=f"import subprocess, sys\n{start}\nprint('started')")

    log = tmp_path / "log.txt"
    assert "energy = 42" in (log.read_text() if log.exists() else run["stdout"])
    assert (tmp_path / "energy.txt").read_text() == "42"
    assert not any("left a process" in warning for warning in run["warnings"])


@pytest.mark.skipif(os.name == "nt", reason="Windows has no sessions of this kind")
def test_script_is_not_said_to_have_ended_a_process_that_goes_on(tmp_path, monkeypatch):
    monkeypatch.setattr(workers, "LEFT_IDLE_SECONDS", 1.0)
    code = "import subprocess; print(subprocess.Popen(['/bin/sleep', '66'], start_new_session=True).pid)"

    run = run_scientific_script(Project.init(tmp_path), code=code)

    detached = int(run["stdout"])
    try:
        warning = next(warning for warning in run["warnings"] if "left a process" in warning)
        assert is_running(detached)
        assert "goes on" in warning and "stopped" not in warning
    finally:
        os.kill(detached, signal.SIGKILL)


DETACHES_A_PROCESS = """
import pathlib, subprocess, time
subprocess.run(["/bin/sh", "-c", "/bin/sleep 66 >/dev/null 2>&1 & echo $! > " + {marker!r}])
time.sleep(60)
"""


@pytest.mark.skipif(os.name == "nt", reason="looks for the process the POSIX way")
@pytest.mark.parametrize("ended_by", ["cancel", "timeout", "kernel_stops"])
def test_ended_script_ends_the_process_it_detached(sidecar, tmp_path, ended_by):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    marker = tmp_path / "detached"
    request_id = sidecar.send(
        "run_script",
        project_root=project,
        code=DETACHES_A_PROCESS.format(marker=str(marker)),
        timeout=3 if ended_by == "timeout" else 120,
    )
    wait_until(lambda: marker.is_file() and marker.read_text().strip())
    detached = int(marker.read_text())
    assert is_running(detached)

    if ended_by == "cancel":
        sidecar.send("cancel", request_id=request_id)
    elif ended_by == "kernel_stops":
        sidecar.process.stdin.close()

    wait_until(lambda: not is_running(detached), seconds=15)


@pytest.mark.skipif(os.name == "nt", reason="Windows has no process groups")
def test_kernel_tells_its_host_which_processes_it_would_leave_behind(sidecar, tmp_path):
    project = str(tmp_path / "project")
    sidecar.call("init", project_root=project)
    request_id = ""

    def send(**params):
        nonlocal request_id
        request_id = sidecar.send("run_script", project_root=project, **params)

    pid = started_script(tmp_path, send)
    sidecar.call("ping")
    assert {"event": "worker", "pid": pid, "running": True} in sidecar.events
    assert os.getpgid(pid) == pid

    sidecar.send("cancel", request_id=request_id)
    sidecar.receive(request_id)

    assert sidecar.events[-1] == {"event": "worker", "pid": pid, "running": False}
