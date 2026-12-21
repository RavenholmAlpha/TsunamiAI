from pathlib import Path
import json

import pytest

from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase


def kb(tmp_path):
    return KnowledgeBase(Project.init(tmp_path / "project"))


def test_ingest_immutable_snapshot_and_idempotence(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "note.md"
    source.write_text("# 第一章\n\nA_mu + B_mu = C_mu\n", encoding="utf-8")
    store = kb(tmp_path)
    first = store.ingest(source, "paper-v1", title="Paper")
    assert first["document_id"] == "paper-v1"
    assert first["block_count"] > 0
    assert len(store.list_documents()) == 1
    assert store.ingest(source, "paper-v1", title="Paper") == first
    source.write_text("# 第二章\nchanged", encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.ingest(source, "paper-v1")
    assert (store.project.root / "sources/paper-v1/note.md").read_text(encoding="utf-8").startswith("# 第一章")
    hits = store.search("A_mu")
    assert len(hits) == 1
    assert hits[0]["document_id"] == "paper-v1"
    assert hits[0]["relative_path"] == "sources/paper-v1/note.md"
    assert hits[0]["line_start"] == 3
    assert hits[0]["match_type"] == "lexical"
    assert hits[0]["source_locator_status"] == "available"
    assert hits[0]["transcription_status"] == "not_applicable"
    assert hits[0]["derivation_status"] == "not_assessed"


def test_tampering_blocks_search_and_rebuild_restores_index(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "x.txt"
    source.write_text("alpha beta gamma", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(source, "doc")
    original = store.search("alpha")[0]["block_id"]
    assert store.verify()["ok"]
    # The index can be rebuilt from the durable catalog without changing IDs.
    rebuilt = store.rebuild()
    assert rebuilt["ok"]
    assert store.search("alpha")[0]["block_id"] == original
    # A paper whose source was changed is set aside: it is not quoted, and a rebuild cannot bring it back.
    (store.project.root / "sources/doc/x.txt").write_text("changed", encoding="utf-8")
    assert not store.verify()["ok"]
    assert store.search("alpha") == []
    assert [(paper["document_id"], paper["file"]) for paper in store.rebuild()["set_aside"]] == [
        ("doc", "sources/doc/x.txt")
    ]
    assert store.search("alpha") == []


def test_tex_and_pdf_locations(tmp_path):
    from pypdf import PdfWriter
    store = kb(tmp_path)
    tex = store.project.root / "equation.tex"
    tex.write_text("\\section{Intro}\nText\n\\begin{equation}\nE=mc^2\\label{einstein}\n\\end{equation}\n", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(tex, "tex")
    hit = store.search("mc^2")[0]
    assert hit["line_start"] == 3
    assert hit["tex_label"] == "einstein"
    pdf = store.project.root / "blank.pdf"
    PdfWriter().add_blank_page(width=200, height=200)
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    with pdf.open("wb") as out:
        writer.write(out)
    doc = store.ingest(pdf, "pdf")
    assert doc["files"][0]["relative_path"] == "sources/pdf/blank.pdf"


def test_directory_intake_excludes_sidecars_and_rejects_whole_project(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "package"
    source.mkdir()
    (source / "main.tex").write_text("\\section{Hello}\nChinese 量子", encoding="utf-8")
    (source / "figure.png").write_bytes(b"image")
    (source / "main.tex_Zone.Identifier").write_bytes(b"sidecar")
    (source / "cache").mkdir()
    (source / "cache" / "other.tex").write_text("BAD")
    store = kb(tmp_path)
    doc = store.ingest(source, "pkg")
    names = {f["relative_path"] for f in doc["files"]}
    assert "sources/pkg/main.tex" in names
    assert "sources/pkg/figure.png" in names
    assert not any("Zone.Identifier" in n or "cache/" in n for n in names)
    assert store.search("量子")[0]["document_id"] == "pkg"
    with pytest.raises(MathSkillError):
        store.ingest(tmp_path, "whole-project")


def test_symlink_outside_rejected(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "package"
    source.mkdir()
    (source / "main.txt").write_text("valid")
    external = tmp_path / "external.txt"
    external.write_text("private")
    try:
        (source / "linked.txt").symlink_to(external)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    with pytest.raises(MathSkillError):
        kb(tmp_path).ingest(source, "pkg")


def test_real_vector_profiles_dimension_and_filter(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "x.txt"
    source.write_text("alpha", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(source, "a")
    block_id = store.search("alpha")[0]["block_id"]
    profile = {"profile_id": "manual-2d", "provider": "manual", "model": "test-vectors", "revision": "1", "dimension": 2, "dtype": "float32", "metric": "l2", "normalization": "none", "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    assert store.add_vectors(profile, [{"block_id": block_id, "vector": [1.0, 0.0]}])["count"] == 1
    hit = store.vector_search([1.0, 0.0], "manual-2d")[0]
    assert hit["block_id"] == block_id
    assert hit["match_type"] == "vector"
    assert hit["profile_id"] == "manual-2d"
    assert store.vector_search([1.0, 0.0], "manual-2d", document_id="else") == []
    with pytest.raises(MathSkillError):
        store.vector_search([1.0], "manual-2d")
    with pytest.raises(MathSkillError):
        store.add_vectors({**profile, "revision": "2"}, [{"block_id": block_id, "vector": [0, 1]}])

def test_catalog_tamper_cannot_be_rebuilt_as_verified_quote(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "quote.txt"
    source.write_text("original source quotation", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(source, "quote")
    catalog = store.project.root / "catalog/blocks/quote.jsonl"
    block = json.loads(catalog.read_text(encoding="utf-8").strip())
    block["text"] = "fabricated source quotation"
    catalog.write_text(json.dumps(block) + "\n", encoding="utf-8")
    assert not store.verify()["ok"]
    assert store.search("fabricated") == []
    # A rebuild reads the text again from the source, which is what it was.
    assert [fix["document_id"] for fix in store.rebuild()["repaired"]] == ["quote"]
    assert store.search("fabricated") == []
    assert store.search("original")[0]["text"] == "original source quotation"


def test_missing_lancedb_projection_detected_and_rebuilt(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "original.txt"
    source.write_text("unique psi_omega", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(source, "source")
    db = store._db()
    db.drop_table("blocks")
    assert not store.verify()["ok"]
    with pytest.raises(MathSkillError):
        store.search("psi_omega")
    assert store.rebuild()["ok"]
    assert store.search("psi_omega")[0]["line_start"] == 1

def test_rejects_source_directory_containing_snapshot_output(tmp_path):
    store = kb(tmp_path)
    original = store.project.root / "sources" / "old"
    original.mkdir(parents=True)
    (original / "x.txt").write_text("one", encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.ingest(store.project.root / "sources", "new")
    assert not (store.project.root / "sources/new").exists()


def test_vector_profiles_with_distinct_ids_cannot_share_index(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "x.txt"
    source.write_text("one", encoding="utf-8")
    store = kb(tmp_path)
    store.ingest(source, "one")
    block_id = store.search("one")[0]["block_id"]
    base = {"provider": "manual", "model": "test-vectors", "revision": "1", "dimension": 2,
            "dtype": "float32", "metric": "l2", "normalization": "none", "document_prefix": "",
            "query_prefix": "", "preprocessing_version": "1"}
    store.add_vectors({**base, "profile_id": "a-b"}, [{"block_id": block_id, "vector": [1, 0]}])
    store.add_vectors({**base, "profile_id": "a_b"}, [{"block_id": block_id, "vector": [0, 1]}])
    assert store.vector_search([1, 0], "a-b")[0]["distance"] == pytest.approx(0)
    assert store.vector_search([1, 0], "a_b")[0]["distance"] > 0


def test_rejects_outside_and_managed_input_paths(tmp_path):
    store = kb(tmp_path)
    outside = tmp_path / "external.txt"
    outside.write_text("secret", encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.ingest(outside, "outside")
    with pytest.raises(MathSkillError):
        store.ingest("../external.txt", "outside")
    source = store.project.root / "sources" / "old.txt"
    source.write_text("previous", encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.ingest(source, "other")


def test_vector_catalog_rebuild_and_stale_index_rejection(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "x.txt"
    source.write_text("alpha", encoding="utf-8")
    store.ingest(source, "one")
    block_id = store.search("alpha")[0]["block_id"]
    profile = {"profile_id": "p", "provider": "manual", "model": "manual", "revision": "1",
               "dimension": 2, "dtype": "float32", "metric": "l2", "normalization": "none",
               "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    store.add_vectors(profile, [{"block_id": block_id, "vector": [1, 0]}])
    assert (store.project.root / "catalog/vectors/p.jsonl").exists()
    store._db().drop_table(store._vector_table("p"))
    assert not store.verify()["ok"]
    with pytest.raises(MathSkillError):
        store.vector_search([1, 0], "p")
    store.rebuild()
    assert store.vector_search([1, 0], "p")[0]["block_id"] == block_id


def test_corrupt_block_index_fails_explicitly(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "x.txt"
    source.write_text("alpha", encoding="utf-8")
    store.ingest(source, "one")
    store._db().drop_table("blocks")
    with pytest.raises(MathSkillError):
        store.search("alpha")


def test_profile_can_be_registered_before_vectors(tmp_path):
    store = kb(tmp_path)
    profile = {"profile_id": "p", "provider": "manual", "model": "manual", "revision": "1",
               "dimension": 2, "dtype": "float32", "metric": "l2", "normalization": "none",
               "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    assert store.save_profile(profile) == profile
    assert store.get_profile("p") == profile
    assert store.verify()["ok"]
    assert store.rebuild()["ok"]
    with pytest.raises(MathSkillError):
        store.save_profile({**profile, "revision": "2"})

def test_rejects_source_directory_inside_snapshot_via_parent(tmp_path):
    store = kb(tmp_path)
    folder = store.project.root / "import"
    folder.mkdir()
    (folder / "x.txt").write_text("hello", encoding="utf-8")
    # A package whose tree contains the project output must not recurse into it.
    with pytest.raises(MathSkillError):
        store.ingest(store.project.root, "all")


def test_pdf_blank_cannot_invent_text_or_page_hit(tmp_path):
    from pypdf import PdfWriter
    store = kb(tmp_path)
    pdf = store.project.root / "blank.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    with pdf.open("wb") as out:
        writer.write(out)
    doc = store.ingest(pdf, "blank")
    assert doc["block_count"] == 0
    assert store.search("blank") == []

def test_pdf_text_page_anchor_and_unreviewed_status(tmp_path):
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, NameObject
    store = kb(tmp_path)
    pdf = store.project.root / "text.pdf"
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    # Minimal PDF text stream with built-in Helvetica; no raster OCR involved.
    from pypdf.generic import DictionaryObject
    font = writer._add_object(DictionaryObject({NameObject("/Type"): NameObject("/Font"),
                                             NameObject("/Subtype"): NameObject("/Type1"),
                                             NameObject("/BaseFont"): NameObject("/Helvetica")}))
    page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 20 100 Td (alpha PDF term) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(stream)
    with pdf.open("wb") as out:
        writer.write(out)
    store.ingest(pdf, "pdf-text")
    hit = store.search("alpha PDF")[0]
    assert hit["page_index_1based"] == 1
    assert hit["transcription_status"] == "unreviewed"


def test_directory_intake_rejects_windows_junction_to_external(tmp_path):
    import os
    import subprocess
    if os.name != "nt":
        pytest.skip("junctions only exist on Windows")
    store = kb(tmp_path)
    package = store.project.root / "package"
    package.mkdir()
    (package / "main.txt").write_text("safe", encoding="utf-8")
    external = tmp_path / "outside"
    external.mkdir()
    (external / "private.txt").write_text("secret", encoding="utf-8")
    junction = package / "joined"
    result = subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(external)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        pytest.skip("Windows junction creation unavailable")
    with pytest.raises(MathSkillError):
        store.ingest(package, "unsafe")

def test_single_file_junction_source_rejected(tmp_path):
    import os
    import subprocess
    if os.name != "nt":
        pytest.skip("junctions only exist on Windows")
    store = kb(tmp_path)
    external = tmp_path / "outside"
    external.mkdir()
    (external / "private.txt").write_text("secret", encoding="utf-8")
    junction = store.project.root / "linked"
    result = subprocess.run(["cmd", "/c", "mklink", "/J", str(junction), str(external)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        pytest.skip("Windows junction creation unavailable")
    with pytest.raises(MathSkillError):
        store.ingest(junction / "private.txt", "unsafe")

def test_snapshot_sources_are_not_writable_via_external_junction(tmp_path):
    import os
    import subprocess
    if os.name != "nt":
        pytest.skip("junctions only exist on Windows")
    store = kb(tmp_path)
    source = store.project.root / "safe.txt"
    source.write_text("safe", encoding="utf-8")
    external = tmp_path / "outside"
    external.mkdir()
    folder = store.project.root / "sources"
    folder.rmdir()
    result = subprocess.run(["cmd", "/c", "mklink", "/J", str(folder), str(external)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        pytest.skip("Windows junction creation unavailable")
    with pytest.raises(MathSkillError):
        store.ingest(source, "unsafe")
    assert not (external / "unsafe").exists()

def test_float32_vectors_roundtrip_without_false_stale_index(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "decimal.txt"
    source.write_text("decimal anchor", encoding="utf-8")
    store.ingest(source, "decimal")
    block_id = store.search("decimal anchor")[0]["block_id"]
    profile = {"profile_id": "decimal", "provider": "manual", "model": "test", "revision": "1",
               "dimension": 2, "dtype": "float32", "metric": "l2", "normalization": "none",
               "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    store.add_vectors(profile, [{"block_id": block_id, "vector": [0.123456789, 0.987654321]}])
    assert store.verify()["ok"]
    assert store.vector_search([0.123456789, 0.987654321], "decimal")[0]["block_id"] == block_id
    with pytest.raises(MathSkillError):
        store.add_vectors(profile, [{"block_id": block_id, "vector": [1e40, 0]}])


def test_catalog_document_file_symlink_outside_is_rejected(tmp_path):
    store = kb(tmp_path)
    external = tmp_path / "outside.json"
    external.write_text('{"title":"false"}', encoding="utf-8")
    linked = store.project.root / "catalog/documents/fake.json"
    try:
        linked.symlink_to(external)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    with pytest.raises(MathSkillError):
        store.list_documents()


def test_public_list_blocks_returns_verified_records(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "b.txt"
    source.write_text("abc", encoding="utf-8")
    store.ingest(source, "b")
    blocks = store.list_blocks("b")
    assert len(blocks) == 1
    assert blocks[0]["document_id"] == "b"
    assert store.list_blocks("other") == []

def test_rebuild_does_not_replace_the_vectors_by_one_of_an_unknown_block(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "one.txt"
    source.write_text("one", encoding="utf-8")
    store.ingest(source, "one")
    bid = store.search("one")[0]["block_id"]
    profile = {"profile_id": "p", "provider": "manual", "model": "test", "revision": "1",
               "dimension": 2, "dtype": "float32", "metric": "l2", "normalization": "none",
               "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    store.add_vectors(profile, [{"block_id": bid, "vector": [1.0, 0.0]}])
    before_blocks = store._db().open_table("blocks").to_arrow().to_pylist()
    before_vectors = store._db().open_table(store._vector_table("p")).to_arrow().to_pylist()
    catalog = store.project.root / "catalog/vectors/p.jsonl"
    catalog.write_text('{"block_id":"missing","document_id":"one","vector":[1,0]}\n', encoding="utf-8")
    assert store.rebuild()["repaired"] == [{"file": "catalog/vectors/p.jsonl"}]
    assert store._db().open_table("blocks").to_arrow().to_pylist() == before_blocks
    assert store._db().open_table(store._vector_table("p")).to_arrow().to_pylist() == before_vectors
    assert store.verify() == {"ok": True, "issues": []}


def test_multiword_lexical_and_matches_separated_terms(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "physics.txt"
    source.write_text("massless particles need a symmetry_factor for distinguishable final states", encoding="utf-8")
    store.ingest(source, "physics")
    hits = store.search("massless distinguishable symmetry_factor")
    assert len(hits) == 1
    assert hits[0]["match_type"] == "lexical"
    assert hits[0]["document_id"] == "physics"


def test_exact_phrase_ranked_ahead_of_and_fallback(tmp_path):
    store = kb(tmp_path)
    a = store.project.root / "a.txt"
    b = store.project.root / "b.txt"
    a.write_text("field in another system; magnetic energy", encoding="utf-8")
    b.write_text("magnetic field is exact", encoding="utf-8")
    store.ingest(a, "a")
    store.ingest(b, "b")
    assert [hit["document_id"] for hit in store.search("magnetic field")] == ["b", "a"]


def test_chinese_substring_and_math_identifier_remain_literal(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "zh.txt"
    source.write_text("考虑无质量极限以及 psi_omega 的假设", encoding="utf-8")
    store.ingest(source, "zh")
    assert len(store.search("无质量")) == 1
    assert len(store.search("psi_omega")) == 1
    assert store.search("psi omega") == []


def test_ingest_records_explicit_work_and_version_metadata(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "paper.txt"
    source.write_text("version two", encoding="utf-8")
    doc = store.ingest(source, "paper-v2", work_id="paper", version_label="v2",
                       relations=[{"type": "revision_of", "target_document_id": "paper-v1"}])
    assert doc["work_id"] == "paper"
    assert doc["version_label"] == "v2"
    assert doc["relations"] == [{"type": "revision_of", "target_document_id": "paper-v1"}]
    assert store.ingest(source, "paper-v2", work_id="paper", version_label="v2",
                        relations=[{"type": "revision_of", "target_document_id": "paper-v1"}]) == doc
    with pytest.raises(MathSkillError):
        store.ingest(source, "paper-v2", work_id="different")

def test_ingest_preserves_unrelated_orphan_block_catalog(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "new.txt"
    source.write_text("new", encoding="utf-8")
    orphan = store.project.root / "catalog/blocks/new.jsonl"
    orphan.write_text("existing user data\n", encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.ingest(source, "new")
    assert orphan.read_text(encoding="utf-8") == "existing user data\n"
    assert not (store.project.root / "sources/new").exists()


def test_tex_equation_with_blank_lines_remains_one_block(tmp_path):
    store = kb(tmp_path)
    tex = store.project.root / "math.tex"
    tex.write_text("\\begin{equation}\na = b\n\n+ c\n\\label{sum}\n\\end{equation}\n", encoding="utf-8")
    store.ingest(tex, "math")
    blocks = store.list_blocks("math")
    assert len(blocks) == 1
    assert blocks[0]["line_start"] == 1
    assert blocks[0]["line_end"] == 6
    assert blocks[0]["tex_label"] == "sum"


def test_tex_custom_bi_section_starts_heading_block(tmp_path):
    store = kb(tmp_path)
    tex = store.project.root / "sections.tex"
    tex.write_text("Preamble text\n\\BiSection{First}{第一}\nFirst paragraph.\n\\BiSection{Second}{第二}\nSecond paragraph.\n", encoding="utf-8")
    store.ingest(tex, "sections")
    blocks = store.list_blocks("sections")
    assert [b["line_start"] for b in blocks] == [1, 2, 4]
    assert blocks[1]["text"].startswith("\\BiSection{First}")

def test_repeat_ingest_rejects_changed_origin_and_title(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "draft.txt"
    source.write_text("draft", encoding="utf-8")
    store.ingest(source, "draft", title="Original", origin_kind="ai_draft")
    with pytest.raises(MathSkillError):
        store.ingest(source, "draft", title="Original", origin_kind="literature")
    with pytest.raises(MathSkillError):
        store.ingest(source, "draft", title="Retitled", origin_kind="ai_draft")


def test_unsupported_document_schema_and_extractor_version_rejected(tmp_path):
    store = kb(tmp_path)
    source = store.project.root / "paper.txt"
    source.write_text("paper", encoding="utf-8")
    store.ingest(source, "paper")
    document_path = store.project.root / "catalog/documents/paper.json"
    document = json.loads(document_path.read_text(encoding="utf-8"))
    assert document["extractor_version"] == "1.0"
    document["extractor_version"] = "future"
    document_path.write_text(json.dumps(document), encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.list_documents()
    document["extractor_version"] = "1.0"
    document["schema_version"] = 2
    document_path.write_text(json.dumps(document), encoding="utf-8")
    with pytest.raises(MathSkillError):
        store.list_documents()
