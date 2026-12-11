"""Append-only scoped review declarations, separate from immutable source text."""

from datetime import datetime, timezone
import uuid

from .core import MathSkillError, atomic_json, read_json, validate_id

STATUSES = {
    "transcription": {"not_applicable", "unreviewed", "checked", "disputed"},
    "derivation": {"not_assessed", "partially_checked", "supported_under_assumptions", "disputed"},
}


def add_review(project, payload):
    from .knowledge import KnowledgeBase

    if not isinstance(payload, dict):
        raise MathSkillError("Review must be an object")
    kind, status = payload.get("kind"), payload.get("status")
    if not isinstance(kind, str) or kind not in STATUSES or not isinstance(status, str) or status not in STATUSES[kind]:
        raise MathSkillError("Invalid review kind/status")
    for key in ("block_id", "reviewer", "scope", "evidence"):
        if not isinstance(payload.get(key), str) or not payload[key].strip():
            raise MathSkillError(f"Review requires {key}")
    if payload.get("reviewer_type", "human") != "human" and status in {"checked", "partially_checked", "supported_under_assumptions"}:
        raise MathSkillError("AI suggestions cannot promote verification status; require a separate human review")
    if status == "supported_under_assumptions" and (not isinstance(payload.get("assumptions"), list) or not payload["assumptions"] or not payload.get("limitations")):
        raise MathSkillError("Supported status requires explicit assumptions and limitations")
    with project.lock():
        block = KnowledgeBase(project).get_block(payload["block_id"])
        event = {**payload, "schema_version": 1, "review_id": uuid.uuid4().hex,
                 "recorded_at": datetime.now(timezone.utc).isoformat(), "file_sha256": block["file_sha256"],
                 "reviewer_type": payload.get("reviewer_type", "human"), "declaration_not_proof": True}
        path = project.path(f"catalog/reviews/{event['review_id']}.json")
        if path.exists():
            raise MathSkillError("Review ID collision")
        atomic_json(path, event)
    return event


def apply_reviews(project, hits):
    events = []
    for path in project.path("catalog/reviews").glob("*.json"):
        event = read_json(project.path(path.relative_to(project.root)))
        if event.get("schema_version") != 1:
            raise MathSkillError("Unsupported review schema")
        events.append(event)
    events.sort(key=lambda e: (e["recorded_at"], e["review_id"]))
    output = []
    for original in hits:
        hit = {**original, "review_events": []}
        for event in events:
            if event["block_id"] == hit["block_id"] and event["file_sha256"] == hit["file_sha256"]:
                hit[f"{event['kind']}_status"] = event["status"]
                hit["review_events"].append(event)
        output.append(hit)
    return output


def list_reviews(project, block_id: str | None = None) -> list[dict]:
    """Return all append-only review events, optionally filtered to one block_id."""
    if block_id is not None:
        validate_id(block_id)
    events = []
    reviews_dir = project.path("catalog/reviews")
    if not reviews_dir.is_dir():
        return []
    for path in reviews_dir.glob("*.json"):
        event = read_json(project.path(path.relative_to(project.root)))
        if event.get("schema_version") != 1:
            raise MathSkillError("Unsupported review schema")
        if block_id is None or event.get("block_id") == block_id:
            events.append(event)
    events.sort(key=lambda e: (e["recorded_at"], e["review_id"]), reverse=True)
    return events
