"""What the library does with papers, cards and searches in less common situations."""

from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import threading
import time

import pytest
from test_background_tasks import Sidecar

from mathskill import knowledge, sidecar
from mathskill.core import MathSkillError, Project
from mathskill.knowledge import DamagedLibrary, KnowledgeBase
from mathskill.workers import TaskCancelled, TaskControl

PROFILE = {
    "profile_id": "local-test",
    "provider": "local_onnx",
    "model": "m",
    "revision": "r",
    "dimension": 4,
    "dtype": "float32",
    "metric": "cosine",
    "normalization": "l2",
    "document_prefix": "",
    "query_prefix": "",
    "preprocessing_version": "1",
}
IDEA = {"section_title": "S", "mathematical_form": "f", "core_obstacle": "o", "transformation_effect": "e"}


def paper(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def library(folder: Path) -> KnowledgeBase:
    return KnowledgeBase(Project.init(folder))


def both(tmp_path: Path) -> dict[str, str]:
    """Make a project library and a global one, and return the parameters that name them."""
    roots = {"project_root": tmp_path / "project", "global_kb_root": tmp_path / "global"}
    return {name: str(Project.init(root).root) for name, root in roots.items()}


def ask(method: str, **params):
    return sidecar.handle_rpc(method, params)


def of_library(params: dict[str, str], name: str) -> KnowledgeBase:
    return sidecar._get_project_kb(params[name])[1]


# --- 1. Papers that are set aside ---


def cut_in_half(path: Path) -> None:
    path.write_bytes(path.read_bytes()[: path.stat().st_size // 2])


@pytest.mark.parametrize(
    ("damaged", "damage", "repair"),
    [
        ("catalog/blocks/p1.jsonl", cut_in_half, lambda path: None),
        ("catalog/documents/p1.json", cut_in_half, lambda path: None),
        ("sources/p1/p1.md", lambda path: path.chmod(0), lambda path: path.chmod(0o644)),
    ],
    ids=["blocks damaged", "record damaged", "source cannot be opened for a while"],
)
def test_folder_imported_again_beside_a_paper_that_is_set_aside_stores_nothing_twice(
    tmp_path, damaged, damage, repair
):
    store = library(tmp_path / "library")
    for number in range(3):
        paper(tmp_path / "papers" / f"p{number}.md", f"# Paper {number}\n\nPhoton text {number}.\n")
    store.batch_ingest([str(tmp_path / "papers")])
    damage(store.root / damaged)
    if damaged.startswith("sources") and os.access(store.root / damaged, os.R_OK):
        pytest.skip("this user may read every file")

    KnowledgeBase(Project(store.root)).batch_ingest([str(tmp_path / "papers")])
    repair(store.root / damaged)
    store.rebuild()

    assert [document["document_id"] for document in store.list_documents()] == ["p0", "p1", "p2"]


@pytest.mark.parametrize("damaged", ["catalog/blocks/p1.jsonl", "catalog/documents/p1.json"])
@pytest.mark.parametrize("is_noticed", [True, False])
def test_paper_imported_alone_beside_its_damaged_copy_is_stored_once(tmp_path, damaged, is_noticed):
    root = Project.init(tmp_path / "library").root
    source = paper(tmp_path / "p1.md", "# Paper\n\nPhoton text.\n")
    ask("batch_ingest", sources=[str(source)], global_kb_root=str(root))
    cut_in_half(root / damaged)
    if is_noticed:
        assert ask("check", global_kb_root=str(root), scope="global")["set_aside"]

    ask("ingest", source=str(source), global_kb_root=str(root), scope="global")
    ask("rebuild", global_kb_root=str(root), scope="global")

    assert [d["document_id"] for d in ask("documents", global_kb_root=str(root))["documents"]] == ["p1"]


@pytest.mark.parametrize("title", [None, "Another title"])
def test_paper_without_its_source_comes_back_when_it_is_imported_under_its_own_id(tmp_path, title):
    root = str(Project.init(tmp_path / "library").root)
    source = paper(tmp_path / "p1.md", "# Paper\n\nPhoton text.\n")
    ask("batch_ingest", sources=[str(source)], global_kb_root=root)
    (Path(root) / "sources/p1/p1.md").unlink()
    advice = ask("kb_stats", global_kb_root=root)["global"]["set_aside"][0]["advice"]
    assert "import the paper again" in advice

    ask("ingest", source=str(source), document_id="p1", title=title, global_kb_root=root, scope="global")

    assert [d["document_id"] for d in ask("documents", global_kb_root=root)["documents"]] == ["p1"]


# --- 2. Radar ---


def test_radar_keeps_two_files_of_the_same_name_in_different_folders(tmp_path):
    store = library(tmp_path / "library")
    folders = [tmp_path / "Papers2023", tmp_path / "Papers2024"]
    paper(folders[0] / "review.md", "# Vortex photons\n\nA review of vortex photons.\n")
    paper(folders[1] / "review.md", "# Radiation reaction\n\nA review of radiation reaction.\n")
    for folder in folders:
        store.radar_scan(folder.resolve(), allowed_external_roots=[str(folder.resolve()) for folder in folders])

    assert len(store.list_radar()) == 2


def test_radar_entry_of_an_earlier_version_is_replaced_when_its_folder_is_scanned_again(tmp_path):
    store = library(tmp_path / "library")
    folder = (tmp_path / "Papers").resolve()
    file = paper(folder / "review.md", "# Vortex photons\n\nA review of vortex photons.\n")
    store.radar_scan(folder, allowed_external_roots=[str(folder)])
    entries = [{k: v for k, v in entry.items() if k != "source_root"} for entry in store.list_radar()]
    store._write_jsonl_atomic(store._radar_file(), entries)
    file.write_text("# Vortex photons\n\nThe second version of a review of vortex photons.\n", encoding="utf-8")

    store.radar_scan(folder, allowed_external_roots=[str(folder)])

    (entry,) = store.list_radar()
    assert "second version" in entry["envelope_excerpt"].lower()


# --- 3. Method cards that go to the global library ---


def test_promoted_card_of_the_ai_stays_at_its_page(tmp_path):
    libraries = both(tmp_path)
    text = "# Seipt\n\n" + "\n\n".join(f"Paragraph {n}: a statement of the paper." for n in range(40)) + "\n"
    ask("batch_ingest", sources=[str(paper(tmp_path / "Seipt 2013.md", text))], scope="global", **libraries)
    paper(Path(libraries["project_root"]) / "seipt.md", text)
    ask("ingest", source="seipt.md", document_id="Seipt2013", scope="project", **libraries)
    page = next(b for b in of_library(libraries, "project_root").list_blocks() if "Paragraph 17:" in b["text"])
    card = {**IDEA, "card_id": "ai-card", "document_id": "Seipt2013", "anchor_block_ids": [page["block_id"]]}
    ask("card_add", card=card, scope="project", **libraries)

    ask("promote_doc_to_global", document_id="Seipt2013", **libraries)

    store = of_library(libraries, "global_kb_root")
    (promoted,) = [card for card in store.list_method_cards() if card["origin_kind"] == "ai_draft"]
    texts = {block["block_id"]: block["text"] for block in store.list_blocks()}
    assert [texts[anchor] for anchor in promoted["anchor_block_ids"]] == [page["text"]]


def test_card_that_names_a_page_of_the_project_does_not_lose_it_without_a_word(tmp_path):
    libraries = both(tmp_path)
    paper(Path(libraries["project_root"]) / "own.md", "# Own derivation\n\nThe phase integral of a vortex photon.\n")
    ask("ingest", source="own.md", document_id="own", scope="project", **libraries)
    page = of_library(libraries, "project_root").list_blocks("own")[-1]

    try:  # as the tool sends it if the model names no scope
        saved = ask(
            "card_add",
            card={**IDEA, "document_id": "own", "anchor_block_ids": [page["block_id"]]},
            scope="global",
            **libraries,
        )
    except MathSkillError:
        return  # to refuse it tells the model what is wrong
    assert saved["anchor_block_ids"] == [page["block_id"]], f"it now cites {saved['document_id']}"


def test_card_that_names_the_wrong_paper_stays_with_its_page(tmp_path):
    store = library(tmp_path / "library")
    for name in ("a", "b"):
        store.ingest(str(paper(tmp_path / f"{name}.md", f"Photon text {name}.\n")), name, allow_external_source=True)
    (page,) = store.list_blocks("a")

    saved = store.save_distilled_card({**IDEA, "document_id": "b", "anchor_block_ids": [page["block_id"]]})

    assert (saved["document_id"], saved["anchor_block_ids"]) == ("a", [page["block_id"]])


# --- 4. The name of a paper ---


@pytest.mark.parametrize(
    ("query", "title"),
    [
        ("Wistisen2019", "Wistisen2019"),
        ("0333", "0333"),
        ("李四讲义", "李四讲义"),
        ("lecture notes Heidelberg", "Lecture-notes-Heidelberg"),
        ("arXiv:1904.01017", "stamped"),
    ],
)
def test_paper_is_found_by_the_name_the_library_shows(tmp_path, query, title):
    store = library(tmp_path / "library")
    folder = tmp_path / "papers"
    paper(folder / "Wistisen2019.md", "# Results\n\nWe measured the radiation of positrons in aligned silicon.\n")
    paper(folder / "0333.md", "# Results\n\nThe spectra of undulators.\n")
    paper(folder / "李四讲义.md", "# Lecture\n\nSpin polarization of electrons in storage rings.\n")
    paper(folder / "Lecture-notes-Heidelberg.md", "# Chapter\n\nVolkov states and their orthogonality.\n")
    paper(folder / "stamped.md", "# Quantum effects\n\narXiv:1904.01017v2 [hep-ph] 3 Apr 2019. We compute rates.\n")
    store.batch_ingest([str(folder)])

    assert title in [hit["title"] for hit in store.fts_search(query)]
    assert title in [hit["title"] for hit in store.route_search(query)["channels"]["channel_a_relevance"]]


def test_paper_is_found_by_its_name_among_the_terms_of_a_chinese_question(tmp_path):
    store = library(tmp_path / "library")
    paper(tmp_path / "papers" / "涡旋光子笔记.md", "# Notes\n\nEmpty so far.\n\n# More\n\nNothing here either.\n")
    store.batch_ingest([str(tmp_path / "papers")])

    hits = store.fts_search("涡旋光子笔记")

    assert [(hit["title"], hit["text"]) for hit in hits] == [("涡旋光子笔记", "# Notes")]


# --- 5. Two libraries ---


@pytest.mark.parametrize(
    ("mode", "with_profile"),
    [("lexical", ()), ("hybrid", ("global",)), ("semantic", ("global",)), ("semantic", ("global", "project"))],
)
def test_search_over_both_libraries_shows_what_the_global_one_has(tmp_path, monkeypatch, mode, with_profile):
    def vector(text: str) -> list[float]:
        return [1.0 + text.lower().count(word) for word in ("vortex", "compton", "detector")] + [1.0]

    monkeypatch.setattr(sidecar, "local_vectors", lambda _project, _profile, texts, **_: [vector(t) for t in texts])
    libraries = both(tmp_path)
    paper(tmp_path / "papers" / "answer.md", "Nonlinear Compton scattering of vortex photons, and vortex photons again.\n")
    for number in range(12):
        paper(tmp_path / "papers" / f"noise{number}.md", f"The thermal conductivity of sample {number}.\n")
        paper(tmp_path / "notes" / f"note{number}.md", f"Photons of the detector, run {number}; a vortex in its cooling.\n")
    ask("batch_ingest", sources=[str(tmp_path / "papers")], scope="global", **libraries)
    ask("batch_ingest", sources=[str(tmp_path / "notes")], scope="project", **libraries)
    for scope in with_profile:
        ask("profile_add", profile=PROFILE, scope=scope, **libraries)
        ask("embed", profile_id="local-test", scope=scope, **libraries)

    found = ask("search", query="vortex photons", mode=mode, profile_id="local-test", limit=8, **libraries)["results"]

    assert "answer" in [hit["document_id"] for hit in found], Counter(hit["kb_scope"] for hit in found)


# --- 6. Names that no paper can have ---


def test_paper_whose_long_name_has_a_dot_where_its_id_is_cut_is_imported(tmp_path):
    name = "Phys.Rev.D.Nonlinear.Compton.scattering.of.vortex.electrons.in.intense.laser.pulses.md"
    paper(tmp_path / "papers" / name, "# Paper\n\nPhoton text.\n")

    result = library(tmp_path / "library").batch_ingest([str(tmp_path / "papers")])

    assert (result["ingested_count"], result["failed"]) == (1, [])


def test_paper_whose_name_is_the_id_of_another_one_in_other_letters_is_imported(tmp_path):
    store = library(tmp_path / "library")
    preprint = paper(tmp_path / "x.md", "# Ritus\n\nThe preprint about quantum effects.\n")
    store.ingest(str(preprint.resolve()), "Ritus1985", allow_external_source=True)  # an ID that the AI chose
    paper(tmp_path / "papers" / "Ritus1985.md", "# Ritus\n\nThe published version about quantum effects.\n")

    result = store.batch_ingest([str(tmp_path / "papers")])

    assert (result["ingested_count"], result["failed"]) == (1, [])


# --- 7. The index ---


def test_emptied_files_of_the_search_index_are_called_damage(tmp_path):
    store = library(tmp_path / "library")
    for number in range(3):
        paper(tmp_path / "papers" / f"p{number}.md", f"# Paper {number}\n\nThe photon spectrum {number}.\n")
    store.batch_ingest([str(tmp_path / "papers")])
    # What a power failure leaves of files that were not flushed. LanceDB keeps what it has read of a
    # path in memory, so the next kernel is played by a copy at another path.
    for file in (store.root / "data/lancedb/blocks.lance/_indices").rglob("*.lance"):
        file.write_bytes(b"")
    shutil.copytree(store.root, tmp_path / "later")
    later = KnowledgeBase(Project(tmp_path / "later"))

    with pytest.raises(DamagedLibrary, match="rebuild"):
        later.fts_search("photon spectrum")
    assert later.stats()["index_damage"]


# --- 8. What keeps everybody waiting ---


class SlowModel(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        texts = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["input"]
        time.sleep(3)
        answer = {"data": [{"index": n, "embedding": [1.0, 0.0, 0.0, 0.0]} for n in range(len(texts))]}
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(answer).encode())

    def log_message(self, *_args) -> None:
        pass


@pytest.fixture
def small_library(tmp_path) -> str:
    store = library(tmp_path / "library")
    store.ingest(str(paper(tmp_path / "p.md", "Photon text.\n").resolve()), "p", allow_external_source=True)
    return str(store.root)


def seconds_until_the_library_answers(root: str) -> float:
    began = time.monotonic()
    sidecar._LIBRARY.submit(ask, "documents", global_kb_root=root).result()
    return time.monotonic() - began


@pytest.mark.parametrize("request_of", ["search", "route"])
def test_library_answers_while_a_model_embeds_the_question_of_a_search(monkeypatch, small_library, request_of):
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    server = ThreadingHTTPServer(("127.0.0.1", 0), SlowModel)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    profile = {**PROFILE, "provider": "openai_compatible", "base_url": f"http://127.0.0.1:{server.server_port}"}
    ask("profile_add", profile=profile, global_kb_root=small_library)
    kernel = Sidecar(Path(small_library))
    try:
        kernel.call("documents")
        began = time.monotonic()
        search = kernel.send(request_of, query="photon", mode="hybrid", profile_id="local-test")
        kernel.call("documents")
        waited = time.monotonic() - began
        if request_of == "route":  # it works without vectors, a search by meaning does not
            assert kernel.receive(search)["channels"]["channel_a_relevance"]
    finally:
        kernel.process.kill()
        kernel.process.wait()
        server.shutdown()
        server.server_close()

    assert waited < 1.5


def test_library_answers_while_the_source_of_an_import_is_read(tmp_path, monkeypatch, small_library):
    source = paper(tmp_path / "cloud.md", "Text that has to be downloaded first.\n").resolve()
    reading = threading.Event()
    real = knowledge.sha256_file

    def slow(path: Path) -> str:
        if Path(path) == source:
            reading.set()
            time.sleep(3)
        return real(path)

    monkeypatch.setattr(knowledge, "sha256_file", slow)
    task = sidecar._PARALLEL.submit(ask, "ingest", source=str(source), global_kb_root=small_library, scope="global")
    reading.wait()
    waited = seconds_until_the_library_answers(small_library)
    task.result()

    assert waited < 1


def test_id_that_is_none_is_refused_without_waiting_for_a_rebuild(small_library):
    held, release = threading.Event(), threading.Event()

    def rebuild() -> None:  # in another thread or kernel
        with Project(small_library).lock():
            held.set()
            release.wait(3)

    threading.Thread(target=rebuild).start()
    held.wait()
    refused = sidecar._LIBRARY.submit(ask, "show", block_id="block 12", global_kb_root=small_library)
    waited = seconds_until_the_library_answers(small_library)
    release.set()
    assert isinstance(refused.exception(), MathSkillError)

    assert waited < 1


# --- 9. Small things ---


def test_text_cut_in_the_middle_of_an_emoji_does_not_break_an_answer(small_library):
    kernel = Sidecar(Path(small_library))
    try:
        params = {"task": {"operation": "simplify", "expression": "x"}}
        job = kernel.call("job_submit", job_method="compute", params=params, title="Vortex \ud83c")
        assert kernel.wait_for_job(job["job_id"])["title"] == "Vortex \ud83c"
    finally:
        kernel.process.kill()
        kernel.process.wait()


def test_text_whose_import_was_cancelled_is_not_stored(tmp_path):
    store = library(tmp_path / "library")
    source = paper(tmp_path / "p.md", "Photon text.\n")

    with pytest.raises(TaskCancelled):
        store.ingest(str(source), "p", allow_external_source=True, control=TaskControl(should_stop=lambda: True))

    assert store.list_documents() == []
