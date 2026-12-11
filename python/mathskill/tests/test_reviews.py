import json

import pytest

from mathskill.core import MathSkillError, Project
from mathskill.knowledge import KnowledgeBase
from mathskill.reviews import add_review, apply_reviews


def setup_source(tmp_path):
    project = Project.init(tmp_path)
    (tmp_path / "claim.md").write_text("A claim with assumptions.", encoding="utf-8")
    kb = KnowledgeBase(project)
    kb.ingest("claim.md", "claim-v1", origin_kind="user_derivation")
    return project, kb, kb.search("claim")[0]


def test_review_scopes_status_without_mutating_source_or_block(tmp_path):
    project, kb, hit = setup_source(tmp_path)
    before = (tmp_path / "catalog/blocks/claim-v1.jsonl").read_bytes()
    payload = {"block_id": hit["block_id"], "kind": "derivation", "status": "partially_checked",
               "reviewer": "researcher", "scope": "one identity only", "evidence": "checked by independent algebra",
               "assumptions": ["real x"], "limitations": "not the full paper"}
    event = add_review(project, payload)
    shown = apply_reviews(project, [hit])[0]
    assert shown["derivation_status"] == "partially_checked"
    assert shown["transcription_status"] == "not_applicable"
    assert shown["review_events"][0]["review_id"] == event["review_id"]
    assert (tmp_path / "catalog/blocks/claim-v1.jsonl").read_bytes() == before
    assert kb.verify()["ok"]


def test_review_requires_evidence_and_does_not_invent_missing_block(tmp_path):
    project, kb, hit = setup_source(tmp_path)
    with pytest.raises(MathSkillError):
        add_review(project, {"block_id": hit["block_id"], "kind": "transcription", "status": "checked"})
    with pytest.raises(MathSkillError):
        add_review(project, {"block_id": "missing", "kind": "derivation", "status": "partially_checked",
                             "reviewer": "me", "scope": "all", "evidence": "a calculation"})


def test_ai_review_cannot_promote_without_explicit_human_confirmation(tmp_path):
    project, kb, hit = setup_source(tmp_path)
    payload = {"block_id": hit["block_id"], "kind": "derivation", "status": "supported_under_assumptions",
               "reviewer": "agent", "reviewer_type": "ai", "scope": "identity", "evidence": "tool output",
               "assumptions": ["real x"], "limitations": "limited"}
    with pytest.raises(MathSkillError):
        add_review(project, payload)


def test_review_history_is_append_only_and_dispute_can_override(tmp_path):
    project, kb, hit = setup_source(tmp_path)
    base = {"block_id": hit["block_id"], "kind": "derivation", "reviewer": "researcher", "scope": "claim", "evidence": "algebra"}
    a = add_review(project, {**base, "status": "partially_checked"})
    b = add_review(project, {**base, "status": "disputed", "evidence": "counterexample"})
    shown = apply_reviews(project, [hit])[0]
    assert shown["derivation_status"] == "disputed"
    assert len(shown["review_events"]) == 2
    assert a["review_id"] != b["review_id"]
