from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from mathskill import physics_terms, relevance, sidecar
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.physics_terms import translated_terms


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
    import mathskill.preparation as preparation_mod

    def forbidden_extract(*_args, **_kwargs):
        raise AssertionError("Hot-path search must not re-run PDF/TeX extract() across corpus")

    monkeypatch.setattr(preparation_mod, "extract", forbidden_extract)
    monkeypatch.setattr(knowledge_mod, "run_in_workers", forbidden_extract)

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
    assert store.search("Jacobi-Anger") == []
    assert [paper["document_id"] for paper in store.stats()["set_aside"]] == ["paper-v1"]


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



def found(hits: list[dict]) -> list[str]:
    return [hit["document_id"] for hit in hits]


def test_chinese_question_finds_the_english_papers_about_it(tmp_path, monkeypatch):
    store = kb(tmp_path)
    papers = {
        "vortex-compton": "Nonlinear Compton scattering of a circularly polarized laser emits vortex photons "
        "that carry orbital angular momentum.",
        "wakefield": "Laser wakefield acceleration of electron bunches in an underdense plasma.",
        "birefringence": "We propose to measure vacuum birefringence with an x-ray probe.",
        "acoustics": "# Acoustic waves\n\nThe oscillatory integral is evaluated with the saddle point method "
        "and stationary phase.",
    }
    for name, text in papers.items():
        (store.project.root / f"{name}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{name}.md", name, doc_role="review")
    store.extract_method_cards()
    question = "NCS过程能不能产生涡旋光子"

    monkeypatch.setattr(sidecar, "_resolve_read_kbs", lambda _params: [("project", store.project, store)])
    searched = sidecar.handle_rpc("search", {"query": question})
    routed = sidecar.handle_rpc("route", {"query": question, "slots": [3, 1, 0]})
    inspired = sidecar.handle_rpc("route", {"query": "鞍点法计算振荡积分", "slots": [0, 0, 1]})

    assert found(searched["results"]) == ["vortex-compton"]
    assert found(routed["channels"]["channel_a_relevance"]) == ["vortex-compton"]
    assert found(routed["channels"]["channel_m_framework"]) == ["vortex-compton"]
    assert found(inspired["channels"]["channel_b_inspiration"]) == ["acoustics"]
    for result in (searched, routed):
        terms = {term["source"]: term["target"] for term in result["query_plan"]["translated_terms"]}
        assert "nonlinear Compton scattering" in terms["NCS"]
        assert "vortex photon" in terms["涡旋光子"]
        assert "光子" not in terms
    assert routed["query_plan"]["raw_query"] == question
    assert found(store.search("真空双折射")) == ["birefringence"]


@pytest.mark.parametrize(
    ("question", "sources"),
    [
        ("辐射反作用", ["辐射反作用"]),
        ("非线性布赖特–惠勒过程", ["非线性布赖特–惠勒"]),
        ("布莱特惠勒过程", ["布莱特惠勒"]),
        ("用 Volkov 态展开", ["Volkov 态"]),
        ("LCFA何时失效", ["LCFA", "失效"]),
        ("ANCS装置", []),
        ("radiation reaction and NCS", []),
    ],
)
def test_the_longest_known_term_is_translated(question, sources):
    assert [term["source"] for term in translated_terms(question)] == sources


def test_every_usual_name_of_a_term_finds_the_papers_about_it(tmp_path):
    store = kb(tmp_path)
    texts = {
        "The Landau-Lifshitz equation has no runaway solution.": ["朗道-利夫希茨方程", "朗道-栗弗席兹方程", "朗道利夫希兹"],
        "The Euler-Heisenberg term is small.": ["欧拉-海森堡", "海森堡-欧拉", "海森伯–欧拉"],
        "Foils emit bremsstrahlung.": ["轫致辐射", "韧致辐射"],
        "Three Stokes parameters are needed.": ["斯托克斯参数", "斯托克斯参量"],
        "Delbr\u00fcck scattering was seen in lead.": ["德尔布吕克散射"],
        "We solve the Schr\u00a8odinger equation.": ["薛定谔方程"],
        "Its coherence length is short.": ["相干长度"],
        "The formation length is long.": ["形成长度", "形成长度有多长"],
        "A resonance appears.": ["共振", "共振什么时候出现"],
        "Electrons feel the ponderomotive push.": ["质动力", "有质动力"],
        "Self-injection into the bubble": ["自注入", "空泡", "泡泡区"],
        "The Furry picture": ["弗里绘景", "福里绘景", "Furry 图像"],
        "The laser intensity is 5 GW.": ["激光强度", "激光光强"],
        "The yield of photons": ["光子产额"],
    }
    papers = {}
    for number, (text, questions) in enumerate(texts.items()):
        (store.project.root / f"{number}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{number}.md", f"paper-{number}", rebuild_index=False)
        papers |= dict.fromkeys(questions, f"paper-{number}")
    store.rebuild()

    assert {question: found(store.fts_search(question, 1)) for question in papers} == {
        question: [paper] for question, paper in papers.items()
    }


