"""A library must survive mistakes, interruptions and damage without losing anything stored."""

from __future__ import annotations

import errno
import io
import json
import os
from pathlib import Path
import shutil
import sys
import threading
import time
from types import SimpleNamespace

import pytest
from test_large_library import library, write_papers

from mathskill import core, knowledge, workers
from mathskill.compute import run_task
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.preparation import compute_block_id
from mathskill.reviews import add_review
from mathskill.script_runner import run_scientific_script
from mathskill.sidecar import handle_rpc

PROFILE = {
    "profile_id": "p1",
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
HEALTHY = {"ok": True, "issues": []}
needs_permissions = pytest.mark.skipif(
    os.name == "nt" or not hasattr(os, "geteuid") or os.geteuid() == 0, reason="needs POSIX permissions"
)


def library_with(tmp_path: Path, count: int) -> KnowledgeBase:
    store = library(tmp_path)
    store.batch_ingest([str(write_papers(tmp_path / "papers", count))])
    return store


def reopened(store: KnowledgeBase) -> KnowledgeBase:
    return KnowledgeBase(Project(store.root))


def card_of(store: KnowledgeBase, document_id: str, card_id: str, form: str = "integral") -> dict:
    anchor = next(b for b in store.list_blocks() if b["document_id"] == document_id)
    return {
        "card_id": card_id,
        "document_id": document_id,
        "section_title": "Curated",
        "mathematical_form": form,
        "core_obstacle": "coupling",
        "transformation_effect": "decouples",
        "context_domains": ["optics"],
        "math_branches": ["analysis"],
        "techniques": ["hankel"],
        "anchor_block_ids": [anchor["block_id"]],
    }


# --- Method cards that share an ID --------------------------------------------


def test_card_id_of_another_paper_is_refused_before_anything_is_written(tmp_path):
    store = library_with(tmp_path, 2)
    store.save_method_card(card_of(store, "paper000", "mc_wkb"))

    with pytest.raises(MathSkillError, match="mc_wkb.*paper000.*card_id"):
        store.save_method_card(card_of(store, "paper001", "mc_wkb"))

    assert store.verify() == HEALTHY
    assert [c["document_id"] for c in store.list_method_cards() if c["card_id"] == "mc_wkb"] == ["paper000"]
    assert store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])["ingested_count"] == 1


def test_refining_a_distilled_card_under_its_id_leaves_no_stray_note(tmp_path):
    store = library_with(tmp_path, 1)
    idea = {"card_id": "mc_idea", "title": "Idea", "core_obstacle": "o", "transformation_effect": "e"}
    first = store.save_distilled_card({**idea, "mathematical_form": "first form"})
    documents = [d["document_id"] for d in store.list_documents()]

    with pytest.raises(MathSkillError, match="mc_idea"):
        store.save_distilled_card({**idea, "mathematical_form": "refined form"})

    assert [d["document_id"] for d in store.list_documents()] == documents
    refined = store.save_distilled_card({**first, "mathematical_form": "refined form"})
    assert refined["document_id"] == first["document_id"]
    assert store.verify() == HEALTHY


@pytest.mark.parametrize("interrupted", [True, False])
def test_library_whose_papers_share_a_card_id_is_usable_again(tmp_path, interrupted):
    store = library_with(tmp_path, 2)
    store.save_method_card(card_of(store, "paper001", "mc_wkb", "the form on paper 1"))
    store.add_card_vectors(PROFILE, [{"card_id": "mc_wkb", "vector": [1.0, 0.0]}])
    # What an earlier version of the kernel left behind after accepting the ID a second time.
    duplicate = card_of(store, "paper000", "mc_wkb", "the form on paper 0")
    with (store.root / "catalog/method-cards/paper000.jsonl").open("a", encoding="utf-8") as cards:
        cards.write(json.dumps(duplicate) + "\n")
    store = reopened(store)
    if interrupted:
        store._mark_unfinished_write()
    else:
        with pytest.raises(MathSkillError, match="rebuild.*mc_wkb"):
            store.fts_search("Hankel")
        store.rebuild()

    assert store.fts_search("Hankel")
    curated = {c["document_id"]: c for c in store.list_method_cards() if c["section_title"] == "Curated"}
    assert curated["paper001"]["card_id"] == "mc_wkb"
    assert curated["paper000"]["card_id"].startswith("mc_wkb-")
    assert curated["paper000"]["mathematical_form"] == "the form on paper 0"
    assert store.verify() == HEALTHY
    assert store.rebuild()["ok"]
    store.save_method_card({**curated["paper000"], "mathematical_form": "changed"})
    assert store.verify() == HEALTHY


def test_separating_shared_card_ids_is_finished_after_a_crash(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)
    store.save_method_card(card_of(store, "paper000", "mc_wkb"))
    store._write_jsonl_atomic(store._card_file("paper001"), [card_of(store, "paper001", "mc_wkb")])

    write = KnowledgeBase._write_jsonl_atomic

    def write_and_crash(path, rows):
        write(path, rows)
        raise KeyboardInterrupt

    with monkeypatch.context() as patched:
        patched.setattr(KnowledgeBase, "_write_jsonl_atomic", staticmethod(write_and_crash))
        with pytest.raises(KeyboardInterrupt):
            store.rebuild()

    own_id = knowledge.own_card_id("mc_wkb", "paper001")
    assert {"mc_wkb", own_id} <= {c["card_id"] for c in reopened(store).list_method_cards()}
    assert reopened(store).verify() == HEALTHY


def test_promoting_papers_whose_cards_share_an_id_keeps_both_cards(tmp_path):
    store = library(tmp_path)
    promoted = []
    for name in ("one", "two"):
        project = KnowledgeBase(Project.init(tmp_path / name))
        project.batch_ingest([str(write_papers(tmp_path / f"{name}-papers", 1, name))])
        project.save_method_card(card_of(project, f"{name}000", "mc_wkb", f"form {name}"))
        promoted.append(
            handle_rpc(
                "promote_doc_to_global",
                {"project_root": str(project.root), "global_kb_root": str(store.root), "document_id": f"{name}000"},
            )
        )

    assert [p["migrated_ai_cards"] for p in promoted] == [1, 1]
    forms = {c["mathematical_form"]: c["card_id"] for c in store.list_method_cards() if c["origin_kind"] == "ai_draft"}
    assert set(forms) == {"form one", "form two"} and len(set(forms.values())) == 2
    assert store.verify() == HEALTHY


# --- Tables LanceDB cannot list or open ---------------------------------------


def vectors_for(store: KnowledgeBase, kind: str, profile: dict = PROFILE) -> int:
    """Store a vector for everything of one kind and return how many there are."""
    if kind == "blocks":
        records = [{"block_id": b["block_id"], "vector": [1.0, 0.5]} for b in store.list_blocks()]
        return store.add_vectors(profile, records)["count"]
    if kind == "cards":
        records = [{"card_id": c["card_id"], "vector": [1.0, 0.5]} for c in store.list_method_cards()]
        return store.add_card_vectors(profile, records)["card_vectors"]
    records = [{"radar_id": r["radar_id"], "vector": [1.0, 0.5]} for r in store.list_radar()]
    return store.add_radar_vectors(profile, records)["radar_vectors"]


def test_many_vector_profiles_keep_their_vectors(tmp_path):
    store = library_with(tmp_path, 3)
    profiles = [{**PROFILE, "profile_id": f"profile{number}"} for number in range(5)]
    counts = {p["profile_id"]: (vectors_for(store, "blocks", p), vectors_for(store, "cards", p)) for p in profiles}
    block = store.list_blocks()[0]

    for profile in profiles:
        added = store.add_vectors(profile, [{"block_id": block["block_id"], "vector": [0.0, 1.0]}])
        assert added["count"] == counts[profile["profile_id"]][0]

    assert store.verify() == HEALTHY


def library_with_vectors(tmp_path: Path) -> KnowledgeBase:
    store = library_with(tmp_path, 3)
    store.radar_scan(write_papers(store.root / "leads", 2, "lead"))
    for kind in ("blocks", "cards", "radar"):
        vectors_for(store, kind)
    return store


def empty_newest_manifest(table: Path) -> None:
    # LanceDB 0.41+ also stores latest_version_hint.json in _versions/; target actual manifest files.
    newest = max((table / "_versions").glob("*.manifest"), key=lambda path: path.stat().st_mtime_ns)
    newest.write_bytes(b"")


def leave_half_created(table: Path) -> None:
    for path in (table / "_versions").iterdir():
        path.unlink()


