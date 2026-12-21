"""Append-only scoped review declarations, separate from immutable source text."""

from datetime import datetime, timezone
import uuid

from .core import MathSkillError, atomic_json, validate_id

STATUSES = {
    "transcription": {"not_applicable", "unreviewed", "checked", "disputed"},
    "derivation": {"not_assessed", "partially_checked", "supported_under_assumptions", "disputed"},
}


def check_review(payload) -> None:
    """Raise unless the payload is a complete review declaration."""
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


def add_review(project, payload):
    from .knowledge import KnowledgeBase

    check_review(payload)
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


def _may_concern(fault: dict, block_id: str) -> bool:
    """Whether a review that cannot be read may be one of this block: not every damaged file tells."""
    return fault.get("block_id", block_id) == block_id


def apply_reviews(project, hits):
    """Return the source blocks with their reviews and the state these give them.

    A block is not simply unreviewed if one of its reviews cannot be read, so the files of those are named.
    """
    from .knowledge import KnowledgeBase

    events, faults = KnowledgeBase(project).read_reviews()
    output = []
    for original in hits:
        hit = {**original, "review_events": []}
        for event in events:
            if event["block_id"] == hit["block_id"] and event["file_sha256"] == hit["file_sha256"]:
                hit[f"{event['kind']}_status"] = event["status"]
                hit["review_events"].append(event)
        unreadable = [fault["file"] for fault in faults if _may_concern(fault, hit["block_id"])]
        if unreadable:
            hit["unreadable_reviews"] = unreadable
        output.append(hit)
    return output


def list_reviews(project, block_id: str | None = None) -> tuple[list[dict], list[dict]]:
    """Return all append-only review events and the files of reviews that cannot be read, optionally of one block_id."""
    from .knowledge import KnowledgeBase

    events, faults = KnowledgeBase(project).read_reviews()
    if block_id is not None:
        validate_id(block_id)
        events = [event for event in events if event["block_id"] == block_id]
        faults = [fault for fault in faults if _may_concern(fault, block_id)]
    return events, faults