@pytest.mark.parametrize(
    ("question", "sources"),
    [
        ("增强场景的对比度", []),
        ("相对论性电子在国外场地的实验", ["电子", "实验"]),
        ("请把电子版发给我", []),
        ("把激光笔递给我", []),
        ("衰变分支比", []),
        ("并非线性关系", []),
        ("电磁波包括两个偏振", ["电磁波", "偏振"]),
        ("修正电子的质量", ["电子"]),
        ("电子束缚态", ["电子", "束缚态"]),
        ("光子可能散射", ["光子", "散射"]),
        ("来自旋转黑洞的辐射", ["黑洞", "辐射"]),
        ("成功率是多少", []),
        ("市场强劲", []),
        ("其中子系统的状态", []),
        # What a physicist writes with the same characters keeps its meaning.
        ("增强强场效应", ["强场"]),
        ("外加强场中的电子束", ["强场", "电子束"]),
        ("波包含时演化", ["波包", "含时", "演化"]),
        ("含时变分原理", ["含时", "变分"]),
        ("物质波动量", ["动量"]),
        ("共振动力学方程", ["共振", "动力学方程"]),
        ("其实验结果", ["实验"]),
    ],
)
def test_term_is_not_read_out_of_the_characters_of_everyday_words(question, sources):
    assert [term["source"] for term in translated_terms(question)] == sources


def test_everyday_words_hide_no_term_that_follows_another_term():
    chinese = [source for source in physics_terms._NAMES if not source.isascii()]
    # Only where an everyday word begins in the one and ends in the other can it hide either.
    across = {
        (end, start)
        for end in {source[-3:] for source in chinese}
        for start in {source[:3] for source in chinese}
        if any(word.start() < len(end) < word.end() for word in physics_terms._EVERYDAY.finditer(end + start))
    }
    hidden = [
        first + second
        for first in chinese
        for second in chinese
        if (first[-3:], second[:3]) in across
        and len(translated_terms(first + second)) < len(set(physics_terms._TERMS.findall(first + second)))
    ]
    assert not hidden


@pytest.mark.parametrize(
    ("question", "sources"),
    [
        ("激光强度对产生的光子数有什么影响", ["激光强度", "光子数"]),
        ("这个近似对产生的误差有多大", []),
        ("电子对磁场的响应", ["电子", "磁场"]),
        ("激光偏振对对产生的影响", ["激光", "偏振", "对产生"]),
        ("强场中对产生的阈值", ["强场", "对产生", "阈值"]),
        ("对产生的概率对场强的依赖", ["对产生", "概率", "场强"]),
        ("电子对的能谱对激光强度的依赖", ["电子对", "能谱", "激光强度"]),
        ("激光对电子对产生的影响", ["激光", "电子对产生"]),
    ],
)
def test_pair_is_not_read_out_of_a_preposition(question, sources):
    assert [term["source"] for term in translated_terms(question)] == sources


def test_paper_whose_references_answer_a_chinese_question_is_shown_with_its_own_best_page(tmp_path):
    store = kb(tmp_path)
    references = [f"[{n}] A. Author, Nonlinear Compton scattering of vortex photons, Phys. Rev. Lett. {n}, 1 (20{n})."
                  for n in range(10, 30)]  # fmt: skip
    for name, body in {
        "beams": ["Beams are produced by nonlinear scattering.", "A circularly polarized laser makes vortex photons."],
        "foils": ["Ion acceleration", "Thin foils are driven by a laser."],
    }.items():
        make_pdf(store.project.root / f"{name}.pdf", [*([line] for line in body), references])
        store.ingest(store.project.root / f"{name}.pdf", name)

    hits = store.route_search("圆偏振激光的NCS产生涡旋光子吗", slots=(3, 0, 0))["channels"]["channel_a_relevance"]

    assert [(hit["document_id"], hit["page_index_1based"]) for hit in hits] == [("beams", 2)]


def test_paper_that_cites_a_subject_is_not_shown_for_half_of_its_name(tmp_path):
    store = kb(tmp_path)
    references = [f"[{n}] A. Author, Attosecond pulses, Phys. Rev. Lett. {n}, 1 (20{n})." for n in range(10, 30)]
    make_pdf(store.project.root / "foils.pdf", [["Thin foils are driven by a laser pulse."], references])
    store.ingest(store.project.root / "foils.pdf", "foils")

    assert store.fts_search("阿秒脉冲") == []
    assert store.route_search("阿秒脉冲")["channels"]["channel_a_relevance"] == []