@pytest.mark.parametrize("damage", [empty_newest_manifest, leave_half_created])
@pytest.mark.parametrize("prefix", ["blocks", "method_cards", "radar.", "vectors_", "card_vectors_", "radar_vectors_"])
def test_table_that_cannot_be_opened_is_rebuilt(tmp_path, prefix, damage):
    store = library_with_vectors(tmp_path)
    table = next(path for path in (store.root / "data/lancedb").iterdir() if path.name.startswith(prefix))
    damage(table)
    store = reopened(store)

    assert not store.verify()["ok"]
    with pytest.raises(MathSkillError, match="rebuild"):
        store.fts_search("Hankel")
    store.rebuild()

    assert store.verify() == HEALTHY
    assert store.fts_search("Hankel")
    assert store.vector_search([1.0, 0.5], "p1", limit=50)
    assert store._fast_manifest_matches()


@pytest.mark.parametrize("kind", ["blocks", "cards", "radar"])
def test_vector_table_of_an_unfinished_profile_does_not_stay_in_the_way(tmp_path, kind):
    """The kernel can die while LanceDB creates the first table of a profile."""
    store = library_with(tmp_path, 2)
    store.radar_scan(write_papers(store.root / "leads", 2, "lead"))
    vectors_for(store, kind)
    table = next(path for path in (store.root / "data/lancedb").iterdir() if "vectors_" in path.name)
    leave_half_created(table)
    for path in (store.root / "catalog").rglob("p1.*"):
        path.unlink()
    store._mark_unfinished_write()
    store = reopened(store)

    assert store.fts_search("Hankel")
    assert store._fast_manifest_matches()
    vectors_for(store, kind)
    assert store.verify() == HEALTHY


def test_search_index_that_cannot_be_read_is_reported_by_a_check(tmp_path):
    store = library_with(tmp_path, 3)
    for path in (store.root / "data/lancedb/blocks.lance/_indices").rglob("*.lance"):
        path.unlink()
    store = reopened(store)

    report = store.verify()

    assert not report["ok"] and "blocks" in " ".join(report["issues"])
    store.rebuild()
    assert store.verify() == HEALTHY
    assert store.fts_search("Hankel")


def test_radar_vectors_follow_the_radar(tmp_path):
    store = library_with(tmp_path, 1)
    leads = write_papers(store.root / "leads", 3, "lead")
    store.radar_scan(leads)
    vectors_for(store, "radar")
    (leads / "lead001.md").write_text("# New version\n\nAiry functions.", encoding="utf-8")

    store.radar_scan(leads)

    assert store.verify() == HEALTHY
    assert store.rebuild()["ok"]
    assert vectors_for(store, "radar") == 3


def test_changed_card_loses_the_vector_of_its_old_text(tmp_path):
    store = library_with(tmp_path, 1)
    card = store.save_method_card(card_of(store, "paper000", "mc_mine"))
    stored = vectors_for(store, "cards")

    store.save_method_card(card)
    assert store.stored_vector_ids("p1", "cards") >= {"mc_mine"}
    store.save_method_card({**card, "mathematical_form": "another form"})

    assert len(store.stored_vector_ids("p1", "cards")) == stored - 1
    assert "mc_mine" not in store.stored_vector_ids("p1", "cards")
    assert store.verify() == HEALTHY


class Killed(BaseException):
    """Not an Exception, so no clean-up handler runs: as if the process had died."""


