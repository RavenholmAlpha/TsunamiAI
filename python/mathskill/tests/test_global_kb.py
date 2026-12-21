"""Tests for Global Knowledge Base, federated routing, batch compounding, and distilled cards."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import threading

import pytest

from mathskill import knowledge
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.sidecar import handle_rpc


def test_external_and_batch_ingest_with_cjk_filenames_and_auto_cards(tmp_path: Path):
    global_kb = tmp_path / "global-kb"
    global_kb.mkdir()
    papers_dir = tmp_path / "external-papers"
    papers_dir.mkdir(parents=True)

    (papers_dir / "graf_optics.md").write_text(
        "# Off-Axis Bessel Beam Scattering\n\n"
        "## Graf Addition Theorem for Cylindrical Harmonics\n"
        "Using Graf's addition theorem we decouple off-axis Bessel products "
        "J_m(k |r - r0|) into concentric angular harmonics so the azimuthal integral collapses.\n"
        "Validity: valid for r > r0 in paraxial structured optics.\n",
        encoding="utf-8",
    )
    (papers_dir / "单色场双涡旋推导.md").write_text(
        "# 单色场双涡旋非线性康普顿散射\n\n"
        "## 贝塞尔相位展开与鞍点近似\n"
        "在强场 QED 自然单位制 hbar = c = 1 和度规 (+,-,-,-) 下，利用 Jacobi-Anger 展开处理涡旋电子波包积分。\n",
        encoding="utf-8",
    )
    # Identical duplicate content under a second filename should be deduplicated by SHA-256
    (papers_dir / "graf_optics_copy.md").write_text(
        (papers_dir / "graf_optics.md").read_text(encoding="utf-8"),
        encoding="utf-8",
    )

    res1 = handle_rpc(
        "batch_ingest",
        {
            "global_kb_root": str(global_kb),
            "sources": [str(papers_dir)],
            "scope": "global",
        },
    )
    assert res1["kb_scope"] == "global"
    assert res1["ingested_count"] == 2
    assert (res1["skipped_count"], res1["duplicate_count"]) == (0, 1)
    assert res1["failed_count"] == 0
    assert res1["blocks_added"] >= 2
    assert res1["cards_created"] >= 2

    titles = {d["title"] for d in res1["ingested"]}
    assert "单色场双涡旋推导" in titles
    assert "graf_optics" in titles

    # Re-running batch_ingest on the same folder must be 100% idempotent
    res2 = handle_rpc(
        "batch_ingest",
        {
            "global_kb_root": str(global_kb),
            "sources": [str(papers_dir)],
            "scope": "global",
        },
    )
    assert res2["ingested_count"] == 0
    assert res2["skipped_count"] == 3

    stats = handle_rpc("kb_stats", {"global_kb_root": str(global_kb)})
    assert stats["global"]["documents"] == 2
    assert stats["global"]["method_cards"] >= 2
    assert stats["combined"]["documents"] == 2

    # Deep integrity verification must succeed on Global KB
    check = handle_rpc("check", {"global_kb_root": str(global_kb), "scope": "global"})
    assert check["ok"] is True


def test_federated_global_and_project_routing_show_and_promote(tmp_path: Path):
    global_kb = tmp_path / "global-kb"
    global_kb.mkdir()
    project_a = tmp_path / "project-a"
    project_b = tmp_path / "project-b"
    project_a.mkdir()
    project_b.mkdir()

    ext_paper = tmp_path / "global_acoustics.md"
    ext_paper.write_text(
        "# Cylindrical Acoustic Wave Scattering\n\n"
        "## Graf Addition Expansion\n"
        "In acoustic cylindrical obstacle scattering, applying Graf addition theorem "
        "separates off-axis Hankel and Bessel functions into an orthogonal angular basis.\n",
        encoding="utf-8",
    )
    handle_rpc(
        "ingest",
        {
            "global_kb_root": str(global_kb),
            "scope": "global",
            "source": str(ext_paper),
            "document_id": "global-acoustics-v1",
            "allow_external_source": True,
        },
    )

    # Project A ingests a project-only note
    local_note = project_a / "qed_vortex_local.md"
    local_note.write_text(
        "# Strong-Field QED Vortex Compton Note\n\n"
        "## Volkov State Phase Factor\n"
        "Using natural units hbar=c=1 and (+,-,-,-) metric for nonlinear Compton scattering of vortex electrons.\n",
        encoding="utf-8",
    )
    handle_rpc(
        "ingest",
        {
            "project_root": str(project_a),
            "global_kb_root": str(global_kb),
            "scope": "project",
            "source": "qed_vortex_local.md",
            "document_id": "proj-a-qed-v1",
        },
    )

    # Federated documents view in Project A sees BOTH global and project docs
    docs_a = handle_rpc(
        "documents",
        {"project_root": str(project_a), "global_kb_root": str(global_kb)},
    )["documents"]
    scopes_by_id = {d["document_id"]: d["kb_scope"] for d in docs_a}
    assert scopes_by_id["global-acoustics-v1"] == "global"
    assert scopes_by_id["proj-a-qed-v1"] == "project"

    # Untouched Project B (never initialized!) automatically retrieves Global KB literature
    routed_b = handle_rpc(
        "route",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "query": "Graf addition theorem cylindrical Bessel angular basis",
            "slots": [3, 2, 3],
        },
    )
    assert not (project_b / "mathskill.json").exists(), "Read-only routing must not pollute untouched project dirs"
    ch_a = routed_b["channels"]["channel_a_relevance"]
    assert len(ch_a) >= 1
    assert ch_a[0]["kb_scope"] == "global"
    assert ch_a[0]["document_id"] == "global-acoustics-v1"

    # Verbatim show and source file reading transparently resolve Global KB blocks from Project B
    shown = handle_rpc(
        "show",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "block_id": ch_a[0]["block_id"],
        },
    )
    assert shown["kb_scope"] == "global"
    assert "Graf" in shown["text"]

    src_payload = handle_rpc(
        "read_source_file",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "relative_path": shown["relative_path"],
            "kb_scope": "global",
        },
    )
    assert src_payload["kb_scope"] == "global"
    assert "Cylindrical Acoustic Wave Scattering" in src_payload["text"]

    # Promote Project A's document to Global KB -> now Project B immediately retrieves it too!
    promoted = handle_rpc(
        "promote_doc_to_global",
        {
            "project_root": str(project_a),
            "global_kb_root": str(global_kb),
            "document_id": "proj-a-qed-v1",
        },
    )
    assert promoted["ok"] is True
    assert promoted["kb_scope"] == "global"

    routed_b_after = handle_rpc(
        "route",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "query": "Volkov nonlinear Compton vortex electrons",
            "slots": [3, 2, 3],
        },
    )
    hit_docs = [h["document_id"] for h in routed_b_after["channels"]["channel_a_relevance"]]
    assert "proj-a-qed-v1" in hit_docs


def test_distilled_method_card_compounding_into_global_kb(tmp_path: Path):
    global_kb = tmp_path / "global-kb"
    global_kb.mkdir()
    project_b = tmp_path / "project-b"
    project_b.mkdir()

    # Distill a brand-new 4-tuple MethodCard from a solved problem without any pre-existing doc
    saved = handle_rpc(
        "card_add",
        {
            "global_kb_root": str(global_kb),
            "scope": "global",
            "allow_distilled": True,
            "card": {
                "title": "Schwinger Proper-Time Regularization for Oscillatory Integrals",
                "mathematical_form": "int_0^infty ds s^{-1} exp(-s m^2 - i s p^2)",
                "core_obstacle": "Slowly convergent oscillatory UV integral with branch cut",
                "transformation_effect": "Wick-rotates proper-time contour to exponentially damped Laplace integral",
                "validity_regime": "Valid for m^2 > 0 in Euclidean continuation",
                "context_domains": ["strong_field_qed"],
                "math_branches": ["30_complex_analysis"],
                "techniques": ["schwinger_proper_time", "contour_rotation"],
            },
        },
    )
    assert saved["kb_scope"] == "global"
    assert saved["origin_kind"] == "ai_draft"
    assert saved["is_citation_evidence"] is False
    assert len(saved["anchor_block_ids"]) >= 1

    # Verify full cryptographic integrity of Global KB after distilled card creation
    kb = KnowledgeBase(Project(global_kb))
    assert kb.verify()["ok"] is True

    # Direct query from Project B hits the distilled note in Channel A
    routed_direct = handle_rpc(
        "route",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "query": "oscillatory UV integral contour rotation proper time",
            "slots": [2, 2, 3],
        },
    )
    assert len(routed_direct["channels"]["channel_a_relevance"]) >= 1
    assert routed_direct["channels"]["channel_a_relevance"][0]["kb_scope"] == "global"

    # Cross-domain query from Project B surfaces the distilled MethodCard in Channel B!
    routed_cross = handle_rpc(
        "route",
        {
            "project_root": str(project_b),
            "global_kb_root": str(global_kb),
            "query": "boundary layer turbulent pipe flow viscosity",
            "abstract_query": "Wick rotate proper-time contour exponentially damped Laplace integral",
            "context_domain": "fluid_continuum_mechanics",
            "slots": [2, 2, 3],
        },
    )
    cards_b = routed_cross["channels"]["channel_b_inspiration"]
    assert any(c["card_id"] == saved["card_id"] for c in cards_b)
    assert all(c["kb_scope"] == "global" for c in cards_b)


def library_with_global_paper(tmp_path: Path) -> tuple[dict, str]:
    """Return the request parameters of a project with a global library, and a block ID from the latter."""
    (tmp_path / "paper.md").write_text("# Paper\n\nHankel transforms decouple integrals.\n", encoding="utf-8")
    params = {
        "project_root": str(tmp_path / "project"),
        "global_kb_root": str(tmp_path / "global"),
        "auto_init": True,
    }
    (tmp_path / "global").mkdir()
    handle_rpc("init", params)
    handle_rpc("ingest", {**params, "scope": "global", "source": str(tmp_path / "paper.md"), "document_id": "paper"})
    return params, handle_rpc("search", {**params, "query": "Hankel"})["results"][0]["block_id"]


def test_computations_can_cite_papers_from_the_global_library(tmp_path: Path):
    params, block_id = library_with_global_paper(tmp_path)
    simplify = {
        "schema_version": 1,
        "operation": "simplify",
        "expression": "x + x",
        "symbols": {"x": {"real": True}},
        "source_blocks": [block_id],
    }

    computed = handle_rpc("compute", {**params, "task": simplify})
    script = handle_rpc("run_script", {**params, "code": "print(1)", "source_blocks": [block_id]})

    for run in (computed, script):
        assert run["status"] == "success", run
        evidence = handle_rpc("run_read", {**params, "run_id": run["run_id"]})["evidence"]
        assert [(e["block_id"], e["kb_scope"]) for e in evidence] == [(block_id, "global")]


def test_computation_citing_an_unknown_source_is_rejected(tmp_path: Path):
    params, block_id = library_with_global_paper(tmp_path)
    task = {"schema_version": 1, "operation": "simplify", "expression": "x", "symbols": {"x": {"real": True}}}

    run = handle_rpc("compute", {**params, "task": {**task, "source_blocks": [block_id, "0" * 32]}})

    assert run["status"] == "error"
    assert "0" * 32 in run["error"]["message"]


def test_review_of_a_global_paper_is_kept_and_shown_with_it(tmp_path: Path):
    params, block_id = library_with_global_paper(tmp_path)
    review = {
        "block_id": block_id,
        "kind": "transcription",
        "status": "checked",
        "reviewer": "human",
        "scope": "whole block",
        "evidence": "compared with the printed page",
    }

    handle_rpc("review_add", {**params, "review": review})

    assert handle_rpc("show", {**params, "block_id": block_id})["transcription_status"] == "checked"
    assert [r["block_id"] for r in handle_rpc("reviews_list", params)["reviews"]] == [block_id]


PAPER = (
    "# Cylindrical Acoustic Wave Scattering\n\n"
    "## Graf Addition Expansion\n"
    "Applying the Graf addition theorem separates off-axis Hankel and Bessel functions.\n"
)


def counts(library: Path) -> tuple[int, int, int]:
    stats = handle_rpc("kb_stats", {"global_kb_root": str(library)})["global"]
    return stats["documents"], stats["blocks"], stats["method_cards"]


def test_single_import_of_a_paper_the_library_has_answers_with_that_paper(tmp_path: Path):
    library = tmp_path / "library"
    library.mkdir()
    paper = tmp_path / "inbox" / "graf optics.md"
    renamed = tmp_path / "elsewhere" / "the same paper.md"
    for path in (paper, renamed):
        path.parent.mkdir()
        path.write_text(PAPER, encoding="utf-8")
    request = {"global_kb_root": str(library), "scope": "global", "source": str(paper)}

    first = handle_rpc("ingest", request)
    held = counts(library)
    again = handle_rpc("ingest", request)
    under_another_name = handle_rpc("ingest", {**request, "source": str(renamed)})
    under_an_id = [handle_rpc("ingest", {**request, "document_id": chosen}) for chosen in ("my-paper", first["document_id"])]

    assert "already_ingested" not in first
    for answer in (again, under_another_name, *under_an_id):
        assert (answer["document_id"], answer["already_ingested"], answer["cards_created"]) == (
            first["document_id"],
            True,
            0,
        )
    assert counts(library) == held == (1, first["block_count"], first["cards_created"])

    # Another paper in a file of the same name is not that paper.
    paper.write_text(PAPER.replace("Acoustic", "Elastic"), encoding="utf-8")
    other = handle_rpc("ingest", request)
    assert (other["document_id"], "already_ingested" in other) == (first["document_id"] + "-2", False)
    assert counts(library)[0] == 2


@pytest.mark.parametrize("names", [("graf.md", "graf.md"), ("graf.md", "a copy.md")])
def test_paper_that_is_imported_twice_at_the_same_moment_is_stored_once(tmp_path: Path, monkeypatch, names):
    library = tmp_path / "library"
    library.mkdir()
    for name in names:
        (tmp_path / name).write_text(PAPER, encoding="utf-8")
    both_are_ready = threading.Barrier(2, timeout=60)
    prepare = KnowledgeBase._prepare

    def prepare_together(*args):
        prepared = prepare(*args)
        both_are_ready.wait()
        return prepared

    def ingest(name: str) -> dict:
        return handle_rpc("ingest", {"global_kb_root": str(library), "scope": "global", "source": str(tmp_path / name)})

    monkeypatch.setattr(KnowledgeBase, "_prepare", staticmethod(prepare_together))
    with ThreadPoolExecutor(2) as pool:
        answers = list(pool.map(ingest, names))

    assert len({answer["document_id"] for answer in answers}) == 1
    assert sorted("already_ingested" in answer for answer in answers) == [False, True]
    assert counts(library)[0] == 1


def test_folder_import_skips_a_paper_that_another_import_stores_meanwhile(tmp_path: Path, monkeypatch):
    library = tmp_path / "library"
    papers = tmp_path / "papers"
    for folder in (library, papers):
        folder.mkdir()
    (papers / "graf.md").write_text(PAPER, encoding="utf-8")
    (papers / "elastic.md").write_text(PAPER.replace("Acoustic", "Elastic"), encoding="utf-8")
    (tmp_path / "mine.md").write_text(PAPER, encoding="utf-8")
    where = {"global_kb_root": str(library), "scope": "global"}
    extract = knowledge.run_in_workers

    def extract_while_another_imports(*args):
        yield from extract(*args)
        handle_rpc("ingest", {**where, "source": str(tmp_path / "mine.md")})

    monkeypatch.setattr(knowledge, "run_in_workers", extract_while_another_imports)
    result = handle_rpc("batch_ingest", {**where, "sources": [str(papers)]})

    assert [paper["document_id"] for paper in result["ingested"]] == ["elastic"]
    assert [(Path(paper["source"]).name, paper["document_id"]) for paper in result["skipped"]] == [("graf.md", "mine")]
    assert result["failed"] == []
    assert counts(library)[0] == 2


def test_promoting_a_paper_the_global_library_has_stores_nothing_twice(tmp_path: Path):
    library = tmp_path / "library"
    project = tmp_path / "project"
    for folder in (library, project):
        folder.mkdir()
    (project / "note.md").write_text(PAPER, encoding="utf-8")
    both = {"global_kb_root": str(library), "project_root": str(project)}
    handle_rpc("ingest", {**both, "scope": "project", "source": "note.md", "document_id": "note-v1"})
    (tmp_path / "graf.md").write_text(PAPER, encoding="utf-8")
    held = handle_rpc("ingest", {"global_kb_root": str(library), "scope": "global", "source": str(tmp_path / "graf.md")})

    promoted = [handle_rpc("promote_doc_to_global", {**both, "document_id": "note-v1"}) for _ in range(2)]

    assert [answer["document"]["document_id"] for answer in promoted] == [held["document_id"]] * 2
    assert [answer["already_ingested"] for answer in promoted] == [True, True]
    assert counts(library)[0] == 1


@pytest.mark.parametrize("content", [b"", b" \r\n\t\n", b"\xef\xbb\xbf"])
def test_single_import_of_an_empty_file_says_that_it_is_empty(tmp_path: Path, content: bytes):
    library = tmp_path / "library"
    library.mkdir()
    (tmp_path / "empty.md").write_bytes(content)

    with pytest.raises(MathSkillError, match="^The file is empty"):
        handle_rpc("ingest", {"global_kb_root": str(library), "scope": "global", "source": str(tmp_path / "empty.md")})

    assert counts(library) == (0, 0, 0)


def test_library_folder_that_is_gone_is_refused_by_name_and_not_made_again(tmp_path: Path):
    library = tmp_path / "volume" / "library"
    library.mkdir(parents=True)
    project = tmp_path / "project"
    project.mkdir()
    (tmp_path / "paper.md").write_text(PAPER, encoding="utf-8")
    (project / "note.md").write_text(PAPER, encoding="utf-8")
    request = {"global_kb_root": str(library), "scope": "global"}
    in_project = {"global_kb_root": str(library), "project_root": str(project), "scope": "project"}
    handle_rpc("ingest", {**request, "source": str(tmp_path / "paper.md")})
    handle_rpc("ingest", {**in_project, "source": "note.md", "document_id": "note-v1"})
    assert counts(library)[0] == 1

    shutil.rmtree(tmp_path / "volume")  # as when the disk of the library is disconnected
    shutil.rmtree(project)

    for folder, target, requests in (
        (
            library,
            request,
            [
                ("kb_stats", {}),
                ("documents", {}),
                ("cards", {}),
                ("ingest", {"source": str(tmp_path / "paper.md")}),
                ("batch_ingest", {"sources": [str(tmp_path / "paper.md")]}),
                ("rebuild", {}),
            ],
        ),
        (project, in_project, [("ingest", {"source": "note.md", "document_id": "note-v2"}), ("rebuild", {})]),
    ):
        for method, params in requests:
            with pytest.raises(MathSkillError) as refusal:
                handle_rpc(method, {**target, **params})
            assert str(refusal.value) == f"The library folder does not exist: {folder}", method
    assert not (tmp_path / "volume").exists() and not project.exists()

    # A library is made where the user asks for one.
    handle_rpc("init", {"project_root": str(library)})
    assert counts(library) == (0, 0, 0)



def test_doctor_checks_the_kernel_also_when_the_library_folder_is_gone(tmp_path: Path):
    gone = tmp_path / "gone"
    report = handle_rpc("doctor", {"global_kb_root": str(gone)})
    assert report["status"] == "success"
    assert report["versions"]["sympy"]
    assert report["global_kb_stats"] is None
    assert report["global_kb_error"] == f"The library folder does not exist: {gone}"
    assert not gone.exists()

    here = tmp_path / "here"
    here.mkdir()
    report = handle_rpc("doctor", {"global_kb_root": str(here)})
    assert report["global_kb_stats"]["documents"] == 0
    assert report["global_kb_error"] is None


def test_show_says_that_a_library_could_not_look_rather_than_that_the_block_is_unknown(tmp_path: Path):
    params, block_id = library_with_global_paper(tmp_path)
    (tmp_path / "project" / "note.md").write_text("# Note\n\nGraf addition theorem.\n", encoding="utf-8")
    handle_rpc("ingest", {**params, "scope": "project", "source": "note.md", "document_id": "note"})
    record = tmp_path / "global" / "catalog" / "documents" / "paper.json"
    record.write_text(record.read_text(encoding="utf-8").replace('"schema_version": 1', '"schema_version": 7'))

    for hint in ("global", "project", None):
        with pytest.raises(MathSkillError, match="explicit migration required"):
            handle_rpc("show", {**params, "block_id": block_id, **({"kb_scope": hint} if hint else {})})
    with pytest.raises(MathSkillError, match="explicit migration required"):
        handle_rpc("show", {**params, "block_id": "0" * 32})
