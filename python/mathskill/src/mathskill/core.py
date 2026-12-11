"""Project boundaries and durable local records."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import tempfile

from filelock import FileLock

SCHEMA_VERSION = 1
RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


class MathSkillError(ValueError):
    """A recoverable project, input, or integrity error."""


def validate_id(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}", value):
        raise MathSkillError("ID must use 1-100 letters, numbers, dots, underscores or hyphens")
    if value.split(".")[0].lower() in RESERVED_NAMES or value.endswith("."):
        raise MathSkillError("ID is a reserved or invalid Windows filename")
    return value


def read_json(path: Path) -> dict:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (ValueError, OSError) as exc:
        raise MathSkillError(f"Cannot read JSON {path}: {exc}") from exc


def atomic_json(path: Path, value) -> None:
    path = Path(path)
    content = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class Project:
    def __init__(self, root: str | Path):
        self.root = Path(root).expanduser().resolve()
        config_path = self.path("mathskill.json")
        if not config_path.is_file():
            raise MathSkillError("Project is not initialized; run init with an explicit --project path")
        self.config = read_json(config_path)
        if not isinstance(self.config, dict) or self.config.get("schema_version") != SCHEMA_VERSION:
            raise MathSkillError("Unsupported project schema; preserve data and migrate explicitly")
        if self.config.get("network_policy") != "local_only":
            raise MathSkillError("Only local_only runtime network policy is supported")
        for folder in ("sources", "catalog", "data", "runs"):
            self.path(folder)

    @classmethod
    def init(cls, root: str | Path) -> "Project":
        root = Path(root).expanduser().resolve()
        root.mkdir(parents=True, exist_ok=True)
        temporary = cls.__new__(cls)
        temporary.root = root
        config_path = temporary.path("mathskill.json")
        with temporary.lock():
            if config_path.exists():
                return cls(root)
            for folder in (
                "sources",
                "catalog/documents",
                "catalog/blocks",
                "catalog/sections",
                "catalog/conventions",
                "catalog/method-cards",
                "catalog/radar",
                "catalog/reviews",
                "catalog/embedding-profiles",
                "data",
                "runs",
            ):
                temporary.path(folder).mkdir(parents=True, exist_ok=True)
            atomic_json(config_path, {"schema_version": SCHEMA_VERSION, "network_policy": "local_only", "embedding_profile": None})
        return cls(root)

    def path(self, relative: str | Path, must_exist: bool = False) -> Path:
        raw = str(relative)
        windows = PureWindowsPath(raw)
        if not raw or windows.is_absolute() or windows.drive or windows.root or Path(raw).is_absolute() or ":" in raw:
            raise MathSkillError("Path must be relative to the selected project")
        normalized = raw.replace("\\", "/")
        parts = normalized.split("/")
        if any(p in ("..", "") for p in parts) or any(p.rstrip(" .") != p for p in parts if p != "."):
            raise MathSkillError("Unsafe relative path")
        path = self.root.joinpath(*parts)
        resolved = path.resolve()
        if not resolved.is_relative_to(self.root):
            raise MathSkillError("Path or link escapes project root")
        if must_exist and not resolved.exists():
            raise MathSkillError(f"Project file does not exist: {raw}")
        return resolved

    def lock(self) -> FileLock:
        return FileLock(str(self.path(".mathskill.lock")), timeout=10)