def test_card_changed_by_a_write_that_was_cut_short_does_not_keep_the_vector_of_its_old_text(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    card = store.save_method_card(card_of(store, "paper000", "mc_mine"))
    vectors_for(store, "cards")

    def die(*_args):
        raise Killed

    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_write_projection", die)  # right after the card is written
        with pytest.raises(Killed):
            store.save_method_card({**card, "mathematical_form": "another form"})
    store = reopened(store)

    assert [c["mathematical_form"] for c in store.list_method_cards() if c["card_id"] == "mc_mine"] == ["another form"]
    assert "mc_mine" not in store.stored_vector_ids("p1", "cards")
    assert store.verify() == HEALTHY


# --- One damaged file ----------------------------------------------------------


def cut_in_half(path: Path) -> None:
    content = path.read_bytes()
    path.write_bytes(content[: len(content) // 2])


def cut_last_line(path: Path) -> None:
    *lines, last = path.read_bytes().splitlines(keepends=True)
    path.write_bytes(b"".join(lines) + last[: len(last) // 2])


def replace_with_a_folder(path: Path) -> None:
    path.unlink()
    path.mkdir()


def copy_as_the_finder_does(path: Path) -> None:
    path.with_name(f"{path.stem} 2{path.suffix}").write_bytes(path.read_bytes())


def give_a_name_with_a_colon(source: Path) -> None:
    """Store a paper the way the first release did, under a name this one cannot address."""
    renamed = source.rename(source.with_name("paper:001.md"))
    record = source.parents[2] / "catalog/documents/paper001.json"
    record.write_text(record.read_text(encoding="utf-8").replace(source.name, renamed.name), encoding="utf-8")


def delete_beside_a_copy_of_the_source(record: Path) -> None:
    copy_as_the_finder_does(record.parents[2] / "sources/paper001/paper001.md")
    record.unlink()


PAPER_DAMAGE = {
    "blocks cut": ("catalog/blocks/paper001.jsonl", cut_in_half, "repaired"),
    "blocks gone": ("catalog/blocks/paper001.jsonl", Path.unlink, "repaired"),
    "record cut": ("catalog/documents/paper001.json", cut_in_half, "repaired"),
    "record gone": ("catalog/documents/paper001.json", Path.unlink, "repaired"),
    "record a folder": ("catalog/documents/paper001.json", replace_with_a_folder, "repaired"),
    "record gone, source copied": ("catalog/documents/paper001.json", delete_beside_a_copy_of_the_source, "repaired"),
    "blocks a folder": ("catalog/blocks/paper001.jsonl", replace_with_a_folder, "repaired"),
    "source gone": ("sources/paper001/paper001.md", Path.unlink, "brought back by an import"),
    "source changed": ("sources/paper001/paper001.md", cut_in_half, "brought back by an import"),
    "name with a colon": pytest.param(
        "sources/paper001/paper001.md",
        give_a_name_with_a_colon,
        "replaced by an import",
        marks=pytest.mark.skipif(os.name == "nt", reason="Windows filenames cannot contain a colon"),
    ),
}


@pytest.mark.parametrize(("damaged", "damage", "outcome"), PAPER_DAMAGE.values(), ids=PAPER_DAMAGE)
def test_damaged_paper_is_set_aside_and_named_while_the_rest_keeps_working(tmp_path, damaged, damage, outcome):
    store = library_with_vectors(tmp_path)
    vectors = len(store.stored_vector_ids("p1", "blocks"))
    record = core.read_json(store.root / "catalog/documents/paper001.json")
    damage(store.root / damaged)
    store = reopened(store)
    named = "sources/paper001/paper:001.md" if damage is give_a_name_with_a_colon else damaged

    assert {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)} == {"paper000", "paper002"}
    assert store.route_search("Hankel transform")["channels"]["channel_a_relevance"]
    assert store.vector_search([1.0, 0.5], "p1", limit=50)
    assert len(store.list_radar()) == 2
    stats = store.stats()
    assert (stats["documents"], stats["set_aside_count"], stats["method_cards"] > 0) == (2, 1, True)
    assert [(paper["document_id"], paper["file"]) for paper in stats["set_aside"]] == [("paper001", named)]
    report = store.verify()
    assert not report["ok"] and "paper001" in report["issues"][0] and named in report["issues"][0]
    more = store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])
    assert (more["ingested_count"], more["failed"]) == (1, [])

    rebuilt = store.rebuild()

    assert rebuilt["ok"]
    if outcome == "repaired":
        assert [(fix["document_id"], fix["file"]) for fix in rebuilt["repaired"]] == [("paper001", damaged)]
        assert rebuilt["set_aside"] == []
        assert store.verify() == HEALTHY
        assert len({hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}) == 4
        restored = core.read_json(store.root / "catalog/documents/paper001.json")
        assert {**restored, "registered_at": None} == {**record, "registered_at": None}
        assert len(store.stored_vector_ids("p1", "blocks")) == vectors
    else:
        assert [(paper["document_id"], paper["file"]) for paper in rebuilt["set_aside"]] == [("paper001", named)]
        assert "import the paper again" in rebuilt["set_aside"][0]["advice"]
        assert {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)} == {"paper000", "paper002", "more000"}
        again = store.batch_ingest([str(tmp_path / "papers" / "paper001.md")])
        assert (again["ingested_count"] + again["skipped_count"], again["failed"]) == (1, [])
        assert len({hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}) == 4
        if outcome == "brought back by an import":
            assert [paper["document_id"] for paper in again["skipped"]] == ["paper001"]
            assert store.verify() == HEALTHY


def test_paper_is_whole_again_after_the_import_of_a_copy_of_the_file_that_was_changed(tmp_path):
    store = library_with(tmp_path, 2)
    store.save_method_card(card_of(store, "paper001", "mc_mine"))
    source = store.root / "sources/paper001/paper001.md"
    copy = tmp_path / "my own copy.md"
    copy.write_bytes(source.read_bytes())
    source.write_text("marked by the user", encoding="utf-8")
    where = {"global_kb_root": str(store.root), "scope": "global"}
    assert [paper["document_id"] for paper in handle_rpc("kb_stats", where)["global"]["set_aside"]] == ["paper001"]

    answer = handle_rpc("ingest", {**where, "source": str(copy)})

    assert (answer["document_id"], answer["already_ingested"]) == ("paper001", True)
    stats = handle_rpc("kb_stats", where)["global"]
    assert (stats["documents"], stats["set_aside"]) == (2, [])
    assert source.read_bytes() == copy.read_bytes()
    assert (store.root / "catalog/damaged/paper001/paper001.md").read_text(encoding="utf-8") == "marked by the user"
    assert "mc_mine" in {card["card_id"] for card in handle_rpc("cards", where)["cards"]}
    assert handle_rpc("check", where)["ok"]


def test_paper_that_lost_its_record_and_its_blocks_is_named_with_advice_that_helps(tmp_path):
    store = library_with(tmp_path, 2)
    for file in ("catalog/documents/paper001.json", "catalog/blocks/paper001.jsonl"):
        (store.root / file).unlink()

    lost = store.rebuild()["set_aside"]

    assert [(paper["document_id"], paper["not_repaired"], paper["advice"]) for paper in lost] == [
        ("paper001", "its text blocks cannot be read either", "import the paper again from your copy")
    ]
    assert store.batch_ingest([str(tmp_path / "papers" / "paper001.md")])["ingested_count"] == 1
    assert len({hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}) == 2


OTHER_DAMAGE = {
    "copy of a card file": ("catalog/method-cards/paper001.jsonl", copy_as_the_finder_does, "catalog/method-cards/paper001 2.jsonl"),
    "copy of a record": ("catalog/documents/paper001.json", copy_as_the_finder_does, "catalog/documents/paper001 2.json"),
    "method card cut": ("catalog/method-cards/paper001.jsonl", cut_last_line, None),
    "radar entry cut": ("catalog/radar/entries.jsonl", cut_last_line, None),
    "sections cut": ("catalog/sections/paper001.jsonl", cut_in_half, None),
    "conventions cut": ("catalog/conventions/paper001.json", cut_in_half, None),
    "cards a folder": ("catalog/method-cards/paper001.jsonl", replace_with_a_folder, None),
    "radar a folder": ("catalog/radar/entries.jsonl", replace_with_a_folder, None),
    "sections a folder": ("catalog/sections/paper001.jsonl", replace_with_a_folder, None),
    "conventions a folder": ("catalog/conventions/paper001.json", replace_with_a_folder, None),
}


@pytest.mark.parametrize(("damaged", "damage", "left"), OTHER_DAMAGE.values(), ids=OTHER_DAMAGE)
def test_damaged_file_beside_the_papers_is_named_and_closes_nothing(tmp_path, damaged, damage, left):
    store = library_with(tmp_path, 3)
    store.radar_scan(write_papers(store.root / "leads", 2, "lead"))
    store.save_method_card(card_of(store, "paper001", "mc_mine"))
    for kind in ("blocks", "cards", "radar"):
        vectors_for(store, kind)
    cards, entries = len(store.list_method_cards()), 2
    if damaged == "catalog/method-cards/paper001.jsonl" and not left:
        cards -= 1 if damage is cut_last_line else len(store.list_method_cards("paper001"))
    elif damaged == "catalog/radar/entries.jsonl":
        entries = 1 if damage is cut_last_line else 0
    damage(store.root / damaged)
    store = reopened(store)
    named = left or damaged

    assert {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)} == {"paper000", "paper001", "paper002"}
    assert store.route_search("Hankel transform", include_radar=True)["channels"]["channel_a_relevance"]
    assert store.list_sections("paper001") and store.get_conventions("paper001")
    stats = store.stats()
    assert (stats["documents"], stats["set_aside"], stats["method_cards"]) == (3, [], cards)
    assert stats["radar_entries"] == entries
    report = store.verify()
    assert not report["ok"] and [issue for issue in report["issues"] if named in issue] == report["issues"]
    more = store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])
    assert (more["ingested_count"], more["failed"]) == (1, [])

    rebuilt = store.rebuild()

    assert rebuilt["ok"] and rebuilt["set_aside"] == []
    if left:
        assert [problem["file"] for problem in rebuilt["problems"]] == [left]
        assert (store.root / left).exists()
    else:
        assert [fix["file"] for fix in rebuilt["repaired"]] == [damaged]
        assert store.verify() == HEALTHY
    assert len(store.list_method_cards()) == cards + more["cards_created"]
    assert store.route_search("Hankel transform", include_radar=True)["channels"]["channel_a_relevance"]


@pytest.mark.parametrize("damaged", ["catalog/method-cards/paper001.jsonl", "catalog/radar/entries.jsonl"])
def test_what_a_repair_drops_from_a_file_is_kept_beside_the_catalog(tmp_path, damaged):
    store = library_with_vectors(tmp_path)
    cut_last_line(store.root / damaged)
    content = (store.root / damaged).read_bytes()

    store.rebuild()

    kept = [path for path in (store.root / "catalog/damaged").rglob("*") if path.is_file()]
    assert [path.read_bytes() for path in kept] == [content]
    assert store.verify() == HEALTHY


def add_a_card(store: KnowledgeBase) -> None:
    store.save_method_card(card_of(store, "paper001", "mc_new"))


def extract_again(store: KnowledgeBase) -> None:
    store.extract_method_cards("paper001")


def scan_more(store: KnowledgeBase) -> None:
    store.radar_scan(write_papers(store.root / "more", 1, "more"))


CARDS_OF_PAPER = "catalog/method-cards/paper001.jsonl"
RADAR = "catalog/radar/entries.jsonl"


@needs_permissions
@pytest.mark.parametrize(
    ("locked", "write"),
    [
        (CARDS_OF_PAPER, add_a_card),
        (CARDS_OF_PAPER, extract_again),
        ("catalog/sections/paper001.jsonl", extract_again),
        (RADAR, scan_more),
    ],
)
def test_file_that_cannot_be_opened_just_now_is_not_written_over(tmp_path, locked, write):
    store = library_with_vectors(tmp_path)
    store.save_method_card(card_of(store, "paper001", "mc_mine"))
    content = (store.root / locked).read_bytes()
    (store.root / locked).chmod(0)

    refusal = refusal_of(lambda: write(store))
    rebuilt = store.rebuild()

    (store.root / locked).chmod(0o600)
    assert refusal.startswith(f"Nothing was written, to keep what {locked} holds: the file cannot be opened")
    assert [(fault["file"], fault["advice"]) for fault in rebuilt["problems"]] == [(locked, "allow access to the file")]
    assert (store.root / locked).read_bytes() == content
    write(store)
    assert store.verify() == HEALTHY


@needs_permissions
@pytest.mark.parametrize(
    ("locked", "papers"),
    [
        ("catalog/documents/paper001.json", {"paper000", "paper002"}),
        ("catalog/blocks/paper001.jsonl", {"paper000", "paper002"}),
        ("sources/paper001/paper001.md", {"paper000", "paper002"}),
        (CARDS_OF_PAPER, {"paper000", "paper001", "paper002"}),
        (RADAR, {"paper000", "paper001", "paper002"}),
        ("catalog/vectors/p1.jsonl", {"paper000", "paper001", "paper002"}),
    ],
)
def test_file_that_loses_its_permission_is_named_at_once_and_closes_nothing(tmp_path, locked, papers):
    store = library_with_vectors(tmp_path)
    whole = store.stats()
    (store.root / locked).chmod(0)

    more = store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])

    assert (more["ingested_count"], more["failed"]) == (1, [])
    assert {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)} == {*papers, "more000"}
    stats = store.stats()
    assert [(f["file"], f["unreadable"]) for f in stats["set_aside"] + stats["problems"]] == [(locked, True)]
    (store.root / locked).chmod(0o600)
    stats = store.stats()
    assert stats["set_aside"] + stats["problems"] == []
    assert stats["radar_entries"] == whole["radar_entries"]
    assert stats["method_cards"] == whole["method_cards"] + more["cards_created"]
    assert store.verify() == HEALTHY


