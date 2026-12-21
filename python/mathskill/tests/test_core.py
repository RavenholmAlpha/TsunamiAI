from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re

import pytest

from mathskill.core import MathSkillError, Project, atomic_json, validate_id


def test_init_is_idempotent_and_does_not_replace_existing_config(tmp_path):
    project = Project.init(tmp_path)
    assert project.root == tmp_path.resolve()
    config = tmp_path / "mathskill.json"
    original = config.read_bytes()
    assert Project.init(tmp_path).config["schema_version"] == 1
    assert config.read_bytes() == original
    assert (tmp_path / "catalog").is_dir()
    assert (tmp_path / "sources").is_dir()


def test_thread_holding_the_project_lock_can_take_it_again(tmp_path):
    project = Project.init(tmp_path)
    with project.lock(), Project(tmp_path).lock():
        pass


def test_opening_an_initialized_project_does_not_wait_for_its_lock(tmp_path):
    project = Project.init(tmp_path)
    with ThreadPoolExecutor(1) as other_thread, project.lock():
        assert other_thread.submit(Project.init, tmp_path).result(timeout=5).root == project.root


@pytest.mark.parametrize("path", ["../outside", "/outside", "C:\\secret", "\\\\host\\share", "x/../../secret", "file:stream"])
def test_reject_paths_outside_project(tmp_path, path):
    with pytest.raises(MathSkillError):
        Project.init(tmp_path).path(path)


def test_portable_path_and_explicit_root_do_not_depend_on_cwd(tmp_path, monkeypatch):
    root = tmp_path / "project space"
    project = Project.init(root)
    monkeypatch.chdir(tmp_path)
    assert project.path("sources/file.tex") == root / "sources" / "file.tex"
    assert Project(root).root == root


def test_unsupported_schema_is_not_rewritten(tmp_path):
    Project.init(tmp_path)
    path = tmp_path / "mathskill.json"
    value = json.loads(path.read_text())
    value["schema_version"] = 99
    atomic_json(path, value)
    with pytest.raises(MathSkillError, match="schema"):
        Project(tmp_path)
    assert json.loads(path.read_text())["schema_version"] == 99


@pytest.mark.parametrize("name", ["../x", "x/y", "", "CON", "nul.txt", "a'b", "a b"])
def test_identifiers_cannot_be_paths_or_reserved_windows_names(name):
    with pytest.raises(MathSkillError):
        validate_id(name)


def test_valid_identifier_and_json_write(tmp_path):
    assert validate_id("paper-v2.1") == "paper-v2.1"
    path = tmp_path / "record.json"
    atomic_json(path, {"value": 1})
    atomic_json(path, {"value": 2})
    assert json.loads(path.read_text())["value"] == 2
    assert not list(tmp_path.glob("*.tmp"))


def test_missing_project_is_not_silently_created(tmp_path):
    with pytest.raises(MathSkillError, match="init"):
        Project(tmp_path)


def test_file_is_not_called_missing_if_the_whole_project_was_moved_away(tmp_path):
    project = Project.init(tmp_path / "library")
    project.root.rename(tmp_path / "moved away")
    with pytest.raises(MathSkillError, match=f"^The library folder does not exist: {re.escape(str(project.root))}$"):
        project.path("catalog/documents/paper.json", must_exist=True)


def test_link_escape_rejected_when_symlinks_supported(tmp_path):
    project = Project.init(tmp_path / "project")
    outside = tmp_path / "outside"
    outside.mkdir()
    link = project.root / "external"
    try:
        link.symlink_to(outside, target_is_directory=True)
    except OSError:
        pytest.skip("Symlink creation unavailable on this Windows account")
    with pytest.raises(MathSkillError):
        project.path("external/private.txt")


def test_init_detects_managed_junction_escape_even_on_existing_project(tmp_path):
    import os
    import subprocess

    if os.name != "nt":
        pytest.skip("Windows junction test")
    root = tmp_path / "project"
    project = Project.init(root)
    outside = tmp_path / "outside"
    outside.mkdir()
    (root / "runs").rmdir()
    result = subprocess.run(["cmd", "/c", "mklink", "/J", str(root / "runs"), str(outside)], capture_output=True)
    if result.returncode:
        pytest.skip("Junction creation unavailable")
    with pytest.raises(MathSkillError):
        Project(root)


def test_network_policy_mismatch_does_not_silently_enable_network(tmp_path):
    Project.init(tmp_path)
    config = json.loads((tmp_path / "mathskill.json").read_text())
    config["network_policy"] = "allow_upload"
    atomic_json(tmp_path / "mathskill.json", config)
    with pytest.raises(MathSkillError):
        Project(tmp_path)
