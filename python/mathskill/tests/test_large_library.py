"""Regressions for importing and using a library of many real-world papers."""

from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from random import Random

import pytest

from mathskill import core, knowledge, retrieval, sidecar, workers
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.sidecar import handle_rpc
from mathskill.workers import TaskControl


def library(tmp_path: Path) -> KnowledgeBase:
    return KnowledgeBase(Project.init(tmp_path / "kb"))


def write_pdf(path: Path, text: str, *, replace: dict[str, str] | None = None) -> None:
    """Write a one-page PDF whose ToUnicode map turns ASCII placeholders into other characters."""
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    page = writer.add_blank_page(width=400, height=200)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    if replace:
        rows = "\n".join(f"<{ord(src):02X}> <{ord(dst):04X}>" for src, dst in replace.items())
        cmap = DecodedStreamObject()
        cmap.set_data(
            (
                "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n"
                "1 begincodespacerange <00> <FF> endcodespacerange\n"
                f"{len(replace)} beginbfchar\n{rows}\nendbfchar\n"
                "endcmap end end"
            ).encode("ascii")
        )
        font[NameObject("/ToUnicode")] = writer._add_object(cmap)
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
    )
    stream = DecodedStreamObject()
    stream.set_data(f"BT /F1 12 Tf 20 100 Td ({text}) Tj ET".encode("ascii"))
    page[NameObject("/Contents")] = writer._add_object(stream)
    with path.open("wb") as out:
        writer.write(out)


@pytest.mark.parametrize("separator", ["\u2028", "\u2029", "\u0085"])
def test_unicode_line_separator_in_a_pdf_keeps_the_library_usable(tmp_path, separator):
    papers = tmp_path / "papers"
    papers.mkdir()
    (papers / "healthy.md").write_text("# Healthy\nHankel transforms of beams.", encoding="utf-8")
    write_pdf(papers / "separator.pdf", "Twisted photon~emission", replace={"~": separator})
    store = library(tmp_path)

    result = store.batch_ingest([str(papers)])

    assert (result["ingested_count"], result["failed"]) == (2, [])
    quoted = store.fts_search("twisted")[0]
    assert quoted["text"] == f"Twisted photon{separator}emission"
    assert store.fts_search("Hankel")[0]["document_id"] == "healthy"
    assert store.verify() == {"ok": True, "issues": []}


def test_pdf_whose_text_holds_half_of_a_character_is_imported_and_scanned(tmp_path):
    store = library(tmp_path)
    leads = store.root / "leads"
    leads.mkdir()
    # A font can map a glyph to one of the two UTF-16 units of a character such as a mathematical letter.
    write_pdf(leads / "half.pdf", "Twisted ~ photon emission in a strong laser field", replace={"~": "\ud835"})

    imported = store.batch_ingest([str(leads)])
    scanned = store.radar_scan(leads)

    assert (imported["ingested_count"], imported["failed"]) == (1, [])
    assert store.fts_search("twisted")[0]["text"] == "Twisted \ufffd photon emission in a strong laser field"
    assert (scanned["scanned_files"], scanned["failed"]) == (1, [])
    assert store.verify() == {"ok": True, "issues": []}


def read_as_the_first_release(path: Path) -> list:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


@pytest.mark.parametrize("separator", ["\u2028", "\u2029", "\u0085"])
def test_first_release_can_still_read_a_library_with_a_unicode_line_separator(tmp_path, separator):
    store = library(tmp_path)
    leads = store.root / "leads"
    leads.mkdir()
    write_pdf(leads / "separator.pdf", "Twisted photon~emission in a strong laser field", replace={"~": separator})

    store.batch_ingest([str(leads)])
    store.radar_scan(leads)

    files = sorted((store.root / "catalog").rglob("*.jsonl"))
    records = {path.parent.name: read_as_the_first_release(path) for path in files}
    assert records == {path.parent.name: core.read_jsonl(path) for path in files}
    assert separator in records["blocks"][0]["text"]
    assert separator in records["radar"][0]["envelope_excerpt"] + records["method-cards"][0]["mathematical_form"]

    # A kernel between the first release and this one stored the separators as they are.
    blocks = store.root / "catalog/blocks/separator.jsonl"
    blocks.write_text(json.dumps(records["blocks"][0], ensure_ascii=False) + "\n", encoding="utf-8")
    assert KnowledgeBase(Project(store.root)).fts_search("twisted")[0]["text"] == records["blocks"][0]["text"]


