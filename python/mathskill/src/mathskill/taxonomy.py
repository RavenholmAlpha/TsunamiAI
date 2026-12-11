"""Externalizable cross-disciplinary Taxonomy Pack loader for MethodCards.

Allows projects to extend built-in domain, math-branch, and technique rules via
JSON/YAML files placed in `<project_root>/catalog/taxonomy/*.json` (or `.yaml`/`.yml`)
without ever introducing subjective static tier/priority scores.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import yaml

from .core import MathSkillError

FORBIDDEN_PACK_KEYS = {
    "tier",
    "tiers",
    "relevance_tier",
    "priority",
    "usefulness",
    "subjective_score",
    "is_core",
}


def _validate_phrase_list(raw: Any, label: str) -> tuple[str, ...]:
    if not isinstance(raw, list) or not raw:
        raise MathSkillError(f"Taxonomy pack '{label}' must be a non-empty list of trigger phrases")
    cleaned = [str(item).strip().casefold() for item in raw if isinstance(item, str) and item.strip()]
    if not cleaned:
        raise MathSkillError(f"Taxonomy pack '{label}' has no valid non-empty phrases")
    return tuple(dict.fromkeys(cleaned))


def parse_taxonomy_pack(payload: Any, source_name: str = "pack") -> dict[str, list]:
    """Validate and normalize a single Taxonomy Pack payload."""
    if not isinstance(payload, dict):
        raise MathSkillError(f"Taxonomy pack {source_name} must be a JSON/YAML object")
    bad = FORBIDDEN_PACK_KEYS.intersection(payload.keys())
    if bad:
        raise MathSkillError(
            f"Taxonomy pack {source_name} contains forbidden subjective fields: {sorted(bad)}"
        )

    domains: list[tuple[str, tuple[str, ...]]] = []
    branches: list[tuple[str, tuple[str, ...]]] = []
    techniques: list[tuple[str, tuple[str, ...], str, str, str]] = []

    raw_domains = payload.get("context_domains") or {}
    if isinstance(raw_domains, dict):
        for key, phrases in raw_domains.items():
            if not isinstance(key, str) or not key.strip():
                continue
            domains.append((key.strip().casefold(), _validate_phrase_list(phrases, f"{source_name}.context_domains.{key}")))

    raw_branches = payload.get("math_branches") or {}
    if isinstance(raw_branches, dict):
        for key, phrases in raw_branches.items():
            if not isinstance(key, str) or not key.strip():
                continue
            branches.append((key.strip().casefold(), _validate_phrase_list(phrases, f"{source_name}.math_branches.{key}")))

    raw_techniques = payload.get("techniques") or []
    if isinstance(raw_techniques, list):
        for entry in raw_techniques:
            if not isinstance(entry, dict):
                continue
            bad_entry = FORBIDDEN_PACK_KEYS.intersection(entry.keys())
            if bad_entry:
                raise MathSkillError(
                    f"Taxonomy technique in {source_name} contains forbidden subjective fields: {sorted(bad_entry)}"
                )
            name = str(entry.get("name") or "").strip().casefold()
            if not name:
                continue
            phrases = _validate_phrase_list(entry.get("phrases"), f"{source_name}.techniques.{name}")
            m_form = str(entry.get("mathematical_form") or "").strip()
            obstacle = str(entry.get("core_obstacle") or "").strip()
            effect = str(entry.get("transformation_effect") or "").strip()
            if not (m_form and obstacle and effect):
                raise MathSkillError(
                    f"Taxonomy technique '{name}' in {source_name} requires mathematical_form, core_obstacle, transformation_effect"
                )
            techniques.append((name, phrases, m_form, obstacle, effect))

    return {
        "context_domains": domains,
        "math_branches": branches,
        "techniques": techniques,
    }


def load_project_taxonomy(project_root: Path | None) -> dict[str, list]:
    """Load and merge all optional project-local taxonomy packs from catalog/taxonomy/."""
    merged: dict[str, list] = {
        "context_domains": [],
        "math_branches": [],
        "techniques": [],
    }
    if project_root is None:
        return merged
    tax_dir = Path(project_root) / "catalog" / "taxonomy"
    if not tax_dir.is_dir():
        return merged

    for file_path in sorted(tax_dir.iterdir()):
        if not file_path.is_file():
            continue
        suffix = file_path.suffix.lower()
        if suffix not in {".json", ".yaml", ".yml"}:
            continue
        raw_text = file_path.read_text(encoding="utf-8")
        payload = json.loads(raw_text) if suffix == ".json" else yaml.safe_load(raw_text)
        parsed = parse_taxonomy_pack(payload, source_name=file_path.name)
        merged["context_domains"].extend(parsed["context_domains"])
        merged["math_branches"].extend(parsed["math_branches"])
        merged["techniques"].extend(parsed["techniques"])
    return merged