@needs_permissions
@pytest.mark.parametrize("folder", ["blocks", "conventions", "method-cards"])
def test_folder_that_loses_its_permission_closes_nothing_and_keeps_nothing_of_a_failed_import(tmp_path, folder):
    store = library_with_vectors(tmp_path)
    whole = store.stats()
    paper = write_papers(tmp_path / "more", 1, "more") / "more000.md"
    (store.root / "catalog" / folder).chmod(0)
    try:
        refusal = refusal_of(lambda: store.ingest(paper, "more000", allow_external_source=True))
        stats = store.stats()
    finally:
        (store.root / "catalog" / folder).chmod(0o755)

    assert "Permission denied" in refusal
    assert stats["radar_entries"] == whole["radar_entries"]
    if folder == "blocks":
        assert [(paper["problem"], paper["unreadable"]) for paper in stats["set_aside"]] == [("blocks_unreadable", True)] * 3
    assert not (store.root / "sources/more000").exists()
    store = reopened(store)
    assert store.stats() == whole
    store.ingest(paper, "more000", allow_external_source=True)
    assert store.verify() == HEALTHY


def empty(path: Path) -> None:
    path.write_bytes(b"")


@pytest.mark.parametrize("lose", [empty, Path.unlink])
@pytest.mark.parametrize("first", ["search", "import"])
def test_card_file_that_was_emptied_or_deleted_is_named_and_extracted_again(tmp_path, lose, first):
    store = library_with(tmp_path, 3)
    store.save_method_card(card_of(store, "paper001", "mc_mine"))
    before = {c["card_id"]: c for c in store.list_method_cards()}
    vectors_for(store, "cards")
    own = {card_id for card_id, card in before.items() if card["document_id"] == "paper001"}
    lose(store.root / CARDS_OF_PAPER)

    if first == "search":
        assert len({hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}) == 3
        assert store.route_search("Hankel transform")["channels"]["channel_a_relevance"]
        assert store.list_method_cards()
    else:
        # An import brings the index up to date, and nothing but the index tells of the lost cards.
        assert store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])["ingested_count"] == 1
    [problem] = store.stats()["problems"]
    lost = own if first == "search" else {"mc_mine"}
    assert (problem["document_id"], problem["file"], problem["missing"]) == ("paper001", CARDS_OF_PAPER, len(lost))
    assert store.verify()["problems"] == [problem]

    rebuilt = store.rebuild()

    assert [fix["file"] for fix in rebuilt["repaired"]] == ([CARDS_OF_PAPER] if first == "search" else [])
    assert [(p["file"], p["missing"]) for p in rebuilt["problems"]] == [(CARDS_OF_PAPER, 1)]
    cards = {c["card_id"]: c for c in store.list_method_cards() if c["document_id"] != "more000"}
    assert cards == {card_id: card for card_id, card in before.items() if card_id != "mc_mine"}
    assert store.verify() == HEALTHY
    assert store.stored_vector_ids("p1", "cards") == cards.keys()


def test_card_saved_beside_lost_ones_brings_the_others_back(tmp_path):
    store = library_with(tmp_path, 2)
    before = {c["card_id"] for c in store.list_method_cards()}
    (store.root / CARDS_OF_PAPER).unlink()
    assert store.stats()["problems"]

    store.save_method_card(card_of(store, "paper001", "mc_new"))

    assert {c["card_id"] for c in store.list_method_cards()} == before | {"mc_new"}
    assert store.stats()["problems"] == []
    assert store.verify() == HEALTHY


@pytest.mark.parametrize("lose", [empty, Path.unlink])
def test_radar_that_was_emptied_or_deleted_is_named_and_closes_nothing(tmp_path, lose):
    store = library_with(tmp_path, 2)
    leads = write_papers(store.root / "leads", 2, "lead")
    store.radar_scan(leads)
    lose(store.root / RADAR)

    assert len({hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}) == 2
    assert store.route_search("Hankel transform", include_radar=True)["channels"]["channel_a_relevance"]
    assert store.list_radar() == []
    [problem] = store.stats()["problems"]
    assert (problem["file"], problem["missing"]) == (RADAR, 2)
    assert "scan their folder again" in problem["advice"]
    assert [p["file"] for p in store.rebuild()["problems"]] == [RADAR]
    assert store.verify() == HEALTHY

    store.radar_scan(leads)
    lose(store.root / RADAR)
    store.radar_scan(leads)
    assert len(store.list_radar()) == 2
    assert store.stats()["problems"] == []


def test_emptied_outline_is_derived_again(tmp_path):
    store = library_with(tmp_path, 1)
    outline = store.list_sections("paper000")
    sections = store.root / "catalog/sections/paper000.jsonl"
    empty(sections)

    assert store.list_sections("paper000") == outline
    assert [problem["file"] for problem in store.verify()["problems"]] == ["catalog/sections/paper000.jsonl"]
    assert [fix["file"] for fix in store.rebuild()["repaired"]] == ["catalog/sections/paper000.jsonl"]
    assert sections.stat().st_size and store.verify() == HEALTHY


class BadSector(io.BytesIO):
    """An open file that the disk cannot read."""

    def read(self, *_args):
        raise OSError(errno.EIO, "Input/output error")

    __next__ = read


@pytest.mark.parametrize("damaged", ["catalog/blocks/paper001.jsonl", CARDS_OF_PAPER, RADAR])
def test_file_on_a_bad_sector_is_named_and_closes_nothing(tmp_path, monkeypatch, damaged):
    store = library_with_vectors(tmp_path)
    assert store.fts_search("Hankel")
    really_open, examine, examinations = Path.open, KnowledgeBase._load_catalog, []
    with monkeypatch.context() as patch:
        patch.setattr(Path, "open", lambda p, *how, **kw: BadSector() if p == store.root / damaged else really_open(p, *how, **kw))
        patch.setattr(KnowledgeBase, "_load_catalog", lambda self: examinations.append(1) or examine(self))

        for _ in range(3):
            assert "paper000" in {hit["document_id"] for hit in store.fts_search("Hankel", limit=10)}
            stats = store.stats()

        assert [(f["file"], f["unreadable"]) for f in stats["set_aside"] + stats["problems"]] == [(damaged, True)]
        assert len(examinations) == 1
    assert store.stats()["set_aside"] + store.stats()["problems"] == []
    assert store.verify() == HEALTHY


@pytest.mark.parametrize(
    ("damaged", "write"),
    [
        (CARDS_OF_PAPER, KnowledgeBase.rebuild),
        (CARDS_OF_PAPER, add_a_card),
        (RADAR, KnowledgeBase.rebuild),
        (RADAR, scan_more),
    ],
)
def test_kill_while_a_damaged_file_is_replaced_loses_nothing_that_can_be_used(tmp_path, monkeypatch, damaged, write):
    store = library_with_vectors(tmp_path)
    cut_last_line(store.root / damaged)

    def usable(library: KnowledgeBase) -> tuple[set[str], set[str]]:
        return {c["card_id"] for c in library.list_method_cards()}, {r["radar_id"] for r in library.list_radar()}

    before = usable(store)

    def die(*_args):
        raise Killed

    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_write_jsonl_atomic", staticmethod(die))
        with pytest.raises(Killed):
            write(store)
    store = reopened(store)

    assert usable(store) == before
    store.rebuild()
    assert usable(store) == before
    assert store.verify() == HEALTHY