def test_import_says_what_became_of_empty_files_copies_and_other_types(tmp_path):
    papers = tmp_path / "papers"
    (papers / "figures").mkdir(parents=True)
    (papers / "a.md").write_text("# Volkov states\nIn a plane wave.", encoding="utf-8")
    (papers / "b.md").write_text("# Volkov states\nIn a plane wave.", encoding="utf-8")
    for name in ("empty.pdf", "empty.txt"):
        (papers / name).write_bytes(b"")
    (papers / "blank.txt").write_bytes(b" \r\n\t\n")
    (papers / "only a byte order mark.md").write_bytes(b"\xef\xbb\xbf")
    for name in ("notes.docx", "scan.djvu", "figures/book.DJVU", "README", ".DS_Store", "figures/.hidden.docx"):
        (papers / name).write_bytes(b"x")
    if os.name != "nt":
        (papers / "link.md").symlink_to(papers / "a.md")
    links = [] if os.name == "nt" else [{"kind": "symlink", "count": 1}]
    store = library(tmp_path)

    first = sidecar.handle_rpc("batch_ingest", {"project_root": str(store.project.root), "sources": [str(papers)]})
    again = store.batch_ingest([str(papers)])

    assert [Path(paper["source"]).name for paper in first["ingested"]] == ["a.md"]
    assert first["duplicates"] == [
        {"source": str(papers / "b.md"), "document_id": "a", "duplicate_of": str(papers / "a.md")}
    ]
    assert (first["duplicate_count"], first["skipped_count"], first["skipped"]) == (1, 0, [])
    assert sorted((Path(file["source"]).name, file["error"]) for file in first["failed"]) == [
        ("blank.txt", "The file is empty"),
        ("empty.pdf", "The file is empty"),
        ("empty.txt", "The file is empty"),
        ("only a byte order mark.md", "The file is empty"),
    ]
    assert first["left_out"] == [
        {"kind": ".djvu", "count": 2},
        {"kind": "", "count": 1},
        {"kind": ".docx", "count": 1},
        *links,
    ]
    assert first["left_out_count"] == 4 + len(links)
    # Now both files are in the library, as one paper.
    assert (again["ingested_count"], again["skipped_count"], again["duplicate_count"]) == (0, 2, 0)


@pytest.mark.skipif(os.name == "nt", reason="Windows cannot create these filenames")
@pytest.mark.parametrize("name", ["Vortex photons: a review.md", "alpha\\beta decay.md"])
def test_filename_windows_forbids_keeps_the_library_usable(tmp_path, name):
    papers = tmp_path / "papers"
    papers.mkdir()
    (papers / "healthy.md").write_text("# Healthy\nHankel transforms of beams.", encoding="utf-8")
    (papers / name).write_text("# Odd name\nVortex decay rates.", encoding="utf-8")
    store = library(tmp_path)

    result = store.batch_ingest([str(papers)])

    assert (result["ingested_count"], result["failed"]) == (2, [])
    hit = store.fts_search("vortex decay")[0]
    assert hit["title"] == Path(name).stem
    assert store.project.path(hit["relative_path"], must_exist=True).is_file()
    assert store.verify() == {"ok": True, "issues": []}
    assert store.batch_ingest([str(papers)])["skipped_count"] == 2


@pytest.mark.skipif(os.name == "nt", reason="Windows cannot create these filenames")
def test_renamed_snapshot_files_stay_distinct_and_repeatable(tmp_path):
    store = library(tmp_path)
    package = store.project.root / "package"
    package.mkdir()
    (package / "part: one.md").write_text("colon part", encoding="utf-8")
    (package / "part_ one.md").write_text("underscore part", encoding="utf-8")

    document = store.ingest(package, "package")

    assert len({f["relative_path"] for f in document["files"]}) == 2
    assert {h["text"] for h in store.fts_search("part")} == {"colon part", "underscore part"}
    assert store.ingest(package, "package") == document


def test_damaged_document_is_named_and_stops_neither_import_nor_search(tmp_path):
    papers = tmp_path / "papers"
    papers.mkdir()
    for name in ("alpha", "beta", "gamma"):
        (papers / f"{name}.md").write_text(f"# {name}\n{name} text", encoding="utf-8")
    store = library(tmp_path)
    store.batch_ingest([str(papers)])
    (store.project.root / "sources/beta/beta.md").write_text("changed on disk", encoding="utf-8")
    (papers / "delta.md").write_text("# delta\ndelta text", encoding="utf-8")

    result = store.batch_ingest([str(papers)])

    # The copy of the damaged paper that the user still has brings it back under its own name.
    assert {d["document_id"] for d in result["ingested"]} == {"delta"}
    assert (result["skipped_count"], result["failed"]) == (3, [])
    assert store.fts_search("alpha")[0]["document_id"] == "alpha"
    assert {hit["document_id"] for hit in store.fts_search("beta")} == {"beta"}
    assert store.stats()["set_aside"] == []
    assert (store.project.root / "sources/beta/beta.md").read_text(encoding="utf-8") == "# beta\nbeta text"