def test_references_and_acknowledgements_are_no_reason_to_list_a_paper(tmp_path):
    store = kb(tmp_path)
    references = [
        f"[{n}] A. Author, Vacuum birefringence, Phys. Rev. Lett. {n}, 10{n} (20{n})." for n in range(10, 30)
    ]
    make_pdf(
        store.project.root / "other.pdf",
        [
            ["Ion acceleration", "Thin foils are driven by a laser pulse."],
            ["The spectrum has a peak.", "ACKNOWLEDGMENTS", "We thank the vacuum birefringence group."],
            ["The cutoff grows with intensity.", "REFERENCES", *references[:4]],
            references,
        ],
    )
    make_pdf(
        store.project.root / "birefringence.pdf",
        [["Vacuum birefringence", "The probe becomes elliptic."], ["ACKNOWLEDGMENTS", "We thank a group."]],
    )
    for name in ("other", "birefringence"):
        store.ingest(store.project.root / f"{name}.pdf", name)
        store.extract_method_cards(name)

    assert found(store.fts_search("vacuum birefringence")) == ["birefringence"]
    routed = store.route_search("vacuum birefringence", slots=(5, 5, 5))
    assert found(routed["channels"]["channel_a_relevance"]) == ["birefringence"]
    # A search inside one paper, or for the exact words, still reads all of it.
    assert len(store.fts_search("vacuum birefringence", document_id="other")) == 3
    assert "other" in found(store.search("vacuum birefringence"))


def test_one_weak_word_in_common_is_no_match(tmp_path):
    store = kb(tmp_path)
    for name, text in {
        "cooking": "番茄的概率论以及对盐的讨论。",
        "electron": "The electron density of the lamp is low.",
        "spin": "The spin of the electron precesses.",
        "lamp": "The lamp has a filament.",
        "salt": "Salt dissolves.",
    }.items():
        (store.project.root / f"{name}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{name}.md", name, doc_role="textbook", rebuild_index=False)
    store.rebuild()
    store.extract_method_cards()

    assert found(store.fts_search("电子的自旋进动以及对称性")) == ["spin"]
    assert store.fts_search("the decay of the muon") == []
    # A word that is all there is to the question counts.
    assert set(found(store.fts_search("electron"))) == {"electron", "spin"}


@pytest.mark.parametrize(
    ("question", "paper"),
    [
        # 过程 says more, but no English paper could share it, and a rate does not tell of what it is.
        ("Breit-Wheeler 产生率", "breit-wheeler"),
        ("布莱特-惠勒过程", "breit-wheeler"),
        ("布莱特-惠勒过程在什么条件下重要", "breit-wheeler"),
        ("BMT 方程", "bmt"),
        ("激光", "laser"),
        ("激光参数", "laser"),
        # An abbreviation typed in capitals tells the subject however short it is.
        ("OAM beam", "oam"),
    ],
)
def test_question_that_names_one_thing_finds_the_pages_about_it(tmp_path, question, paper):
    store = kb(tmp_path)
    for name, text in {
        "breit-wheeler": "# Breit-Wheeler process\n\nTwo gamma quanta make a pair.",
        "bmt": "# BMT equation\n\nIt holds for a slowly varying field.",
        "laser": "# Laser systems\n\nThe facility has ten beams.",
        "oam": "# Light with OAM\n\nThe wave front is a helix.",
        "lamp": "# Lamps\n\nThe lamp has a filament.",
    }.items():
        (store.project.root / f"{name}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{name}.md", name, doc_role="review", rebuild_index=False)
    store.rebuild()
    store.extract_method_cards()

    channels = store.route_search(question, slots=(3, 3, 0))["channels"]

    assert found(store.fts_search(question)) == [paper]
    assert found(channels["channel_a_relevance"]) == [paper]
    assert found(channels["channel_m_framework"]) == [paper]


