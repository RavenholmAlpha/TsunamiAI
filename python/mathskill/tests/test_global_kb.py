"""Tests for Global Knowledge Base, federated routing, batch compounding, and distilled cards."""

from __future__ import annotations

from pathlib import Path

from mathskill.core import Project
from mathskill.knowledge import KnowledgeBase
from mathskill.sidecar import handle_rpc


def test_external_and_batch_ingest_with_cjk_filenames_and_auto_cards(tmp_path: Path):
    global_kb = tmp_path / "global-kb"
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
    assert res1["skipped_count"] == 1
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