def test_unreadable_new_document_is_reported_without_blocking_the_batch(tmp_path, monkeypatch):
    papers = tmp_path / "papers"
    papers.mkdir()
    for name in ("alpha", "broken", "gamma"):
        (papers / f"{name}.md").write_text(f"# {name}\n{name} text", encoding="utf-8")
    store = library(tmp_path)
    read_back = store._blocks_match
    monkeypatch.setattr(
        store,
        "_blocks_match",
        lambda document, blocks: document["document_id"] != "broken" and read_back(document, blocks),
    )

    result = store.batch_ingest([str(papers)])

    assert {d["document_id"] for d in result["ingested"]} == {"alpha", "gamma"}
    assert [Path(f["source"]).name for f in result["failed"]] == ["broken.md"]
    assert {d["document_id"] for d in store.list_documents()} == {"alpha", "gamma"}
    assert store.fts_search("gamma")[0]["document_id"] == "gamma"


def test_source_named_through_a_linked_project_path_is_inside_the_project(tmp_path):
    store = library(tmp_path)
    (store.project.root / "paper.md").write_text("# Linked\nlinked folder text", encoding="utf-8")
    link = tmp_path / "link"
    try:
        link.symlink_to(store.project.root, target_is_directory=True)
    except OSError:
        pytest.skip("Symlink creation unavailable on this Windows account")

    document = store.ingest(link / "paper.md", "paper")

    assert document["files"][0]["relative_path"] == "sources/paper/paper.md"
    outside = tmp_path / "outside.md"
    outside.write_text("outside", encoding="utf-8")
    with pytest.raises(MathSkillError, match="outside project"):
        store.ingest(outside, "outside")


# --- Importing many papers ---------------------------------------------------


def write_papers(folder: Path, count: int, prefix: str = "paper") -> Path:
    folder.mkdir(exist_ok=True)
    for number in range(count):
        (folder / f"{prefix}{number:03}.md").write_text(
            f"# {prefix} {number}\n\n## Hankel transform of beam {number}\n"
            f"Hankel transforms decouple the radial integral for beam {number}.\n",
            encoding="utf-8",
        )
    return folder


def test_batch_import_reports_progress_and_is_searchable_while_running(tmp_path, monkeypatch):
    monkeypatch.setattr(knowledge, "COMMIT_DOCUMENTS", 5)
    papers = write_papers(tmp_path / "papers", 20)
    store = library(tmp_path)
    updates: list[dict] = []
    searches: list[int] = []

    def on_progress(update: dict) -> None:
        updates.append(dict(update))
        if update["ingested"]:
            searches.append(len(store.fts_search("Hankel", limit=50)))

    result = store.batch_ingest([str(papers)], control=TaskControl(on_progress=on_progress))

    assert result["ingested_count"] == 20
    assert [u["done"] for u in updates] == sorted(u["done"] for u in updates)
    assert (updates[-1]["done"], updates[-1]["total"]) == (20, 20)
    assert searches[0] < 20 and all(searches)


def test_batch_import_leaves_the_same_index_as_a_full_rebuild(tmp_path, monkeypatch):
    monkeypatch.setattr(knowledge, "COMMIT_DOCUMENTS", 4)
    papers = write_papers(tmp_path / "papers", 18)
    store = library(tmp_path)
    store.batch_ingest([str(papers)])

    def ranking() -> list[tuple[float, str]]:
        # Equal scores have no defined order, so fetch every match and compare them by ID.
        hits = store.fts_search("radial beam 7", limit=100)
        return sorted((round(h["bm25_score"], 4), h["block_id"]) for h in hits)

    imported = ranking()
    assert store.verify() == {"ok": True, "issues": []}
    store.rebuild()
    assert imported == ranking()