def test_kill_while_a_damaged_record_is_replaced_does_not_lose_the_title(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    store.ingest(
        write_papers(tmp_path / "more", 1, "more") / "more000.md", "mine", "A title", allow_external_source=True
    )
    cut_in_half(store.root / "catalog/documents/mine.json")

    def die(*_args):
        raise Killed

    with monkeypatch.context() as patch:
        patch.setattr(knowledge, "atomic_json", die)
        with pytest.raises(Killed):
            store.rebuild()
    store = reopened(store)
    store.rebuild()

    assert {d["document_id"]: d["title"] for d in store.list_documents()}["mine"] == "A title"


@pytest.mark.parametrize(("damaged", "write"), [(CARDS_OF_PAPER, add_a_card), (CARDS_OF_PAPER, extract_again), (RADAR, scan_more)])
def test_damaged_file_that_a_write_makes_whole_is_no_longer_named(tmp_path, damaged, write):
    store = library_with_vectors(tmp_path)
    cut_last_line(store.root / damaged)
    content = (store.root / damaged).read_bytes()
    store = reopened(store)
    assert [fault["file"] for fault in store.stats()["problems"]] == [damaged]

    write(store)

    assert store.stats()["problems"] == []
    assert store.verify() == HEALTHY
    assert [path.read_bytes() for path in (store.root / "catalog/damaged").rglob("*.jsonl")] == [content]


def test_card_saved_again_after_its_line_was_damaged_does_not_get_the_vector_of_the_lost_text(tmp_path):
    store = library_with(tmp_path, 1)
    card = store.save_method_card(card_of(store, "paper000", "mc_mine"))
    vectors_for(store, "cards")
    cut_last_line(store.root / "catalog/method-cards/paper000.jsonl")

    store.save_method_card({**card, "mathematical_form": "another form"})

    assert "mc_mine" not in store.stored_vector_ids("p1", "cards")
    assert store.verify() == HEALTHY


def remove_both_files(path: Path) -> None:
    for suffix in (".parquet", ".jsonl"):
        path.with_suffix(suffix).unlink()


VECTOR_DAMAGE = {
    "vectors cut": ("catalog/vectors/p1.parquet", cut_in_half),
    "vectors emptied": ("catalog/vectors/p1.jsonl", empty),
    "vectors gone": ("catalog/vectors/p1.parquet", remove_both_files),
    "folder in place of the vectors": ("catalog/vectors/p1.parquet", replace_with_a_folder),
    "card vectors emptied": ("catalog/card-vectors/p1.parquet", empty),
    "card vector line cut": ("catalog/card-vectors/p1.jsonl", cut_last_line),
    "radar vectors cut": ("catalog/radar-vectors/p1.parquet", cut_in_half),
}


@pytest.mark.parametrize(("damaged", "damage"), VECTOR_DAMAGE.values(), ids=VECTOR_DAMAGE)
def test_damaged_vector_file_is_named_and_made_again_from_the_index(tmp_path, damaged, damage):
    store = library_with_vectors(tmp_path)
    held = {kind: store.stored_vector_ids("p1", kind) for kind in ("blocks", "cards", "radar")}
    damage(store.root / damaged)
    store = reopened(store)

    assert len(store.fts_search("Hankel", limit=10)) == len(store.vector_search([1.0, 0.5], "p1")) - 2 == 3
    assert store.route_search("Hankel transform", include_radar=True)["channels"]["channel_a_relevance"]
    assert [fault["file"] for fault in store.stats()["problems"]] == [damaged]
    report = store.verify()
    assert [issue for issue in report["issues"] if damaged in issue] == report["issues"] != []
    more = store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])
    assert (more["ingested_count"], more["failed"]) == (1, [])
    assert len(store.vector_search([1.0, 0.5], "p1", limit=50)) == len(held["blocks"])

    assert [fix["file"] for fix in store.rebuild()["repaired"]] == [damaged]

    assert {kind: store.stored_vector_ids("p1", kind) for kind in held} == held
    assert store.verify() == HEALTHY


@pytest.mark.parametrize("damaged", ["catalog/vectors/p1.parquet", "catalog/card-vectors/p1.parquet"])
def test_writing_beside_a_damaged_vector_file_keeps_the_other_vectors(tmp_path, damaged):
    store = library_with_vectors(tmp_path)
    card = store.save_method_card(card_of(store, "paper001", "mc_mine"))
    vectors_for(store, "cards")
    cut_in_half(store.root / damaged)
    content = (store.root / damaged).read_bytes()

    store.save_method_card({**card, "mathematical_form": "another form"})
    store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])
    added = [b for b in store.list_blocks() if b["document_id"] == "more000"]
    store.add_vectors(PROFILE, [{"block_id": b["block_id"], "vector": [0.5, 1.0]} for b in added])

    store.rebuild()
    assert len(store.stored_vector_ids("p1", "blocks")) == len(store.list_blocks())
    assert "mc_mine" not in store.stored_vector_ids("p1", "cards") and len(store.stored_vector_ids("p1", "cards")) == 6
    assert [path.read_bytes() for path in (store.root / "catalog/damaged").rglob("*.parquet")] == [content]
    assert store.verify() == HEALTHY


@pytest.mark.parametrize("damage", [cut_in_half, empty, replace_with_a_folder])
def test_damaged_embedding_profile_closes_nothing_and_can_be_saved_again(tmp_path, damage):
    store = library_with_vectors(tmp_path)
    profile = store.root / "catalog/embedding-profiles/p1.json"
    damage(profile)
    store = reopened(store)

    assert store.fts_search("Hankel") and store.route_search("Hankel transform")["channels"]["channel_a_relevance"]
    stats = store.stats()
    assert [fault["file"] for fault in stats["problems"]] == ["catalog/embedding-profiles/p1.json"]
    assert (stats["profiles"], stats["embedded_blocks"]) == ([], 0)
    assert handle_rpc("profiles", {"global_kb_root": str(store.root)}) == {"profiles": []}
    assert store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])["ingested_count"] == 1
    assert [fault["file"] for fault in store.rebuild()["problems"]] == ["catalog/embedding-profiles/p1.json"]

    store.save_profile(PROFILE)

    assert store.verify() == HEALTHY
    assert len(store.vector_search([1.0, 0.5], "p1", limit=50)) == 6
    assert (store.root / "catalog/damaged/embedding-profiles/p1.json").exists()


def test_copy_of_an_embedding_profile_is_named_and_ignored(tmp_path):
    store = library_with_vectors(tmp_path)
    copy_as_the_finder_does(store.root / "catalog/embedding-profiles/p1.json")
    (store.root / "catalog/embedding-profiles/._p1.json").write_bytes(b"\x00\x05\x16\x07")
    store = reopened(store)

    assert store.fts_search("Hankel") and len(store.vector_search([1.0, 0.5], "p1", limit=50)) == 6
    stats = store.stats()
    assert [(fault["file"], fault["problem"]) for fault in stats["problems"]] == [
        ("catalog/embedding-profiles/p1 2.json", "stray_file")
    ]
    assert stats["profiles"] == ["p1"]
    assert [p["profile_id"] for p in handle_rpc("profiles", {"global_kb_root": str(store.root)})["profiles"]] == ["p1"]
    assert store.rebuild()["ok"]


def review_of(store: KnowledgeBase, document_id: str, status: str) -> dict:
    block = next(b for b in store.list_blocks() if b["document_id"] == document_id and "Hankel" in b["text"])
    said = {"reviewer": "me", "scope": "the integral", "evidence": "recalculated"}
    return add_review(store.project, {"block_id": block["block_id"], "kind": "derivation", "status": status, **said})


@pytest.mark.parametrize(("damage", "tells_its_block"), [(cut_in_half, True), (empty, False), (replace_with_a_folder, False)])
def test_damaged_review_is_named_where_its_block_is_shown_and_closes_nothing(tmp_path, damage, tells_its_block):
    store = library_with(tmp_path, 3)
    disputed, sound = review_of(store, "paper000", "disputed"), review_of(store, "paper001", "partially_checked")
    file = f"catalog/reviews/{disputed['review_id']}.json"
    damage(store.root / file)
    (store.root / "catalog/reviews/._mac.json").write_bytes(b"\x00\x05\x16\x07")
    copy_as_the_finder_does(store.root / f"catalog/reviews/{sound['review_id']}.json")
    library_root = {"global_kb_root": str(store.root)}

    hits = handle_rpc("search", {**library_root, "query": "Hankel", "limit": 10})["results"]
    hits += handle_rpc("route", {**library_root, "query": "Hankel transform"})["channels"]["channel_a_relevance"]
    marked = {hit["document_id"] for hit in hits if hit.get("unreadable_reviews") == [file]}
    assert marked == ({"paper000"} if tells_its_block else {"paper000", "paper001", "paper002"})
    assert {len(hit["review_events"]) for hit in hits if hit["document_id"] == "paper001"} == {1}
    assert handle_rpc("show", {**library_root, "block_id": disputed["block_id"]})["unreadable_reviews"] == [file]
    assert [fault["file"] for fault in handle_rpc("kb_stats", library_root)["combined"]["problems"]] == [file]
    assert [issue for issue in handle_rpc("check", library_root)["issues"] if issue.startswith(file)]
    listed = handle_rpc("reviews_list", library_root)
    assert [review["review_id"] for review in listed["reviews"]] == [sound["review_id"]]
    assert [fault["file"] for fault in listed["unreadable"]] == [file]

    rebuilt = handle_rpc("rebuild", library_root)

    assert rebuilt["repaired"] == [{"file": file, "kept": f"catalog/damaged/reviews/{disputed['review_id']}.json"}]
    assert store.verify() == HEALTHY
    assert "unreadable_reviews" not in handle_rpc("show", {**library_root, "block_id": disputed["block_id"]})


