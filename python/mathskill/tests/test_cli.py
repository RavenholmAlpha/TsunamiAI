import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


def cli(root, *args, cwd=None):
    result = subprocess.run(
        [sys.executable, "-m", "mathskill", "--project", str(root), *args],
        capture_output=True, text=True, encoding="utf-8", cwd=cwd, timeout=60,
    )
    return result, json.loads(result.stdout)


def test_cli_ingest_search_relocate_and_check(tmp_path):
    root = tmp_path / "original"
    result, data = cli(root, "init")
    assert result.returncode == 0
    (root / "note.md").write_text("# Gaussian\n\nGaussian integral has explicit assumptions.\n", encoding="utf-8")
    result, doc = cli(root, "ingest", "note.md", "--id", "note-v1", "--title", "Reference")
    assert result.returncode == 0, doc
    result, hits = cli(root, "search", "Gaussian")
    assert result.returncode == 0 and hits["results"]
    bid = hits["results"][0]["block_id"]
    copied = tmp_path / "copied project"
    shutil.copytree(root, copied)
    (root / "note.md").unlink()
    result, shown = cli(copied, "show", bid, cwd=tmp_path)
    assert result.returncode == 0
    assert shown["document_id"] == "note-v1"
    assert (copied / shown["relative_path"]).exists()
    result, health = cli(copied, "check")
    assert result.returncode == 0 and health["ok"]


def test_cli_semantic_search_does_not_fake_results_or_download(tmp_path):
    cli(tmp_path, "init")
    result, data = cli(tmp_path, "search", "anything", "--mode", "semantic")
    assert result.returncode != 0
    assert data["status"] == "error"
    assert "profile" in data["error"]["message"].lower()


def test_compute_records_input_result_and_environment(tmp_path):
    cli(tmp_path, "init")
    task = {"task_id": "identity", "operation": "equivalence", "symbols": {"x": {"real": True}},
            "left": "sin(x)**2 + cos(x)**2", "right": "1", "context": {"goal": "identity", "assumptions": ["real x"]}}
    (tmp_path / "task.json").write_text(json.dumps(task), encoding="utf-8")
    result, data = cli(tmp_path, "compute", "task.json")
    assert result.returncode == 0, data
    assert data["result"]["verdict"] == "proven_equal"
    run = tmp_path / data["run_path"]
    record = json.loads(run.read_text(encoding="utf-8"))
    assert record["task"] == task
    assert record["result"]["result"]["verdict"] == "proven_equal"
    assert record["environment"]["python"]
    assert record["evidence"] == []


def test_compute_unknown_source_blocks_execution_and_is_recorded(tmp_path):
    cli(tmp_path, "init")
    task = {"operation": "simplify", "expression": "1", "source_blocks": ["missing"]}
    (tmp_path / "task.json").write_text(json.dumps(task), encoding="utf-8")
    result, data = cli(tmp_path, "compute", "task.json")
    assert result.returncode != 0 and data["status"] == "error"
    assert "source" in data["error"]["message"].lower() or "block" in data["error"]["message"].lower()
    assert data["run_path"]


def test_cli_rejects_expression_payload_as_code(tmp_path):
    cli(tmp_path, "init")
    (tmp_path / "bad.json").write_text(json.dumps({"operation": "simplify", "expression": "__import__('os').getcwd()"}))
    result, data = cli(tmp_path, "compute", "bad.json")
    assert result.returncode != 0 and data["status"] == "error"


def test_profile_and_precomputed_vectors_roundtrip(tmp_path):
    cli(tmp_path, "init")
    (tmp_path / "note.txt").write_text("unique vector test", encoding="utf-8")
    cli(tmp_path, "ingest", "note.txt", "--id", "v1")
    _, hits = cli(tmp_path, "search", "unique")
    bid = hits["results"][0]["block_id"]
    profile = {"profile_id": "two-d", "provider": "manual", "model": "handcrafted-test-only", "revision": "1", "dimension": 2,
               "dtype": "float32", "metric": "l2", "normalization": "none", "document_prefix": "", "query_prefix": "", "preprocessing_version": "1"}
    (tmp_path / "profile.json").write_text(json.dumps(profile))
    result, _ = cli(tmp_path, "profile-add", "profile.json")
    assert result.returncode == 0
    (tmp_path / "vectors.json").write_text(json.dumps({"profile_id": "two-d", "records": [{"block_id": bid, "vector": [1, 0]}]}))
    result, data = cli(tmp_path, "vector-add", "vectors.json")
    assert result.returncode == 0, data
    (tmp_path / "query.json").write_text(json.dumps([1, 0]))
    result, hits = cli(tmp_path, "vector-search", "query.json", "--profile", "two-d")
    assert result.returncode == 0 and hits["results"][0]["block_id"] == bid


def test_doctor_reports_local_policy_and_no_model(tmp_path):
    cli(tmp_path, "init")
    result, doctor = cli(tmp_path, "doctor")
    assert result.returncode == 0
    assert doctor["runtime_network_policy"] == "local_only"
    assert doctor["versions"]["lancedb"]


def test_task_json_cannot_escape_project(tmp_path):
    cli(tmp_path / "project", "init")
    (tmp_path / "outside.json").write_text('{"operation":"simplify","expression":"1"}')
    result, data = cli(tmp_path / "project", "compute", "../outside.json")
    assert result.returncode != 0 and data["status"] == "error"


def test_cli_review_and_metadata_are_preserved_in_evidence(tmp_path):
    cli(tmp_path, "init")
    (tmp_path / "source.md").write_text("Research conditional formula.", encoding="utf-8")
    result, doc = cli(tmp_path, "ingest", "source.md", "--id", "source-v1", "--work-id", "research", "--version-label", "draft1")
    assert result.returncode == 0 and doc["work_id"] == "research"
    assert doc["version_label"] == "draft1"
    _, hits = cli(tmp_path, "search", "formula")
    block_id = hits["results"][0]["block_id"]
    review = {"block_id": block_id, "kind": "derivation", "status": "partially_checked",
              "scope": "one formula", "reviewer": "tester", "evidence": "independent arithmetic"}
    (tmp_path / "review.json").write_text(json.dumps(review))
    result, event = cli(tmp_path, "review-add", "review.json")
    assert result.returncode == 0
    _, hit = cli(tmp_path, "show", block_id)
    assert hit["derivation_status"] == "partially_checked"
    task = {"operation": "simplify", "expression": "2+2", "source_blocks": [block_id]}
    (tmp_path / "task.json").write_text(json.dumps(task))
    result, computed = cli(tmp_path, "compute", "task.json")
    assert result.returncode == 0
    record = json.loads((tmp_path / computed["run_path"]).read_text(encoding="utf-8"))
    assert record["evidence"][0]["review_events"][0]["review_id"] == event["review_id"]