def test_cancelled_batch_import_keeps_finished_papers_and_resumes(tmp_path, monkeypatch):
    monkeypatch.setattr(knowledge, "COMMIT_DOCUMENTS", 4)
    papers = write_papers(tmp_path / "papers", 24)
    store = library(tmp_path)
    updates: list[dict] = []

    stopped = store.batch_ingest(
        [str(papers)],
        control=TaskControl(
            on_progress=updates.append,
            should_stop=lambda: bool(updates) and updates[-1]["ingested"] >= 4,
        ),
    )

    assert stopped["cancelled"] is True
    assert 4 <= stopped["ingested_count"] < 24
    assert len(store.list_documents()) == stopped["ingested_count"]
    assert store.verify() == {"ok": True, "issues": []}

    resumed = store.batch_ingest([str(papers)])
    assert resumed["cancelled"] is False
    assert resumed["skipped_count"] == stopped["ingested_count"]
    assert resumed["ingested_count"] == 24 - stopped["ingested_count"]


BREAKING_WORKER = """
import io, json, os, sys, time
raw = sys.stdin.buffer.read()
if json.loads(raw)["document_id"] == "broken":
    {action}
sys.stdin = io.TextIOWrapper(io.BytesIO(raw))
from mathskill.preparation import main
raise SystemExit(main())
"""


@pytest.mark.parametrize(
    ("action", "reason"),
    [("os._exit(3)", "stopped unexpectedly"), ("time.sleep(120)", "took longer than")],
)
def test_source_that_breaks_its_extraction_process_fails_alone(tmp_path, monkeypatch, action, reason):
    papers = write_papers(tmp_path / "papers", 3)
    (papers / "broken.md").write_text("# Broken\nnever extracted", encoding="utf-8")
    worker = [sys.executable, "-c", BREAKING_WORKER.format(action=action)]
    monkeypatch.setattr(workers, "WORKER_COMMAND", worker)
    run_process = workers.run_process

    def run(command, *, input, timeout, **options):
        return run_process(command, input=input, timeout=2 if b'"broken"' in input else timeout, **options)

    monkeypatch.setattr(workers, "run_process", run)
    store = library(tmp_path)

    result = store.batch_ingest([str(papers)])

    assert result["ingested_count"] == 3
    assert [Path(f["source"]).name for f in result["failed"]] == ["broken.md"]
    assert reason in result["failed"][0]["error"]
    assert store.verify() == {"ok": True, "issues": []}


def test_import_killed_while_publishing_is_finished_by_the_next_use(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "old", 2, "old"))])
    new = write_papers(tmp_path / "new", 3, "new")

    class Killed(BaseException):
        """Not an Exception, so no clean-up handler runs: as if the process had died."""

    def die(*_args, **_kwargs):
        raise Killed

    with monkeypatch.context() as patch:
        patch.setattr(store, "_append_rows", die)
        with pytest.raises(Killed):
            store.batch_ingest([str(new)])

    reopened = KnowledgeBase(Project(store.root))
    assert len(reopened.fts_search("Hankel", limit=10)) >= 2
    assert reopened.verify() == {"ok": True, "issues": []}
    assert reopened.batch_ingest([str(new)])["failed"] == []
    assert len(reopened.list_documents()) == 5


# --- Using a large library ---------------------------------------------------


def count_reindexed_papers(monkeypatch) -> list[str]:
    """Record every stored paper whose index rows are computed again."""
    reindexed: list[str] = []
    build_rows = knowledge.block_index_rows

    def recorded(document, sections, blocks):
        reindexed.append(document["document_id"])
        return build_rows(document, sections, blocks)

    monkeypatch.setattr(knowledge, "block_index_rows", recorded)
    return reindexed


def test_saving_one_card_does_not_reindex_every_paper(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 30))])
    anchor = store.fts_search("beam 7")[0]
    reindexed = count_reindexed_papers(monkeypatch)

    store.save_method_card(
        {
            "card_id": "mc_zeppelin",
            "document_id": anchor["document_id"],
            "section_title": "Zeppelin identity",
            "mathematical_form": "zeppelin integral",
            "core_obstacle": "coupled radial variables",
            "transformation_effect": "decouples them",
            "context_domains": ["optics"],
            "math_branches": ["analysis"],
            "techniques": ["zeppelin_identity"],
            "anchor_block_ids": [anchor["block_id"]],
        }
    )

    assert reindexed == []
    monkeypatch.undo()
    assert store.verify() == {"ok": True, "issues": []}