@pytest.mark.parametrize(
    ("question", "paper"),
    [
        (r"J_n(z)", "bessel"),
        (r"$K_{2/3}$", "macdonald"),
        (r"E^2 - B^2", "invariant"),
        (r"a_0 \gg 1", "strong"),
        (r"a_0 >> 1 怎么处理", "strong"),
        (r"\chi_e \gtrsim 1", "recoil"),
        (r"χ_e", "recoil"),
        (r"chi_e > 1 时的辐射", "recoil"),
        (r"\frac{dP}{d\omega}", "rate"),
        (r"dP/domega", "rate"),
        (r"10^{22} W/cm^2", "facility"),
    ],
)
def test_formula_finds_the_pages_that_print_it(tmp_path, question, paper):
    store = kb(tmp_path)
    for name, text in {
        "bessel": "The amplitude holds J\nn(z) and its derivative.",
        "macdonald": "At low energy the spectrum is K2/3(ξ).",
        "invariant": "A plane wave has E2 −B2 = 0.",
        "strong": "The harmonics merge when a0 ≫1.",
        "recoil": "The recoil of the radiation is large for χe ≳1.",
        "rate": "The rate dP/dω falls.",
        "facility": "The focus reaches 1022 W/cm2.",
        # A page of tables has the same letters and numbers, which is all that the index knows of a formula.
        "table": "J n z K 2 3 E B a 0 1 e dP d 10 22 W cm 2 radiation.",
    }.items():
        (store.project.root / f"{name}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{name}.md", name, rebuild_index=False)
    store.rebuild()

    assert found(store.fts_search(question, 1)) == [paper]
    assert found(store.route_search(question)["channels"]["channel_a_relevance"])[0] == paper


@pytest.mark.parametrize(
    "sentence",
    [
        "把 PDF 发给我",
        "OK，继续",
        "把刚才的公式写成 LaTeX",
        "电子秤怎么校准",
        "今天的实验结果怎么样",
        "这个 model 怎么用",
        "What is the result?",
        "Can you explain this again please?",
        "把阈值改成 0.1 再跑一次",
        "把 a_0 改成 5",
        "画一张能谱图",
    ],
)
def test_sentence_without_a_subject_finds_nothing(tmp_path, sentence):
    store = kb(tmp_path)
    (store.project.root / "note.md").write_text(
        "The PDF explains again that the result of the electron experiment is ok in this model. LaTeX made it. "
        "The threshold of the photon spectrum is 0.1 for a0 = 5.",
        encoding="utf-8",
    )
    store.ingest(store.project.root / "note.md", "note")

    assert store.fts_search(sentence) == []
    assert store.route_search(sentence)["channels"]["channel_a_relevance"] == []
    assert found(store.fts_search("electron")) == ["note"]


def test_search_does_not_read_the_pages_that_cannot_answer(tmp_path, monkeypatch):
    store = kb(tmp_path)
    text = "\n\n".join(f"The electron of run {n} moves." for n in range(200))
    (store.project.root / "runs.md").write_text(text, encoding="utf-8")
    store.ingest(store.project.root / "runs.md", "runs")
    read = []
    main_text = relevance.main_text
    monkeypatch.setattr(relevance, "main_text", lambda block: read.append(block) or main_text(block))

    assert store.fts_search("electron microscope") == []
    assert read == []
    assert len(store.fts_search("electron moves")) == 5


def test_library_without_papers_is_not_searched(tmp_path):
    empty, full = KnowledgeBase(Project.init(tmp_path / "empty")), kb(tmp_path)
    (full.project.root / "note.md").write_text("# Hankel transforms\n\nHankel transforms decouple it.\n", encoding="utf-8")
    full.ingest(full.project.root / "note.md", "note")
    roots = {"global_kb_root": str(empty.project.root), "project_root": str(full.project.root)}

    routed = sidecar.handle_rpc("route", {"query": "Hankel transforms", **roots})
    searched = sidecar.handle_rpc("search", {"query": "Hankel transforms", **roots})

    assert routed["query_plan"]["kb_scopes_searched"] == ["project"]
    assert set(found(routed["channels"]["channel_a_relevance"])) == set(found(searched["results"])) == {"note"}