def remove_table(store: KnowledgeBase) -> None:
    shutil.rmtree(store.root / "data/lancedb/blocks.lance")


def cut_table_data(store: KnowledgeBase) -> None:
    files = (store.root / "data/lancedb/blocks.lance/data").iterdir()
    cut_in_half(max(files, key=lambda path: path.stat().st_size))


@pytest.mark.parametrize("damage", [remove_table, cut_table_data])
def test_library_with_a_damaged_index_is_counted_from_its_files_and_says_to_rebuild(tmp_path, damage):
    store = library_with(tmp_path, 3)
    held = {key: store.stats()[key] for key in ("documents", "blocks", "method_cards")}
    assert held == {"documents": 3, "blocks": 6, "method_cards": 6}
    damage(store)
    store = reopened(store)

    with pytest.raises(MathSkillError, match=r"^catalog/index integrity failed; run verify/rebuild \(.{,150}\)$"):
        store.fts_search("Hankel")
    stats = store.stats()

    assert {key: stats[key] for key in held} == held
    assert stats["index_damage"] and (stats["set_aside"], stats["problems"]) == ([], [])
    assert len(store.list_method_cards()) == 6 and len(store.list_documents()) == 3
    answer = handle_rpc("kb_stats", {"global_kb_root": str(store.root)})
    assert answer["combined"]["index_damage"] == answer["global"]["index_damage"] == stats["index_damage"]

    assert store.rebuild()["documents"] == 3
    assert store.stats()["index_damage"] is None
    assert len(store.fts_search("Hankel")) == 3
    assert store.verify() == HEALTHY


def refusal_of(action) -> str:
    with pytest.raises(MathSkillError) as refusal:
        action()
    return str(refusal.value)


@pytest.mark.skipif(os.name == "nt" or not hasattr(os, "geteuid") or os.geteuid() == 0, reason="needs POSIX permissions")
def test_library_that_cannot_be_written_names_its_folder_and_keeps_everything(tmp_path):
    store = library_with(tmp_path, 2)
    more = write_papers(tmp_path / "more", 1, "extra")
    paths = [store.root, *store.root.rglob("*")]
    said = f"Cannot write to the library folder {store.root}: Permission denied. Nothing of the library was lost"
    for path in paths:
        path.chmod(0o555 if path.is_dir() else 0o444)
    try:
        assert refusal_of(lambda: store.batch_ingest([str(more)])) == said
        assert refusal_of(lambda: store.ingest(more / "extra000.md", "extra", allow_external_source=True)) == said
        assert refusal_of(lambda: store.radar_scan(more, allowed_external_roots=[more])) == said
        assert refusal_of(store.rebuild) == said
        assert store.stats()["documents"] == len(store.fts_search("Hankel")) == 2
        os.utime(store._doc("paper000"))  # what a copy of the library does to all its files
        assert refusal_of(store.stats) == refusal_of(lambda: store.fts_search("Hankel")) == said
        paper = {"global_kb_root": str(store.root), "document_id": "paper000"}
        assert refusal_of(lambda: handle_rpc("sections", paper)) == said  # "no outline" would not be true
    finally:
        for path in paths:
            path.chmod(0o755 if path.is_dir() else 0o644)

    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert store.verify() == HEALTHY


def full(*_args):
    """Fail as LanceDB does on a full disk."""
    raise RuntimeError(
        "lance error: LanceError(IO): failed to shutdown object writer for /library/data/lancedb/blocks.lance/"
        "data/0110.lance: Generic LocalFileSystem error: Unable to write: No space left on device (os error 28), "
        "/Users/runner/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/lance-io-0.39.0/src/object_writer.rs:412:14"
    )


def of_an_unsuitable_format(*_args):
    """Fail as LanceDB does on a disk with the ExFAT format."""
    raise RuntimeError(
        "lance error: LanceError(IO): Generic LocalFileSystem error: Unable to rename file: Operation not supported "
        "(os error 45), /Users/runner/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/lance-table-0.39.0/src/io/"
        "commit.rs:1044:50"
    )


@pytest.mark.parametrize(
    ("write_to_disk", "reason"),
    [(full, "No space left on device"), (of_an_unsuitable_format, "Operation not supported")],
)
def test_refusal_of_the_disk_is_said_in_a_sentence_and_loses_nothing(tmp_path, monkeypatch, write_to_disk, reason):
    store = library_with(tmp_path, 2)
    more = write_papers(tmp_path / "more", 1, "extra")
    monkeypatch.setattr(store, "_append_rows", write_to_disk)

    said = f"Cannot write to the library folder {store.root}: {reason}. Nothing of the library was lost"
    assert refusal_of(lambda: store.batch_ingest([str(more)])) == said

    monkeypatch.undo()
    store = reopened(store)
    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert store.verify() == HEALTHY
    assert store.batch_ingest([str(more)])["ingested_count"] == 1


def test_library_answers_again_as_soon_as_the_full_disk_has_space(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)
    card = card_of(store, "paper000", "mc_mine")
    said = f"Cannot write to the library folder {store.root}: No space left on device"
    attempts: list[int] = []

    def try_to_write(*_args):
        attempts.append(1)
        full()

    disk = SimpleNamespace(free=5_000_000)
    monkeypatch.setattr(shutil, "disk_usage", lambda _path: disk)
    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_replace_table", try_to_write)
        assert said in refusal_of(lambda: store.save_method_card(card))

        # The papers are read and counted; only what needs the index has to wait.
        stats = store.stats()
        assert stats["documents"] == 2 and said in stats["index_damage"]
        assert len(store.list_method_cards()) == stats["method_cards"]
        assert said in refusal_of(lambda: store.fts_search("Hankel"))
        # A repair takes half a minute in a large library, so not every read tries it again.
        tried = len(attempts)
        disk.free += 300_000
        assert said in refusal_of(lambda: store.fts_search("Hankel"))
        assert len(attempts) == tried

    disk.free = 50_000_000
    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert "mc_mine" in {stored["card_id"] for stored in store.list_method_cards()}
    assert store.verify() == HEALTHY


def test_write_that_failed_before_it_changed_anything_costs_no_rebuild(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)
    more = write_papers(tmp_path / "more", 1, "extra")

    def no_space(*_args):
        raise OSError(errno.ENOSPC, "No space left on device")

    with monkeypatch.context() as patch:
        patch.setattr(KnowledgeBase, "_write_jsonl_atomic", staticmethod(no_space))
        assert "No space left" in refusal_of(lambda: store.save_method_card(card_of(store, "paper000", "mc_mine")))
        assert store.batch_ingest([str(more)])["failed_count"] == 1
    monkeypatch.setattr(KnowledgeBase, "_rebuild_locked", full)

    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert store.stats()["index_damage"] is None
    assert store.batch_ingest([str(more)])["ingested_count"] == 1


def move_away_before(monkeypatch, root: Path, step: str) -> Path:
    """Rename a library right before this step is taken for the first time, as the user can in the Finder."""
    away = root.with_name("moved away")
    method = KnowledgeBase.__dict__[step]
    original = method.__func__ if isinstance(method, staticmethod) else method

    def rename_first(*args, **kwargs):
        if not away.exists():
            root.rename(away)
        return original(*args, **kwargs)

    monkeypatch.setattr(
        KnowledgeBase, step, staticmethod(rename_first) if isinstance(method, staticmethod) else rename_first
    )
    return away