def test_scanning_the_radar_does_not_reindex_every_paper(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 30))])
    leads = write_papers(store.project.root / "leads", 2, "lead")
    reindexed = count_reindexed_papers(monkeypatch)

    assert store.radar_scan(leads)["total_radar_entries"] == 2

    assert reindexed == []
    monkeypatch.undo()
    assert store.verify() == {"ok": True, "issues": []}


def test_adding_one_paper_does_not_reindex_every_paper(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 30))])
    extra = tmp_path / "extra.md"
    extra.write_text("# Extra\nZeppelin dynamics.", encoding="utf-8")
    reindexed = count_reindexed_papers(monkeypatch)

    store.ingest(extra, "extra", allow_external_source=True)

    assert reindexed == []
    assert store.fts_search("zeppelin")[0]["document_id"] == "extra"
    assert store.verify() == {"ok": True, "issues": []}


def test_listing_all_sections_checks_the_library_once(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 30))])
    checks: list[int] = []
    fingerprint = KnowledgeBase._compute_manifest_fingerprint
    monkeypatch.setattr(
        KnowledgeBase,
        "_compute_manifest_fingerprint",
        lambda self: (checks.append(1), fingerprint(self))[1],
    )

    response = handle_rpc("sections", {"global_kb_root": str(store.root), "scope": "global"})

    assert len(checks) <= 2
    assert len(response["conventions"]) == 30
    assert {s["document_id"] for s in response["sections"]} == set(response["conventions"])


def test_routing_does_not_tokenise_whole_papers_per_card(tmp_path, monkeypatch):
    papers = tmp_path / "papers"
    papers.mkdir()
    for number in range(6):
        sections = "\n\n".join(
            f"## Section {s}\nUsing the Hankel transform we decouple radial integral {s}. " + "filler words " * 400
            for s in range(8)
        )
        (papers / f"long{number}.md").write_text(f"# Long {number}\n\n{sections}\n", encoding="utf-8")
    store = library(tmp_path)
    store.batch_ingest([str(papers)])
    lengths: list[int] = []
    tokens = retrieval.token_set
    monkeypatch.setattr(retrieval, "token_set", lambda text: (lengths.append(len(text)), tokens(text))[1])

    routed = store.route_search("Hankel transform of a radial integral")

    assert routed["channels"]["channel_a_relevance"]
    assert max(lengths) < 5_000


def test_routing_accepts_a_paper_without_any_text(tmp_path):
    papers = write_papers(tmp_path / "papers", 2)
    write_pdf(papers / "scan.pdf", "")
    store = library(tmp_path)
    imported = store.batch_ingest([str(papers)])
    assert imported["failed"] == []
    assert [paper["block_count"] for paper in imported["ingested"] if paper["document_id"] == "scan"] == [0]
    store.extract_method_cards()

    assert store.route_search("Hankel transform")["channels"]["channel_a_relevance"]


@pytest.mark.parametrize(
    ("method", "key"), [("documents", "documents"), ("cards", "cards"), ("radar_list", "entries")]
)
def test_long_lists_are_delivered_in_pages(tmp_path, method, key):
    store = library(tmp_path)
    papers = write_papers(store.project.root / "papers", 12)
    store.batch_ingest([str(papers)])
    store.radar_scan(papers)
    params = {"global_kb_root": str(store.root)}

    everything = handle_rpc(method, params)
    first = handle_rpc(method, {**params, "limit": 5})
    rest = handle_rpc(method, {**params, "limit": 100, "offset": 5})

    assert len(everything[key]) >= 12
    assert len(first[key]) == 5
    assert first[key] + rest[key] == everything[key]
    assert first["total"] == rest["total"] == everything["total"] == len(everything[key])


@pytest.mark.parametrize(
    ("method", "key"), [("documents", "documents"), ("cards", "cards"), ("radar_list", "entries")]
)
def test_long_lists_can_be_searched(tmp_path, method, key):
    store = library(tmp_path)
    papers = write_papers(store.project.root / "papers", 6)
    # The file name is decomposed, as some Mac programs write it; people type the composed form.
    (papers / "Schro\u0308dinger wave.md").write_text(
        "# Schr\u00f6dinger wave\n\n## Schr\u00f6dinger wave equation\n"
        "The Laplace transform decouples the wave equation.\n",
        encoding="utf-8",
    )
    store.batch_ingest([str(papers)])
    store.radar_scan(papers)

    found = handle_rpc(method, {"global_kb_root": str(store.root), "query": "WAVE schr\u00f6dinger", "limit": 50})

    assert found["total"] == len(found[key]) >= 1
    assert all("wave" in json.dumps(item) for item in found[key])
    assert found["total"] < handle_rpc(method, {"global_kb_root": str(store.root)})["total"]