def test_two_names_of_one_term_are_one_word_in_common(tmp_path):
    store = kb(tmp_path)
    for name, text in {
        "facility": "The experimental hall houses the experiment. An experiment needs experimental staff.",
        "fields": "An intense field is called a strong field when it changes the vacuum.",
    }.items():
        (store.project.root / f"{name}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"{name}.md", name, rebuild_index=False)
    store.rebuild()

    assert store.fts_search("今天的实验结果怎么样") == []
    assert store.route_search("今天的实验结果怎么样")["channels"]["channel_a_relevance"] == []
    assert found(store.fts_search("强场实验")) == ["fields"]


def test_framework_channel_holds_only_what_the_question_is_about(tmp_path):
    store = kb(tmp_path)
    (store.project.root / "crystals.md").write_text(
        "# Aligned crystals\n\nThis approximation is valid when the thickness is small.\n", encoding="utf-8"
    )
    store.ingest(store.project.root / "crystals.md", "crystals", doc_role="review")
    card = store.extract_method_cards()[0]
    store.save_method_card({**card, "card_id": "crystal-card", "validity_regime": "Thin targets"})

    unrelated = store.route_search("gravitational lensing of quasars")["channels"]
    related = store.route_search("thickness of aligned crystals")["channels"]

    assert unrelated["channel_m_framework"] == []
    assert "crystals" in found(related["channel_m_framework"])


def test_search_for_a_name_goes_on_past_the_pages_that_only_cite_it(tmp_path):
    store = kb(tmp_path)
    cited = [f"[{n}] A. Di Piazza and A. Di Piazza, Phys. Rev. Lett. {n}, 10{n} (20{n})." for n in range(10, 30)]
    make_pdf(store.project.root / "citing.pdf", [["Thin foils are driven by a laser pulse."], *[cited] * 90])
    store.ingest(store.project.root / "citing.pdf", "citing", rebuild_index=False)
    for n in range(12):
        text = f"Di Piazza derived result {n}. " + "The spectrum of the emitted light has a broad peak. " * 20
        (store.project.root / f"own-{n}.md").write_text(text, encoding="utf-8")
        store.ingest(store.project.root / f"own-{n}.md", f"own-{n}", rebuild_index=False)
    store.rebuild()

    few = store.fts_search("Di Piazza", 8)
    many = store.fts_search("Di Piazza", 30)

    assert len(few) == 8 and "citing" not in found(few)
    assert sorted(found(many)) == sorted(f"own-{n}" for n in range(12))
    assert found(many)[:8] == found(few)


def test_framework_channel_names_the_section_about_the_question_not_any_section_of_such_a_paper(tmp_path):
    store = kb(tmp_path)
    (store.project.root / "strategy.md").write_text(
        "# Accelerator strategy\n\nVortex electrons radiate in an intense laser, as the last chapter shows.\n\n"
        "# Insulation systems\n\nThe cryogenic components are tested for months.\n\n"
        "# 2 Pipes in 1+1 dimensions\n\nThe beam pipe is straight.\n\n"
        "# List of symbols\n\nThe vortex electron has the charge e, the intense laser the frequency omega.\n\n"
        "# Radiation of vortex electrons\n\nThe emitted photons carry orbital angular momentum.\n",
        encoding="utf-8",
    )
    store.ingest(store.project.root / "strategy.md", "strategy", doc_role="review")
    cards = {card["section_title"]: card for card in store.extract_method_cards()}

    def framework(question: str, name: str = "section_title") -> list[str]:
        found = store.route_search(question, slots=(0, 4, 0))["channels"]["channel_m_framework"]
        return [card[name] for card in found]

    assert framework("radiation of vortex electrons in an intense laser") == ["Radiation of vortex electrons"]
    assert framework("涡旋电子在强激光中的辐射") == ["Radiation of vortex electrons"]
    # What a section mentions in passing gives it no place, and then the channel has nothing to say.
    assert framework("frequency omega and charge") == []
    assert framework("求解 x^2 + 2x + 1 = 0") == []
    # A card that somebody wrote says in its fields what it is about.
    store.save_method_card(
        {
            **cards["Insulation systems"],
            "card_id": "written",
            "origin_kind": "ai_draft",
            "mathematical_form": "Heat load of the cryostat",
        }
    )
    assert framework("heat load of the cryostat", "card_id") == ["written"]


@pytest.mark.parametrize(
    "question, section",
    [
        ("沃尔科夫态", "Volkov solutions"),
        ("约化密度矩阵", "The reduced density matrix"),
        ("线性布赖特-惠勒过程", "Breit-Wheeler pair creation"),
        ("鞍点法", "Saddle points of the phase"),
        ("沟道辐射", "Channeling of positrons"),
        ("角分布", "Angular distributions"),
    ],
)
def test_framework_channel_is_not_misled_by_half_a_name_in_a_title(tmp_path, question, section):
    store = kb(tmp_path)
    beside = [
        "Exotic states",
        "A reduced model",
        "Density of matter",
        "Linear problems",
        "Method of simulating the interaction point",
        "Radiation force",
        "Angular momentum",
        "Distributions of money",
    ]
    text = "\n\n".join(f"# {title}\n\nThis chapter has its own subject.\n" for title in [*beside, section])
    (store.project.root / "handbook.md").write_text(text, encoding="utf-8")
    store.ingest(store.project.root / "handbook.md", "handbook", doc_role="textbook")
    store.extract_method_cards()

    cards = store.route_search(question, slots=(0, 4, 0))["channels"]["channel_m_framework"]

    assert [card["section_title"] for card in cards] == [section]