@pytest.mark.skipif(os.name == "nt", reason="Windows does not rename a folder with open files")
@pytest.mark.parametrize(
    ("task", "step"),
    [
        ("import", "_preparation_request"),
        ("import", "_publish_locked"),
        ("import", "_publish_document"),
        ("import", "_write_jsonl_atomic"),
        ("import", "_append_rows"),
        ("import", "_write_manifest_state"),
        ("import", "refresh_search_index"),
        ("rebuild", "_repair_papers"),
        ("rebuild", "_load_catalog"),
        ("rebuild", "_write_projection"),
        ("rebuild", "_replace_table"),
        ("rebuild", "_optimize"),
        ("rebuild", "_write_manifest_state"),
        ("count", "_catalog"),
        ("count", "_read_blocks"),
    ],
)
def test_library_that_is_moved_away_during_a_task_does_not_come_back_empty(tmp_path, monkeypatch, task, step):
    store = library_with(tmp_path, 2)
    more = write_papers(tmp_path / "more", 2, "extra")
    tasks = {"import": lambda: store.batch_ingest([str(more)]), "rebuild": store.rebuild, "count": store.stats}

    with monkeypatch.context() as patch:
        away = move_away_before(patch, store.root, step)
        assert refusal_of(tasks[task]) == f"The library folder does not exist: {store.root}"
    assert away.exists() and not store.root.exists()

    # Nothing is lost, wherever the library is opened next.
    store = KnowledgeBase(Project(away))
    assert {"paper000", "paper001"} <= {hit["document_id"] for hit in store.fts_search("Hankel")}
    assert store.verify() == HEALTHY
    store.batch_ingest([str(more)])
    assert len(store.list_documents()) == 4


def test_damaged_note_of_an_unfinished_write_closes_nothing(tmp_path):
    store = library_with(tmp_path, 2)
    (store.root / "data/unfinished-write.json").write_text('{"docum', encoding="utf-8")
    store = reopened(store)

    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert store.verify() == HEALTHY


def test_rebuild_reads_text_again_from_the_source_if_it_was_altered_with_its_ids(tmp_path):
    store = library_with(tmp_path, 2)
    path = store.root / "catalog/blocks/paper001.jsonl"
    blocks = core.read_jsonl(path)
    blocks[-1]["text"] = "forged quotation"
    blocks[-1]["block_id"] = compute_block_id(blocks[-1])
    store._write_jsonl_atomic(path, blocks)
    store = reopened(store)
    with pytest.raises(MathSkillError, match="rebuild"):
        store.fts_search("forged")

    rebuilt = store.rebuild()

    assert [(fix["document_id"], fix["file"]) for fix in rebuilt["repaired"]] == [("paper001", store._relative(path))]
    assert rebuilt["altered"] == []
    assert store.search("forged") == []
    assert store.verify() == HEALTHY


@pytest.mark.parametrize("damage", [cut_in_half, empty, replace_with_a_folder])
def test_damaged_settings_close_nothing_and_are_written_again_by_a_rebuild(tmp_path, damage):
    root = library_with(tmp_path, 2).root
    settings = root / "mathskill.json"
    written = settings.read_bytes()
    where = {"global_kb_root": str(root), "project_root": str(root)}
    handle_rpc("init", where)
    damage(settings)

    for just_started in (False, True):
        if just_started:
            handle_rpc("clear_cache", {})
        stats = handle_rpc("kb_stats", where)["combined"]
        assert stats["documents"] == 2
        assert [(fault["file"], fault["problem"]) for fault in stats["problems"]] == [
            ("mathskill.json", "settings_unreadable")
        ]
        assert len(handle_rpc("search", {**where, "query": "Hankel"})["results"]) > 0
    more = write_papers(tmp_path / "more", 1, "extra")
    assert handle_rpc("batch_ingest", {**where, "sources": [str(more)]})["ingested_count"] == 1
    rebuilt = handle_rpc("rebuild", where)

    assert rebuilt["repaired"] == [{"file": "mathskill.json", "kept": "catalog/damaged/mathskill.json"}]
    assert settings.read_bytes() == written
    assert handle_rpc("check", where)["ok"]


def test_kernel_tells_which_papers_are_set_aside(tmp_path):
    store = library_with(tmp_path, 3)
    cut_in_half(store.root / "catalog/blocks/paper001.jsonl")
    library_root = {"global_kb_root": str(store.root)}

    stats = handle_rpc("kb_stats", library_root)

    assert (stats["combined"]["documents"], stats["combined"]["set_aside_count"]) == (2, 1)
    assert [(paper["document_id"], paper["kb_scope"]) for paper in stats["combined"]["set_aside"]] == [
        ("paper001", "global")
    ]
    assert handle_rpc("documents", library_root)["total"] == 2
    assert handle_rpc("cards", library_root)["total"] == stats["combined"]["method_cards"] > 0
    checked = handle_rpc("check", library_root)
    assert [paper["document_id"] for paper in checked["set_aside"]] == ["paper001"]
    rebuilt = handle_rpc("rebuild", library_root)
    assert (rebuilt["documents"], rebuilt["set_aside"]) == (3, [])


def test_every_file_with_a_problem_is_counted_though_only_some_are_listed(tmp_path):
    store = library_with(tmp_path, 1)
    for number in range(60):
        (store.root / f"catalog/documents/paper000 {number}.json").write_text("{}", encoding="utf-8")

    stats = handle_rpc("kb_stats", {"global_kb_root": str(store.root)})["combined"]

    assert (len(stats["problems"]), stats["problems_count"]) == (50, 60)


# --- Two kernels, crashes and repairs -----------------------------------------


class SlowWriter:
    """Another kernel that changes the library and has done only half of it for a moment."""

    def __init__(self, root: Path, step: str, change) -> None:
        self._store = KnowledgeBase(Project(root))
        self._halfway = threading.Event()
        finish = getattr(self._store, step)

        def pause(*args, **kwargs):
            self._halfway.set()
            time.sleep(0.7)
            return finish(*args, **kwargs)

        setattr(self._store, step, pause)
        self._thread = threading.Thread(target=change, args=[self._store])

    def __enter__(self) -> None:
        self._thread.start()
        assert self._halfway.wait(timeout=20)

    def __exit__(self, *_exc) -> None:
        self._thread.join()


def test_reading_beside_a_writing_kernel_reports_no_damage(tmp_path):
    store = library_with(tmp_path, 3)
    card = card_of(store, "paper001", "mc_other")
    extra = write_papers(tmp_path / "extra", 2, "extra")

    with SlowWriter(store.root, "_write_projection", lambda other: other.save_method_card(card)):
        assert store.fts_search("Hankel")
    with SlowWriter(store.root, "_append_rows", lambda other: other.batch_ingest([str(extra)])):
        assert store.verify() == HEALTHY
    assert "mc_other" in {c["card_id"] for c in store.list_method_cards()}


def test_read_that_a_writing_kernel_cuts_across_is_repeated(tmp_path, monkeypatch):
    store = library_with(tmp_path, 3)
    read_blocks = store._read_blocks
    calls: list[str] = []

    def disturbed(document_id):
        calls.append(document_id)
        if len(calls) == 1:
            raise MathSkillError("missing block catalog")
        return read_blocks(document_id)

    monkeypatch.setattr(store, "_read_blocks", disturbed)

    assert store.fts_search("Hankel")


