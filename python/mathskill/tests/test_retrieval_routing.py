from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase


def make_pdf(path: Path, pages_lines: list[list[str]], bookmarks: list[tuple[str, int]] | None = None) -> None:
    """Create a deterministic synthetic multi-page PDF with optional outline bookmarks."""
    writer = PdfWriter()
    for lines in pages_lines:
        page = writer.add_blank_page(width=595, height=842)
        font = writer._add_object(
            DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica"),
                }
            )
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        ops = ["BT", "/F1 11 Tf", "40 790 Td"]
        for idx, line in enumerate(lines):
            escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
            if idx > 0:
                ops.append("0 -16 Td")
            ops.append(f"({escaped}) Tj")
        ops.append("ET")
        stream = DecodedStreamObject()
        stream.set_data("\n".join(ops).encode("latin-1", errors="replace"))
        page[NameObject("/Contents")] = writer._add_object(stream)
    if bookmarks:
        for title, page_zero_based in bookmarks:
            writer.add_outline_item(title, page_zero_based)
    with path.open("wb") as handle:
        writer.write(handle)


def kb(tmp_path: Path) -> KnowledgeBase:
    return KnowledgeBase(Project.init(tmp_path / "project"))


def cli(root: Path, *args: str):
    result = subprocess.run(
        [sys.executable, "-m", "mathskill", "--project", str(root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    return result, json.loads(result.stdout)


def test_hot_search_avoids_reextracting_sources_while_catching_all_tampering(tmp_path, monkeypatch):
    store = kb(tmp_path)
    pdf_path = store.project.root / "paper.pdf"
    make_pdf(pdf_path, [["I. INTRODUCTION", "Jacobi-Anger Bessel expansion forpsi_omega"]])
    store.ingest(pdf_path, "paper-v1", title="Paper")

    profile = {
        "profile_id": "vec-2d",
        "provider": "manual",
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
    bid = store.search("Jacobi-Anger")[0]["block_id"]
    store.add_vectors(profile, [{"block_id": bid, "vector": [1.0, 0.0]}])

    import mathskill.knowledge as knowledge_mod

    def forbidden_extract(*_args, **_kwargs):
        raise AssertionError("Hot-path search must not re-run PDF/TeX extract() across corpus")

    monkeypatch.setattr(knowledge_mod, "extract", forbidden_extract)

    # Hot-path lexical, vector, hybrid, and show must succeed without calling extract().
    assert store.search("Jacobi-Anger")[0]["block_id"] == bid
    assert store.vector_search([1.0, 0.0], "vec-2d")[0]["block_id"] == bid
    assert store.hybrid_search("Jacobi-Anger", [1.0, 0.0], "vec-2d")[0]["block_id"] == bid
    assert store.get_block(bid)["block_id"] == bid

    # Even if an attacker tampers with block text AND recomputes block_id in catalog/blocks,
    # hot-path search must reject the desynchronized catalog immediately.
    block_catalog = store.project.root / "catalog/blocks/paper-v1.jsonl"
    original_line = block_catalog.read_text(encoding="utf-8")
    tampered = json.loads(original_line.strip())
    tampered.pop("block_id")
    tampered["text"] = "forged formula quotation"
    tampered["block_id"] = hashlib.sha256(
        json.dumps(tampered, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()[:32]
    block_catalog.write_text(json.dumps(tampered, sort_keys=True) + "\n", encoding="utf-8")

    with pytest.raises(MathSkillError):
        store.search("forged")

    # Restore block catalog, verify source byte tampering is also caught without extract().
    block_catalog.write_text(original_line, encoding="utf-8")
    assert store.search("Jacobi-Anger")[0]["block_id"] == bid
    (store.project.root / "sources/paper-v1/paper.pdf").write_bytes(b"corrupted")
    with pytest.raises(MathSkillError):
        store.search("Jacobi-Anger")


def test_deferred_batch_ingest_avoids_repeated_rebuild(tmp_path):
    store = kb(tmp_path)
    for idx in range(4):
        p = store.project.root / f"doc_{idx}.txt"
        p.write_text(f"Document {idx} discusses Bessel_{idx} kernel", encoding="utf-8")
        store.ingest(p, f"doc-{idx}", rebuild_index=False)

    # Before rebuild(), projection is intentionally deferred, so search refuses until rebuilt.
    assert not store.verify()["ok"]
    with pytest.raises(MathSkillError):
        store.search("Bessel_2")

    rebuilt = store.rebuild()
    assert rebuilt["ok"] and rebuilt["documents"] == 4
    assert store.verify()["ok"]
    assert store.search("Bessel_2")[0]["document_id"] == "doc-2"


def test_pdf_artifact_normalization_preserves_verbatim_source_quotes(tmp_path):
    from mathskill.normalization import normalize_for_search

    raw = (
        "Extremely high-intensity laser interactions with fundame ntal qua ntum ﬁelds\n"
        "electro-\nmagnetic radiation and psi_omega双涡旋散射"
    )
    norm = normalize_for_search(raw)
    assert "fundamental" in norm
    assert "quantum" in norm
    assert "fields" in norm
    assert "electromagnetic" in norm
    assert "psi_omega" in norm

    store = kb(tmp_path)
    src = store.project.root / "artifact.md"
    src.write_text(raw, encoding="utf-8")
    store.ingest(src, "artifact-v1")

    # Normalized BM25/FTS projection finds repaired words & Chinese terms,
    # YET verbatim quote in hit["text"] remains 100% unmodified!
    hits = store.fts_search("fundamental electromagnetic 双涡旋")
    assert len(hits) == 1
    assert hits[0]["text"] == raw
    # Strict literal mode continues to respect math identifier boundaries.
    assert store.search("psi_omega")[0]["document_id"] == "artifact-v1"
    assert store.search("psi omega") == []


def test_section_hierarchy_outline_and_heading_fallback_with_conventions(tmp_path):
    store = kb(tmp_path)

    # 1. Review PDF WITH outline bookmarks (like Fedotov / Gonoskov)
    outlined = store.project.root / "fedotov_like.pdf"
    make_pdf(
        outlined,
        [
            [
                "Advances in QED with intense background fields",
                "A comprehensive review of strong-field QED processes.",
                "Natural units hbar = c = 1 and metric diag(+1, -1, -1, -1) are used.",
            ],
            [
                "5.2 Locally monochromatic approximation",
                "Applicable when xi ~ O(1) for many-cycle pulses where LCFA fails.",
                "Uses Jacobi-Anger expansion into Bessel functions Jn(zeta).",
            ],
            [
                "5.4 Saddle-point methods",
                "Stationary phase asymptotic evaluation of oscillatory integrals.",
            ],
        ],
        bookmarks=[
            ("Introduction and Conventions", 0),
            ("5.2 Locally monochromatic approximation", 1),
            ("5.4 Saddle-point methods", 2),
        ],
    )
    store.ingest(outlined, "review-outlined", title="Review Outlined", doc_role="review")

    sections_1 = store.list_sections("review-outlined")
    assert len(sections_1) >= 3
    titles_1 = [s["section_title"] for s in sections_1]
    assert any("Locally monochromatic" in t for t in titles_1)
    assert any("Saddle-point" in t for t in titles_1)
    conv_1 = store.get_conventions("review-outlined")
    assert conv_1["status"] == "extracted_unverified"
    assert conv_1["natural_units"] is True
    assert "+1, -1, -1, -1" in (conv_1["metric_signature"] or "")

    # 2. Review PDF WITHOUT outline bookmarks (like Di Piazza arXiv PDF)
    unoutlined = store.project.root / "piazza_like.pdf"
    make_pdf(
        unoutlined,
        [
            [
                "I. INTRODUCTION",
                "Units with hbar = c = 1 and metric diag(+1, -1, -1, -1) are employed.",
            ],
            [
                "III. FREE ELECTRON DYNAMICS IN A LASER FIELD",
                "Volkov states are orthogonal on lightfront hypersurfaces phi = const,",
                "whereas completeness on equal-time t = const requires care.",
            ],
            [
                "V. MULTIPHOTON THOMSON AND COMPTON SCATTERING",
                "Harmonic emission spectra controlled by intensity parameter xi.",
            ],
        ],
        bookmarks=None,
    )
    store.ingest(unoutlined, "review-no-outline", title="Review No Outline")
    sections_2 = store.list_sections("review-no-outline")
    titles_2 = [s["section_title"] for s in sections_2]
    assert any("FREE ELECTRON DYNAMICS" in t for t in titles_2)
    assert any("MULTIPHOTON THOMSON" in t for t in titles_2)


def test_objective_method_cards_and_provenance_boundaries(tmp_path):
    store = kb(tmp_path)
    tex = store.project.root / "graftech.tex"
    tex.write_text(
        "\\section{Coupled Vortex Diffraction}\n"
        "We evaluate the oscillatory integral of two off-axis Bessel beams "
        "using the Graf addition theorem to decouple azimuthal harmonics.\n"
        "\\begin{equation}\n"
        "J_m(k R) e^{i m \\theta} = \\sum_{n=-\\infty}^{\\infty} J_{m+n}(k r_1) J_n(k r_2) e^{i n \\phi}\\label{graf}\n"
        "\\end{equation}\n",
        encoding="utf-8",
    )
    store.ingest(tex, "optics-graf-v1", title="Off-Axis Vortex Diffraction")

    extracted = store.extract_method_cards("optics-graf-v1")
    assert len(extracted) >= 1
    auto_card = extracted[0]
    assert auto_card["is_citation_evidence"] is False
    assert auto_card["origin_kind"] in {"heuristic_index", "ai_draft"}
    assert "graf_addition_theorem" in auto_card["techniques"]
    assert auto_card["anchor_block_ids"]

    # Subjective static tiers (tier=1/2/3) must be rejected by objective card schema!
    with pytest.raises(MathSkillError, match="tier|subjective|unsupported"):
        store.save_method_card(
            {
                "card_id": "bad-subjective-card",
                "document_id": "optics-graf-v1",
                "anchor_block_ids": auto_card["anchor_block_ids"],
                "tier": 1,
                "context_domains": ["structured_optics"],
                "math_branches": ["33_special_functions"],
                "techniques": ["graf_addition_theorem"],
                "mathematical_form": "Product of shifted Bessel functions",
                "core_obstacle": "Coupled transverse coordinates",
                "transformation_effect": "Single-center harmonic series",
            }
        )

    # Valid AI-extracted 4-tuple card cannot be passed as literature evidence to compute!
    saved = store.save_method_card(
        {
            "card_id": "card-graf-explicit",
            "document_id": "optics-graf-v1",
            "anchor_block_ids": auto_card["anchor_block_ids"],
            "origin_kind": "ai_draft",
            "context_domains": ["structured_optics"],
            "math_branches": ["33_special_functions", "42_harmonic_analysis"],
            "techniques": ["graf_addition_theorem"],
            "mathematical_form": "2D oscillatory integral containing product of two displaced Bessel functions",
            "core_obstacle": "Azimuthal phase coupling prevents direct radial separation",
            "transformation_effect": "Expands displaced Bessel factor around common origin to yield Kronecker delta in azimuth",
            "validity_regime": "Arbitrary planar displacement vectors in Euclidean 2-space",
        }
    )
    assert saved["is_citation_evidence"] is False

    from mathskill.runs import compute_record

    bad_task = {
        "operation": "simplify",
        "expression": "x + x",
        "symbols": {"x": {"real": True}},
        "source_blocks": ["card-graf-explicit"],
    }
    res = compute_record(store.project, bad_task)
    assert res["status"] == "error"


def test_readonly_l0_radar_scan_handles_large_uncurated_pool_without_copying_snapshots(tmp_path):
    store = kb(tmp_path)
    pool = store.project.root / "literature_pool"
    pool.mkdir()

    # Paper 1: Cross-domain gem (Acoustic vortex scattering using Graf addition theorem)
    p1 = pool / "acoustic_vortex.pdf"
    make_pdf(
        p1,
        [
            [
                "Acoustic Double-Vortex Scattering by Cylindrical Obstacles",
                "Abstract: Coupled Bessel-Hankel angular momentum integrals are",
                "decoupled analytically via the Graf addition theorem and stationary phase.",
            ]
        ],
    )
    # Paper 2: Empty scan PDF (low parse quality, should be flagged scan_empty, not crash)
    p2 = pool / "old_scan.pdf"
    w = PdfWriter()
    w.add_blank_page(width=400, height=400)
    with p2.open("wb") as f:
        w.write(f)

    digest_before = hashlib.sha256(p1.read_bytes()).hexdigest()
    scan_summary = store.radar_scan("literature_pool", batch_id="pool-v1")
    digest_after = hashlib.sha256(p1.read_bytes()).hexdigest()

    assert digest_before == digest_after
    # L0 radar must NOT copy bytes into managed sources/ snapshots!
    assert list((store.project.root / "sources").iterdir()) == []
    assert scan_summary["scanned_files"] == 2

    entries = {e["relative_source_path"]: e for e in store.list_radar()}
    gem = entries["literature_pool/acoustic_vortex.pdf"]
    scan = entries["literature_pool/old_scan.pdf"]
    assert gem["ingestion_stage"] == "radar_only"
    assert gem["citable_as_evidence"] is False
    assert "graf_addition_theorem" in gem["techniques"]
    assert scan["parse_quality"] == "scan_empty"


def test_three_channel_dynamic_router_balances_relevance_bridge_and_cross_domain_mmr(tmp_path):
    root = tmp_path / "router_proj"
    res, _ = cli(root, "init")
    assert res.returncode == 0

    # 1. Same-domain narrow derivation (Channel A target)
    (root / "vortex_qed.md").write_text(
        "# Double-Vortex Nonlinear Compton Scattering\n\n"
        "In strong-field QED, an electron in a monochromatic double-vortex laser pulse "
        "produces coupled azimuthal Bessel phase integrals in the S-matrix amplitude.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "vortex_qed.md", "--id", "qed-vortex-v1", "--title", "Double Vortex NCS", "--origin", "user_derivation")

    # 2. Same-domain surface clone (high QED jargon overlap, no new mathematical technique)
    (root / "qed_clone.md").write_text(
        "# Electron Photon Laser Compton Spectrum\n\n"
        "Strong-field QED nonlinear Compton scattering of an electron in a laser pulse "
        "emits high-energy photons with polarization Stokes parameters.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "qed_clone.md", "--id", "qed-clone-v1", "--title", "Plain Laser Compton")

    # 3. Broad Review Article (Channel M Framework & Caveat Bridge, like Fedotov/Di Piazza)
    (root / "sfqed_review.md").write_text(
        "# Review of Strong-Field QED Approximations\n\n"
        "Units hbar = c = 1 and metric diag(+1, -1, -1, -1) are used throughout.\n\n"
        "## Locally Monochromatic Approximation and Volkov Completeness\n\n"
        "When intensity xi ~ O(1) in a many-cycle laser pulse, LCFA breaks down and LMA applies: "
        "fast carrier oscillations expand via Jacobi-Anger into Bessel products Jn(zeta), "
        "while Volkov completeness holds on lightfront phi = const rather than naive equal-time surfaces.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "sfqed_review.md", "--id", "sfqed-review-v1", "--title", "SFQED Review", "--doc-role", "review")

    # 4. Cross-domain Paper 1: Structured Optics using Graf Addition Theorem (Channel B target #1)
    (root / "optics_graf_1.md").write_text(
        "# Paraxial Diffraction of Off-Axis Bessel Beams\n\n"
        "To integrate the product of two azimuthal-phase Bessel modes with distinct topological charges, "
        "we apply the Graf addition theorem to decouple angular harmonics into a Kronecker delta sum.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "optics_graf_1.md", "--id", "optics-graf-1", "--title", "Optics Graf 1")

    # 5. Cross-domain Paper 2: Duplicate technique (also Graf Addition Theorem in optics, tests MMR!)
    (root / "optics_graf_2.md").write_text(
        "# Dual Bessel Beam Interference in Optical Tweezers\n\n"
        "Products of two Bessel modes with coupled azimuthal harmonics are expanded by the "
        "Graf addition theorem into single-origin harmonic series.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "optics_graf_2.md", "--id", "optics-graf-2", "--title", "Optics Graf 2")

    # 6. Cross-domain Paper 3: Harmonic Analysis / PDE using Stationary Phase (Channel B target #2)
    (root / "analysis_saddle.md").write_text(
        "# Asymptotics of Coupled Oscillatory Bessel Integrals\n\n"
        "Multi-dimensional oscillatory phase integrals weighted by high-order Bessel kernels "
        "are evaluated asymptotically via the stationary phase saddle-point method near coalescing critical points.\n",
        encoding="utf-8",
    )
    cli(root, "ingest", "analysis_saddle.md", "--id", "analysis-saddle-1", "--title", "Oscillatory Saddle Point")

    # Extract objective method cards across all ingested documents
    res, card_info = cli(root, "card-extract")
    assert res.returncode == 0 and card_info["cards_created"] >= 6

    # Execute dynamic 3-channel routing via CLI
    res, routed = cli(
        root,
        "route",
        "strong-field QED double-vortex nonlinear Compton electron laser Bessel azimuthal integral",
        "--abstract-query",
        "oscillatory phase integral with product of two Bessel functions coupled azimuthal harmonics",
        "--context-domain",
        "strong_field_qed",
        "--lambda-inspire",
        "0.45",
        "--mmr-diversity",
        "0.5",
        "--slots",
        "2,1,2",
    )
    assert res.returncode == 0, routed

    chan_a = routed["channels"]["channel_a_relevance"]
    chan_m = routed["channels"]["channel_m_framework"]
    chan_b = routed["channels"]["channel_b_inspiration"]

    # Channel A prioritizes exact problem match ("qed-vortex-v1")
    assert chan_a[0]["document_id"] == "qed-vortex-v1"

    # Channel M surfaces the review framework ("sfqed-review-v1") along with extracted conventions!
    assert chan_m[0]["document_id"] == "sfqed-review-v1"
    assert chan_m[0]["conventions"]["natural_units"] is True

    # Channel B excludes Channel A work_id & penalizes QED surface clone,
    # AND thanks to MMR diversity over techniques, returns TWO DISTINCT cross-domain methods
    # (one Graf addition theorem + one Stationary phase saddle-point) instead of two Graf clones!
    b_docs = {item["document_id"] for item in chan_b}
    assert "qed-vortex-v1" not in b_docs
    assert "qed-clone-v1" not in b_docs
    assert "analysis-saddle-1" in b_docs
    assert ("optics-graf-1" in b_docs) ^ ("optics-graf-2" in b_docs)
    for item in chan_b:
        assert item["result_role"] == "method_inspiration_not_proof"
        assert item["anchor_block_ids"]


def test_dual_track_card_vectors_lambda_knob_and_radar_routing(tmp_path):
    store = kb(tmp_path)

    # Same-context paper with some structural overlap
    s1 = store.project.root / "same_ctx.md"
    s1.write_text(
        "# Strong-Field QED Vortex Integral\n\n"
        "Strong-field QED nonlinear Compton amplitude with Jacobi-Anger Bessel series.\n",
        encoding="utf-8",
    )
    store.ingest(s1, "same-ctx", title="Same Context Paper")

    # Cross-context paper with identical abstract mathematical structure
    s2 = store.project.root / "cross_ctx.md"
    s2.write_text(
        "# Cylindrical Acoustic Mode Coupling\n\n"
        "Acoustic cylindrical obstacle scattering decoupled via Graf addition theorem for Bessel products.\n",
        encoding="utf-8",
    )
    store.ingest(s2, "cross-ctx", title="Cross Context Paper")

    # Uningested L0 radar candidate in a separate pool directory
    pool = store.project.root / "uncurated"
    pool.mkdir()
    s3 = pool / "harmonic_stationary.md"
    s3.write_text(
        "# Stationary Phase for Bessel Integrals\n\n"
        "Oscillatory azimuthal Bessel integrals solved via stationary phase saddle-point asymptotics.\n",
        encoding="utf-8",
    )
    store.radar_scan("uncurated", batch_id="b1")

    cards = store.extract_method_cards()
    by_doc = {c["document_id"]: c["card_id"] for c in cards}

    profile = {
        "profile_id": "dual-vec",
        "provider": "manual",
        "model": "test-dual",
        "revision": "1",
        "dimension": 2,
        "dtype": "float32",
        "metric": "cosine",
        "normalization": "l2",
        "document_prefix": "",
        "query_prefix": "",
        "preprocessing_version": "1",
    }
    blocks_by_doc = {d["document_id"]: store.list_blocks(d["document_id"])[0]["block_id"] for d in store.list_documents()}
    store.add_vectors(
        profile,
        [
            {"block_id": blocks_by_doc["same-ctx"], "vector": [1.0, 0.0]},
            {"block_id": blocks_by_doc["cross-ctx"], "vector": [0.4, 0.9]},
        ],
    )
    store.add_card_vectors(
        profile,
        [
            {"card_id": by_doc["same-ctx"], "vector": [0.85, 0.52]},
            {"card_id": by_doc["cross-ctx"], "vector": [0.95, 0.31]},
        ],
    )
    assert store.verify()["ok"]

    routed = store.route_search(
        "strong-field QED vortex Bessel integral",
        abstract_query="oscillatory Bessel product harmonic decoupling",
        current_domain="strong_field_qed",
        lambda_inspire=0.5,
        mmr_diversity=0.5,
        slots=(1, 1, 2),
        profile_id="dual-vec",
        raw_vector=[1.0, 0.0],
        abstract_vector=[0.95, 0.31],
        include_radar=True,
    )
    assert routed["channels"]["channel_a_relevance"][0]["document_id"] == "same-ctx"
    b_tiers = {item["_source_tier"] for item in routed["channels"]["channel_b_inspiration"]}
    assert "ingested_card" in b_tiers
    assert "radar_l0" in b_tiers

