import pytest

from mathskill.core import MathSkillError, Project
from mathskill.embeddings import local_vectors


def test_manual_profile_is_not_a_text_semantic_encoder(tmp_path):
    with pytest.raises(MathSkillError, match="manual"):
        local_vectors(Project.init(tmp_path), {"provider": "manual"}, ["query"])


def test_local_model_must_exist_and_stay_in_project(tmp_path):
    project = Project.init(tmp_path)
    for path in ("../model", "missing-model"):
        with pytest.raises(MathSkillError):
            local_vectors(project, {"provider": "local_sentence_transformers", "model_path": path}, ["query"])