def test_busy_library_says_so(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    monkeypatch.setattr(core, "LOCK_TIMEOUT_SECONDS", 0.2)
    held, done = threading.Event(), threading.Event()

    def hold():
        with KnowledgeBase(Project(store.root)).project.lock():
            held.set()
            done.wait(timeout=20)

    other = threading.Thread(target=hold)
    other.start()
    held.wait(timeout=20)
    try:
        with pytest.raises(MathSkillError, match="busy"):
            store.save_profile(PROFILE)
    finally:
        done.set()
        other.join()


def test_profile_whose_creation_was_cut_short_can_be_created_again(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    for number, step in enumerate(("_write_jsonl_atomic", "_write_manifest_state")):
        profile = {**PROFILE, "profile_id": f"profile{number}"}
        with monkeypatch.context() as patch:
            original = getattr(store, step)

            def cut_short(*args, **kwargs):
                original(*args, **kwargs)
                raise KeyboardInterrupt

            patch.setattr(store, step, cut_short)
            with pytest.raises(KeyboardInterrupt):
                store.save_profile(profile)
        store = reopened(store)
        assert store.save_profile(profile) == profile
    assert store.verify() == HEALTHY


def test_import_tolerates_that_another_one_removes_its_staging_folder(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    monkeypatch.setattr(knowledge.Path, "glob", lambda self, _pattern: iter([self / "staging-gone"]))

    with store._staging() as stage:
        assert stage.is_dir()


@pytest.mark.skipif(os.name == "nt" or os.geteuid() == 0, reason="needs POSIX permissions")
def test_library_is_usable_once_its_files_are_readable_again(tmp_path):
    store = library_with(tmp_path, 2)
    source = store.root / "sources/paper001/paper001.md"
    blocks = store.root / "catalog/blocks/paper001.jsonl"
    for locked in (source, blocks):
        store._manifest_state_path().unlink()  # so that the files are read at all
        locked.chmod(0)
        assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000"}
        assert [paper["file"] for paper in store.stats()["set_aside"]] == [store._relative(locked)]
        assert store.rebuild()["repaired"] == []

        locked.chmod(0o600)

        assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
        assert store.verify() == HEALTHY


def test_new_profile_does_not_slow_down_the_next_read(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)
    monkeypatch.setattr(store, "_inspect", lambda *_: pytest.fail("full check"))

    store.save_profile(PROFILE)

    assert store.fts_search("Hankel")


def test_rebuild_that_was_cut_short_is_done_again(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)

    def die(*_args):
        raise Killed

    with monkeypatch.context() as patch:
        patch.setattr(knowledge, "_create_fts_index", die)  # the table is complete, but nothing finds its rows
        with pytest.raises(Killed):
            store.rebuild()
    store = reopened(store)

    assert {hit["document_id"] for hit in store.fts_search("Hankel")} == {"paper000", "paper001"}
    assert store.verify() == HEALTHY


def test_rebuild_repairs_a_cut_short_write_only_once(tmp_path, monkeypatch):
    store = library_with(tmp_path, 2)
    store._mark_unfinished_write()
    rebuilds: list[int] = []
    rebuild = store._rebuild_locked
    monkeypatch.setattr(store, "_rebuild_locked", lambda **how: (rebuilds.append(1), rebuild(**how))[1])

    assert store.rebuild()["documents"] == 2

    assert rebuilds == [1]


# --- Worker processes ---------------------------------------------------------


def break_worker(monkeypatch, document_id: str, action: str) -> None:
    code = (
        "import io, json, os, sys\n"
        "raw = sys.stdin.read()\n"
        f"if json.loads(raw)['document_id'] == {document_id!r}:\n    {action}\n"
        "sys.stdin = io.StringIO(raw)\n"
        "from mathskill.preparation import main\n"
        "raise SystemExit(main())\n"
    )
    monkeypatch.setattr(workers, "WORKER_COMMAND", [sys.executable, "-c", code])


@pytest.mark.parametrize(
    ("action", "reason"), [("os._exit(3)", "exit code 3"), ("raise RuntimeError('out of paper')", "out of paper")]
)
def test_crashed_check_of_a_paper_is_not_called_damage(tmp_path, monkeypatch, action, reason):
    store = library_with(tmp_path, 3)
    break_worker(monkeypatch, "paper001", action)

    report = store.verify()

    assert not report["ok"]
    assert len(report["issues"]) == 1
    assert "could not check paper001" in report["issues"][0] and reason in report["issues"][0]
    rebuilt = store.rebuild()
    assert (rebuilt["documents"], rebuilt["set_aside"], len(rebuilt["unchecked"])) == (3, [], 1)
    assert "could not check paper001" in rebuilt["unchecked"][0] and reason in rebuilt["unchecked"][0]
    assert store.fts_search("Hankel")


def test_worker_that_cannot_start_is_named_as_the_reason(tmp_path, monkeypatch):
    store = library_with(tmp_path, 1)
    monkeypatch.setattr(workers, "WORKER_COMMAND", [str(tmp_path / "missing-python")])

    result = store.batch_ingest([str(write_papers(tmp_path / "more", 1, "more"))])

    assert "could not start" in result["failed"][0]["error"]


def test_python_children_do_not_import_from_the_current_folder(tmp_path, monkeypatch):
    folder = tmp_path / "work"
    folder.mkdir()
    for module in ("random", "hashlib", "secrets", "mathskill"):
        (folder / f"{module}.py").write_text("open('executed', 'w'); raise SystemExit(1)", encoding="utf-8")
    papers = write_papers(tmp_path / "papers", 1)
    store = library(tmp_path)
    monkeypatch.chdir(folder)

    assert store.batch_ingest([str(papers)])["failed"] == []
    assert run_task({"operation": "simplify", "expression": "2+2"})["status"] == "success"
    script = run_scientific_script(store.project, code="import random; print(random.random())")
    assert script["status"] == "success", script
    assert not (folder / "executed").exists()


def test_python_children_find_the_package_without_a_search_path(tmp_path, monkeypatch):
    """As when the kernel was started from its source folder."""
    monkeypatch.delenv("PYTHONPATH", raising=False)
    store = library(tmp_path)

    assert store.batch_ingest([str(write_papers(tmp_path / "papers", 1))])["failed"] == []
    assert run_task({"operation": "simplify", "expression": "2+2"})["status"] == "success"


def test_copies_of_source_files_are_flushed_to_the_disk(tmp_path, monkeypatch):
    source = tmp_path / "paper.md"
    source.write_text("# Paper\n\nHankel.", encoding="utf-8")
    store = library(tmp_path)
    flushed: set[tuple[int, int]] = set()
    fsync = os.fsync
    monkeypatch.setattr(os, "fsync", lambda fd: (flushed.add((os.fstat(fd).st_dev, os.fstat(fd).st_ino)), fsync(fd))[1])

    store.ingest(source, "paper", allow_external_source=True)
    store.save_profile(PROFILE)
    vectors_for(store, "blocks")

    for stored in ("sources/paper/paper.md", "catalog/vectors/p1.parquet"):
        info = (store.root / stored).stat()
        assert (info.st_dev, info.st_ino) in flushed, stored


def test_staged_files_have_short_paths(tmp_path, monkeypatch):
    """Windows refuses paths of more than 260 characters, and the final path may be close to that."""
    name = "a rather long title of a paper about vortex electrons in strong laser fields"
    papers = tmp_path / "papers"
    papers.mkdir()
    (papers / f"{name}.md").write_text("# Long\n\n## Section\nHankel transform.", encoding="utf-8")
    store = library(tmp_path)
    staged: list[Path] = []
    publish = store._publish_document
    monkeypatch.setattr(
        store,
        "_publish_document",
        lambda item, stage: (staged.extend(p for p in stage.rglob("*") if p.is_file()), publish(item, stage))[1],
    )

    document_id = store.batch_ingest([str(papers)])["ingested"][0]["document_id"]

    final = store.root / "sources" / document_id / f"{name}.md"
    assert final.is_file()
    assert len(staged) == 1 and len(str(staged[0])) < len(str(store.root)) + 45 < len(str(final))
    assert not list((store.root / "data").glob("staging-*"))


# --- Sources that cannot be read ----------------------------------------------


needs_permissions = pytest.mark.skipif(os.name == "nt" or os.geteuid() == 0, reason="needs POSIX permissions")


@pytest.fixture
def locked_folder(tmp_path):
    folder = tmp_path / "locked"
    folder.mkdir()
    (folder / "paper.md").write_text("# Locked", encoding="utf-8")
    folder.chmod(0)
    yield folder
    folder.chmod(0o700)


@needs_permissions
def test_folder_without_permission_is_reported(tmp_path, locked_folder, monkeypatch):
    store = library(tmp_path)

    result = store.batch_ingest([str(locked_folder)])

    assert (result["ingested_count"], result["failed_count"]) == (0, 1)
    assert result["failed"][0]["source"] == str(locked_folder)
    assert "ermission" in result["failed"][0]["error"]
    monkeypatch.setattr(sys, "platform", "darwin")
    assert "Privacy & Security" in store.batch_ingest([str(locked_folder)])["failed"][0]["error"]


@needs_permissions
def test_unreadable_parts_of_a_folder_are_reported_beside_the_papers(tmp_path):
    store = library(tmp_path)
    papers = write_papers(store.root / "papers", 2)
    locked = papers / "locked"
    locked.mkdir()
    (papers / "paper001.md").chmod(0)
    os.mkfifo(papers / "pipe.md")
    locked.chmod(0)
    try:
        result = store.batch_ingest([str(papers)])
        scanned = store.radar_scan(papers)
        with pytest.raises(MathSkillError, match="locked"):
            store.ingest(papers, "package")
    finally:
        locked.chmod(0o700)

    assert result["ingested_count"] == 1
    assert sorted(Path(item["source"]).name for item in result["failed"]) == ["locked", "paper001.md", "pipe.md"]
    assert scanned["scanned_files"] == 1
    assert sorted(Path(item["source"]).name for item in scanned["failed"]) == ["locked", "paper001.md", "pipe.md"]