def test_sections_are_delivered_for_a_page_of_papers(tmp_path):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 12))])
    params = {"global_kb_root": str(store.root)}

    page = handle_rpc("sections", {**params, "limit": 5, "offset": 10})

    assert len(page["conventions"]) == 2
    assert {s["document_id"] for s in page["sections"]} == set(page["conventions"])
    assert page["total_documents"] == 12


def test_extracting_cards_from_the_whole_library_answers_with_a_sample(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 8))])
    monkeypatch.setattr(sidecar, "MAX_LISTED_CARDS", 3)

    extracted = handle_rpc("card_extract", {"global_kb_root": str(store.root)})

    assert extracted["cards_created"] >= 8
    assert len(extracted["cards"]) == 3


# --- Searching a large library ------------------------------------------------


def outside_index(store: KnowledgeBase) -> int:
    """Return how many rows of the block table its full-text index does not cover."""
    return store._db().open_table("blocks").index_stats("search_tokens_idx").num_unindexed_rows


def test_search_inside_one_paper_finds_every_match(tmp_path):
    words = "bessel harmonic vortex volkov dirac radiation spin momentum cross section".split()
    papers = tmp_path / "papers"
    papers.mkdir()
    random = Random(5)
    for number in range(40):
        blocks = [" ".join(random.choices(words, k=random.randint(4, 30))) for _ in range(30)]
        (papers / f"paper{number:02}.md").write_text("\n\n".join(blocks), encoding="utf-8")
    store = library(tmp_path)
    store.batch_ingest([str(papers)])

    for query in ("vortex bessel spin", "harmonic radiation in a volkov section"):
        everywhere = store.fts_search(query, limit=5000)
        for document_id in ("paper03", "paper17", "paper39"):
            expected = sorted(
                (round(h["bm25_score"], 4), h["block_id"]) for h in everywhere if h["document_id"] == document_id
            )
            found = store.fts_search(query, limit=100, document_id=document_id)
            assert sorted((round(h["bm25_score"], 4), h["block_id"]) for h in found) == expected
            assert store.fts_search(query, limit=3, document_id=document_id) == found[:3]


def test_import_merges_the_index_beside_other_requests(tmp_path, monkeypatch):
    store = library(tmp_path)
    exclusive = threading.local()
    merged_exclusively: list[bool] = []
    merge = store.refresh_search_index

    def run_exclusive(step):
        exclusive.active = True
        try:
            return step()
        finally:
            exclusive.active = False

    def recorded(*args):
        merged_exclusively.append(getattr(exclusive, "active", False))
        merge(*args)

    monkeypatch.setattr(store, "refresh_search_index", recorded)
    for name in ("first", "second"):
        papers = write_papers(tmp_path / name, 3, name)
        store.batch_ingest([str(papers)], control=TaskControl(run_exclusive=run_exclusive))

        assert outside_index(store) == 0

    assert merged_exclusively == [False, False]


def test_index_is_merged_only_when_papers_were_added(tmp_path):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 3))])
    version = store._db().open_table("blocks").version

    store.refresh_search_index()
    assert store._db().open_table("blocks").version == version

    store.ingest(write_papers(tmp_path / "more", 1, "more") / "more000.md", "more", allow_external_source=True)
    store.refresh_search_index(lambda: True)
    assert outside_index(store) > 0
    store.refresh_search_index()
    assert outside_index(store) == 0


def test_kernel_merges_the_index_after_answering(tmp_path):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 3))])
    params = {"global_kb_root": str(store.root), "scope": "global"}

    handle_rpc("ingest", {**params, "source": str(write_papers(tmp_path / "more", 1, "more") / "more000.md")})
    card = {"title": "Idea", "mathematical_form": "f", "core_obstacle": "o", "transformation_effect": "e"}
    handle_rpc("card_add", {**params, "card": card})

    sidecar._LIBRARY_TASKS.submit(lambda: None).result(timeout=20)
    assert outside_index(store) == 0
    assert store.verify() == {"ok": True, "issues": []}


def test_routing_reads_only_the_columns_it_needs(tmp_path, monkeypatch):
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", 5))])
    monkeypatch.setattr(store, "_table_rows", lambda *_: pytest.fail("read a whole table"))

    found = store._find_in_documents({"hankel", "missing"})

    assert found == {f"paper{number:03}": {"hankel"} for number in range(5)}
